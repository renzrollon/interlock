// The one reading of a change's artifact gate: the newest
// `review-artifacts-<change>-<stamp>.json` under `.claude/metrics/`, read through
// the gate's own evaluation (spec/batch-run, design section 8, D24).
//
// The checkpoint card (`lib/checkpoint-cli.mjs`) formats this result as its gate
// line, and the batch (`lib/batch.mjs`) derives an item's state, counts and the
// deferral rule from the same result, so both cards start from one reading of
// one file. Each words it for its own surface.
//
// It reads files and writes none. It never throws: an input it cannot read is a
// `not read` reading with a reason, never a pass and never "no file". Only a
// metrics directory that is not there (`ENOENT`) is "no file": one that cannot
// be searched or listed is `not read`. The findings file is read through
// `readRepoFile`, so a link that leaves the repository is not followed.

import { readdirSync } from 'node:fs'
import { join } from 'node:path'

import { carriesFindingsList, evaluateGate } from './findings.mjs'
import { LIMITS } from './limits.mjs'
import { readRepoFile } from './repo-file.mjs'
import { canonicalizePath } from './risk.mjs'
import { plainLine } from './verify.mjs'

const METRICS_DIR = join('.claude', 'metrics')

/** `a-b` as a literal inside a pattern. */
const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

const errorMessage = err => (err && err.message) || String(err)

/** Findings as `listed` rows: the title one plain line cut at the ledger cell's bound, or null. */
const rowsOf = (severity, findings) =>
  findings.map(f => ({
    severity,
    title: (typeof f?.title === 'string' && plainLine(f.title, LIMITS.closeChoiceCellChars)) || null
  }))

/**
 * The name of one of a change's artifact-gate findings files. The stamp is
 * `YYYYMMDD-HHMMSS`; a longer change name that merely starts with this one does
 * not match.
 */
export function findingsFilePattern(change) {
  return new RegExp(`^review-artifacts-${literal(String(change))}-\\d{8}-\\d{6}\\.json$`)
}

/**
 * The newest `review-artifacts-<change>-<stamp>.json` under `.claude/metrics/`.
 * The stamp is `YYYYMMDD-HHMMSS`, so the newest sorts last; a longer change name
 * that merely starts with this one does not match.
 *
 * @returns {{file: string|null, error: string|null}} `file` repo-relative with
 *   forward slashes, or null; `error` the error's code (or message) when the
 *   metrics directory cannot be listed for any reason but its absence, else
 *   null. A directory that does not exist (`ENOENT`) is no file and no error;
 *   one behind a directory that cannot be searched (`EACCES`) is an error.
 */
export function findNewestFindingsFile(root, change) {
  const dir = join(root, METRICS_DIR)
  let entries
  try {
    entries = readdirSync(dir)
  } catch (err) {
    if (err && err.code === 'ENOENT') return { file: null, error: null }
    return { file: null, error: (err && err.code) || errorMessage(err) }
  }
  const pattern = findingsFilePattern(change)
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
 *   blockerFiles: Array<string|null>,
 *   listed: Array<{severity: 'blocker'|'malformed'|'warning', title: string|null}>}}
 *   `reason` says why a reading is `not read` (the parse error's message, the
 *   fixed reason `readRepoFile` gives for a file it did not read, or the error's
 *   code for a metrics directory that cannot be listed).
 *   `blockerFiles` is the canonical `file` (`canonicalizePath`) of every blocker
 *   and malformed finding, null for one with no usable file.
 *   `listed` is the blockers, then the rejected findings, then the warnings, each
 *   with its title; suggestions are counted and not listed, and it is empty in
 *   every state with no counts.
 */
export function readArtifactGate(root, change) {
  const { file, error } = findNewestFindingsFile(root, change)
  if (error) return { file: null, reading: 'not read', reason: error, ...uncounted() }
  if (!file) return { file: null, reading: 'none', reason: null, ...uncounted() }
  return readGateFile(root, file)
}

const uncounted = () => ({ counts: null, malformed: 0, blockerFiles: [], listed: [] })

/**
 * The same reading of one findings file, named relative to the root: for a caller
 * that has chosen the file itself, as a headless run does (its own gate's, never
 * an earlier one).
 */
export function readGateFile(root, file) {
  const empty = uncounted()
  const read = readRepoFile(root, file)
  if (!read.ok) return { file, reading: 'not read', reason: read.reason, ...empty }
  let input
  try {
    input = JSON.parse(read.text)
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
  const warnings = [...r.byFile.flatMap(group => group.findings), ...r.unscoped].filter(f => f.severity === 'warning')
  const listed = [...rowsOf('blocker', r.blockers), ...rowsOf('malformed', r.malformed), ...rowsOf('warning', warnings)]
  return {
    file,
    reading: r.passed ? 'passed' : 'blocked',
    reason: null,
    counts: { blocker, warning, suggestion },
    malformed: r.malformed.length,
    blockerFiles,
    listed
  }
}
