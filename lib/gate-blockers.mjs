// The blockers of a change's artifact gate, by change name, for
// `interlock checkpoint <change> --blockers` and the scoped re-gate's brief
// (spec/gate-repair, design 1 and 4).
//
// `gateBlockers(root, change, gate)` takes a `readArtifactGate` (or
// `readGateFile`) result, reads that findings file again, and lists each blocker
// and each finding the gate rejected with the ledger row that answered it. It
// reads files and writes none. `blockerLines(fields)` is pure.
//
// The findings text is untrusted data: every value printed in the text form is
// one line, with no control character.

import { basename } from 'node:path'

import { inspectChange } from './artifacts.mjs'
import { evaluateGate, findingId } from './findings.mjs'
import { readLedger } from './ledger.mjs'
import { LIMITS } from './limits.mjs'
import { readRepoFile } from './repo-file.mjs'
import { changedSinceOf } from './review-cli.mjs'
import { plainLine } from './verify.mjs'

const REJECTED_TITLE = 'Rejected by the owner:'

const literal = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Whether `text` holds `token` whole: not as part of a longer id or file name. */
const holds = (text, token) =>
  new RegExp(`(?<![A-Za-z0-9_-])${literal(token)}(?![A-Za-z0-9_-]|\\.[A-Za-z0-9])`).test(text)

const orNull = value => value ?? null

/** One entry per id, blockers first and then rejected findings, in the file's order. */
function entriesOf(result, rows, fileName) {
  const byId = new Map()
  const all = [
    ...result.blockers.map(f => ({ kind: 'blocker', f })),
    ...result.malformed.map(f => ({ kind: 'rejected', f }))
  ]
  for (const { kind, f } of all) {
    const id = findingId(f)
    const seen = byId.get(id)
    if (seen) {
      seen.copies += 1
      continue
    }
    const row = rows.find(
      r => r.valid && r.class === 'agent_resolved' && holds(r.evidence, id) && holds(r.evidence, fileName)
    )
    const rejected = row && /^reject/i.test(row.resolution) && row.evidence.includes('human decision')
    byId.set(id, {
      id,
      kind,
      file: orNull(f.file),
      line: orNull(f.line),
      passage: orNull(f.passage),
      title: orNull(f.title),
      description: orNull(f.description),
      suggestion: orNull(f.suggestion),
      copies: 1,
      decided: row ? row.id : null,
      rejectedBy: rejected ? row.id : null
    })
  }
  return [...byId.values()]
}

/** The findings file evaluated, or why it was not. */
function evaluate(root, file) {
  const read = readRepoFile(root, file)
  if (!read.ok) return { reason: read.reason }
  try {
    return { result: evaluateGate(JSON.parse(read.text)) }
  } catch (err) {
    return { reason: (err && err.message) || String(err) }
  }
}

/** Whether the change was edited after the gate: the `--since` brief's own comparison. */
function changedSince(root, change, file) {
  const not = reason => ({ compared: false, share: null, files: [], reason })
  if (!file) return not('there is no findings file')
  const diff = changedSinceOf(root, change, inspectChange(root, change).path, file)
  if (diff.fallback) return not(diff.fallback)
  const files = [...diff.changed, ...diff.addedFiles, ...diff.removedFiles].map(f => f.path)
  return { compared: true, share: diff.share, files, reason: null }
}

/**
 * The listing's fields (design 1), `lines` included.
 *
 * @param {string} root
 * @param {string} change
 * @param {{file: string|null, reading: string, reason: string|null, counts: object|null, malformed: number}} gate
 * @returns {{gateReading: string, blockers: object[], undecided: number, carried: string[],
 *   changed: {compared: boolean, share: number|null, files: string[], reason: string|null}, lines: string[]}}
 */
