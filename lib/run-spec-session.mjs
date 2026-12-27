// A spec session's usage, carried onto the run it starts (spec: ship/run-program,
// "A run SHALL record a spec session's usage once its plan is adopted"; design
// D4, D21).
//
// The session runs before the run exists, so its host record arrives in a file.
// `run start` reads it and keeps the rows on the manifest; they are appended once
// the plan is adopted and the run has a trajectory to hold them. A record that
// cannot be read is said and stops nothing.

import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const LABEL = 'spec-session'
const NOT_COUNTED = 'SPEC SESSION NOT COUNTED:'
const PARTLY_COUNTED =
  "SPEC SESSION PARTLY COUNTED: the host gave no breakdown by model, so the figure leaves out the session's subagents"

const isObject = v => Boolean(v) && typeof v === 'object' && !Array.isArray(v)

/**
 * The `agent-result` rows of one host record: one per model of its usage by
 * model. Without that breakdown, one row from the record's own figures, marked
 * `partial`. A record with neither gives no row.
 *
 * The host's total is on the first row only: the spend summary adds that field
 * from every row. No row has an `agentId`, so each one is kept.
 *
 * @returns {{rows: object[], partial: boolean}}
 */
export function specSessionRows(record) {
  const r = isObject(record) ? record : {}
  const byModel = (Array.isArray(r.sessionUsage) ? r.sessionUsage : []).filter(
    e => isObject(e) && e.model && isObject(e.usage)
  )
  const partial = !byModel.length && isObject(r.usage)
  const figures = partial
    ? [{ servedModels: r.servedModels, usage: r.usage }]
    : byModel.map(e => ({ servedModels: [e.model], usage: e.usage }))
  const rows = figures.map((figure, i) => ({
    label: LABEL,
    kind: LABEL,
    source: 'envelope',
    sessionId: r.sessionId,
    ...figure,
    ...(i === 0 ? { hostCostUsd: r.hostCostUsd } : {})
  }))
  return { rows, partial }
}

/**
 * The rows of the record file `run start --spec-session` names, and what to say
 * about it. No file asked for is no row and no banner. Never throws, and quotes
 * nothing from the file.
 *
 * @returns {{rows: object[], banners: string[]}}
 */
export function readSpecSession(root, file) {
  if (file === undefined) return { rows: [], banners: [] }
  const skipped = reason => ({ rows: [], banners: [`${NOT_COUNTED} ${reason}`] })
  if (typeof file !== 'string' || !file.trim()) return skipped('--spec-session named no file')
  let text
  try {
    text = readFileSync(resolve(root, file), 'utf8')
  } catch (err) {
    return skipped(`${file} could not be read (${(err && err.code) || 'unknown error'})`)
  }
  let record
  try {
    record = JSON.parse(text)
  } catch {
    return skipped(`${file} is not JSON`)
  }
  if (!isObject(record)) return skipped(`${file} does not hold a JSON object`)
  const { rows, partial } = specSessionRows(record)
  if (!rows.length) return skipped(`${file} holds no usage`)
  return { rows, banners: partial ? [PARTLY_COUNTED] : [] }
}

/**
 * Append the manifest's rows with `append` (`appendRunLogEvent`). Returns null,
 * or the reason of the first append that failed.
 */
export function appendSpecSession(append, home, manifest) {
  for (const row of manifest.specSession || []) {
    const written = append(home, { ...row, type: 'agent-result', runId: manifest.runId, change: manifest.change })
    if (!written.written) return written.reason
  }
  return null
}
