// The one reading of a change's artifact gate: the newest
// `review-artifacts-<change>-<stamp>.json` under `.claude/metrics/`, read through
// the gate's own evaluation (spec/batch-run, design section 8, D24).
//
// The checkpoint card (`lib/checkpoint-cli.mjs`) formats this result as its gate
// line, and the batch (`lib/batch.mjs`) derives an item's state, counts and the
// deferral rule from the same result, so the two cards cannot disagree about one
// change.
//
// It reads files and writes none. It never throws: an input it cannot read is a
// `not read` reading with a reason, never a pass and never "no file".

import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { carriesFindingsList, evaluateGate } from './findings.mjs'
import { canonicalizePath } from './risk.mjs'

const METRICS_DIR = join('.claude', 'metrics')

/** `a-b` as a literal inside a pattern. */
const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const errorMessage = err => (err && err.message) || String(err)

/**
 * The newest `review-artifacts-<change>-<stamp>.json` under `.claude/metrics/`.
 * The stamp is `YYYYMMDD-HHMMSS`, so the newest sorts last; a longer change name
 * that merely starts with this one does not match.
 *
 * @returns {{file: string|null, error: string|null}} `file` repo-relative with
 *   forward slashes, or null; `error` the error's code (or message) when the
 *   metrics directory exists and cannot be listed, else null. A directory that
 *   does not exist is no file and no error.
 */
export function findNewestFindingsFile(root, change) {
  const dir = join(root, METRICS_DIR)
  let entries
  try {
    if (!existsSync(dir)) return { file: null, error: null }
    entries = readdirSync(dir)
  } catch (err) {
    return { file: null, error: (err && err.code) || errorMessage(err) }
  }
  const pattern = new RegExp(`^review-artifacts-${literal(String(change))}-\\d{8}-\\d{6}\\.json$`)
  const found = entries.filter(name => pattern.test(name)).sort()
  return {
    file: found.length ? join(METRICS_DIR, found[found.length - 1]).split('\\').join('/') : null,
    error: null
  }
}

/**
 * Read a change's artifact gate.
 *
 * @returns {{file: string|null,
 *   reading: 'none'|'not read'|'no findings list'|'passed'|'blocked',
 *   reason: string|null,
 *   counts: {blocker: number, warning: number, suggestion: number}|null,
 *   malformed: number,
 *   blockerFiles: Array<string|null>}}
 *   `reason` says why a reading is `not read` (the parse or read error's message,
 *   or the error's code for a metrics directory that cannot be listed).
 *   `blockerFiles` is the canonical `file` (`canonicalizePath`) of every blocker
 *   and malformed finding, null for one with no usable file.
 */
export function readArtifactGate(root, change) {
  const empty = { counts: null, malformed: 0, blockerFiles: [] }
  const { file, error } = findNewestFindingsFile(root, change)
  if (error) return { file: null, reading: 'not read', reason: error, ...empty }
  if (!file) return { file: null, reading: 'none', reason: null, ...empty }

  let input
  try {
    input = JSON.parse(readFileSync(join(root, file), 'utf8'))
  } catch (err) {
    return { file, reading: 'not read', reason: errorMessage(err), ...empty }
  }
  if (!carriesFindingsList(input)) return { file, reading: 'no findings list', reason: null, ...empty }

  let r
  try {
    r = evaluateGate(input)
  } catch (err) {
    return { file, reading: 'not read', reason: errorMessage(err), ...empty }
  }
  const { blocker, warning, suggestion } = r.counts
  const blockerFiles = [...r.blockers, ...r.malformed].map(f => canonicalizePath(f && f.file))
  return {
    file,
    reading: r.passed ? 'passed' : 'blocked',
    reason: null,
    counts: { blocker, warning, suggestion },
    malformed: r.malformed.length,
    blockerFiles
  }
}