export function gateBlockers(root, change, gate) {
  let { reading: gateReading, reason } = gate
  let blockers = []
  let carried = []
  if (gateReading === 'passed' || gateReading === 'blocked') {
    const evaluated = evaluate(root, gate.file)
    if (!evaluated.result) {
      gateReading = 'not read'
      reason = evaluated.reason
    } else {
      const { result } = evaluated
      carried = [...result.byFile.flatMap(group => group.findings), ...result.unscoped]
        .filter(f => f.severity === 'warning' && typeof f.title === 'string' && f.title.startsWith(REJECTED_TITLE))
        .map(f => f.title)
      if (gateReading === 'blocked') {
        blockers = entriesOf(result, readLedger(root, change).rows, basename(gate.file))
      }
    }
  }
  const fields = {
    gateReading,
    blockers,
    undecided: blockers.filter(b => b.decided === null).length,
    carried,
    changed: changedSince(root, change, gate.file)
  }
  const { counts, malformed, file } = gate
  return { ...fields, lines: blockerLines({ ...fields, findings: file, counts, malformed, reason }) }
}

/** One line, cut at the checkpoint reading's bound with the count of what was cut. */
function cut(value) {
  const line = plainLine(value)
  const cap = LIMITS.checkpointReadChars
  return line.length > cap ? `${line.slice(0, cap)}… (${line.length - cap} more characters cut)` : line
}

function entryLines(entry, n) {
  const path = plainLine(entry.file)
  const where = path ? `${path}${Number.isInteger(entry.line) ? `:${entry.line}` : ''}` : 'no file given'
  const head = [
    `${n}. ${entry.id}`,
    entry.kind === 'rejected' ? 'rejected by the gate' : 'blocker',
    where,
    entry.decided === null ? 'unanswered' : `answered by ${plainLine(entry.decided)}`,
    ...(entry.copies > 1 ? [`in the file ${entry.copies} times`] : [])
  ].join(' · ')
  return [
    head,
    `   title: ${plainLine(entry.title) || 'none given'}`,
    ...(!Number.isInteger(entry.line) && plainLine(entry.passage) ? [`   passage: ${cut(entry.passage)}`] : []),
    `   why: ${cut(entry.description) || 'none given'}`,
    `   proposed fix: ${cut(entry.suggestion) || 'none given'}`
  ]
}

/**
 * The text form of the listing, one entry per line. Pure.
 *
 * @param {{gateReading: string, blockers: object[], undecided: number, changed: object,
 *   findings: string|null, counts: object|null, malformed: number, reason: string|null}} fields
 * @returns {string[]}
 */
export function blockerLines({ gateReading, blockers, undecided, changed, findings, counts, malformed, reason }) {
  const file = findings ? [`findings file: ${findings}`] : []
  if (gateReading === 'none') {
    const why = 'no findings file is recorded under .claude/metrics/'
    return [`gate: ${why}`, `nothing to repair: ${why}`]
  }
  if (gateReading === 'not read' || gateReading === 'no findings list') {
    let why = `${findings} carries no findings list`
    if (gateReading === 'not read') {
      why = findings
        ? `${findings} was not read (${plainLine(reason)})`
        : `.claude/metrics could not be listed (${plainLine(reason)})`
    }
    return [`gate: ${why}`, ...file, `blockers not known: ${why}`]
  }
  const gateLine =
    `gate: ${gateReading} · blocker ${counts.blocker} · warning ${counts.warning} · ` +
    `suggestion ${counts.suggestion} · malformed ${malformed}`
  if (gateReading === 'passed') return [gateLine, ...file, 'nothing to repair: the gate passed']

  let since = `not compared (${plainLine(changed.reason)})`
  if (changed.compared) {
    since = changed.files.length ? `${changed.share}% (${changed.files.map(f => plainLine(f)).join(', ')})` : 'nothing'
  }
  return [
    gateLine,
    ...file,
    `changed since that gate: ${since}`,
    `blockers: ${blockers.length} · answered ${blockers.length - undecided} · unanswered ${undecided}`,
    ...blockers.flatMap((entry, i) => ['', ...entryLines(entry, i + 1)])
  ]
}
