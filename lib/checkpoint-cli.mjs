// The `interlock checkpoint <change>` subcommand: the spec checkpoint's card,
// printed from the change's own files (make-the-run-surfaces-interactive, spec
// spec/checkpoint-card, design D14, D24).
//
// The card itself is `lib/checkpoint-card.mjs`, the same renderer the spec pane
// draws. This module only gathers its fields through the readers the CLI already
// has: the change's artifacts, the ledger audit, the validate result, and the
// newest review-artifacts findings file with the gate's reading of it, which
// `lib/gate-reading.mjs` shares with the batch card.
//
// It writes nothing and starts no process. The gate's reading calls
// `evaluateGate`, never the `--metrics` path, so no corpus line is appended.
//
// The entry file's own output and exit helpers come in as `io` (`emit`,
// `requireChange`), so stdout and exit codes stay exactly the CLI's.

import { formatInspection, inspectChange, journeyGaps } from './artifacts.mjs'
import { checkpointCard } from './checkpoint-card.mjs'
import { assessDepends, cardRows } from './depends.mjs'
import { readArtifactGate } from './gate-reading.mjs'
import { formatLedger, readLedger } from './ledger.mjs'

/**
 * The gate's reading (`readArtifactGate`), as a whole card line. A metrics
 * directory that cannot be listed is said, with the error's code: it is not "no
 * findings file", because a file may be there (PR #50 round 0, F-72da97b4 and
 * F-a75409fa).
 */
function gateLine(gate) {
  if (!gate.file && gate.reading === 'not read') return `gate: .claude/metrics could not be listed (${gate.reason})`
  if (!gate.file) return 'gate: no findings file is recorded under .claude/metrics/'
  if (gate.reading === 'not read') return `gate: ${gate.file} was not read (${gate.reason})`
  if (gate.reading === 'no findings list') return `gate: ${gate.file} carries no findings list`
  const { blocker, warning, suggestion } = gate.counts
  return `gate: ${gate.reading} · blocker ${blocker} · warning ${warning} · suggestion ${suggestion} · malformed ${gate.malformed}`
}

/** One line of text; whitespace collapsed. */
const oneLine = text => String(text).replace(/\s+/g, ' ').trim()

/**
 * The fields `checkpointCard` renders, for a change that resolved. Reads files
 * and writes none.
 *
 * @returns {{change: string, artifacts: Array<{id: string, path: string, status: string}>,
 *   ledger: string, ledgerRows: Array<{id: string, question: string}>,
 *   validate: string, buildsOn: string[], gate: string, findings: string|null}}
 */
export function checkpointFields(root, change) {
  const inspected = inspectChange(root, change)
  const base = `openspec/changes/${change}`
  const statusOf = file => (inspected.present.includes(file) ? 'present' : 'missing')
  const artifacts = [
    { id: 'proposal', path: `${base}/proposal.md`, status: statusOf('proposal.md') },
    { id: 'design', path: `${base}/design.md`, status: statusOf('design.md') },
    { id: 'tasks', path: `${base}/tasks.md`, status: statusOf('tasks.md') },
    { id: 'specs', path: `${base}/specs/`, status: inspected.specFiles.length ? 'present' : 'missing' }
  ]

  const parsed = readLedger(root, change)
  const needsHuman = (parsed.rows || []).filter(r => r.valid && r.class === 'needs_human')
  const ledger = `ledger: ${oneLine(formatLedger(parsed).split('\n')[0])}`
  const ledgerRows = needsHuman.map(r => ({ id: r.id, question: oneLine(r.question || '') }))

  const problems = inspected.problems.map(oneLine).filter(Boolean)
  // The card prints the verdict, not the journey lines; a journeys check that
  // did not run, or ran without a source, is still said beside it (D42).
  const gaps = journeyGaps(inspected).map(oneLine).filter(Boolean)
  const validate = `validate: ${oneLine(formatInspection(inspected).split('\n')[0])}${
    problems.length ? ` · ${problems.length} problem(s): ${problems.join('; ')}` : ''
  }${gaps.length ? ` · ${gaps.join('; ')}` : ''}`

  const gate = readArtifactGate(root, change)
  const buildsOn = cardRows(assessDepends(root, change))
  return { change, artifacts, ledger, ledgerRows, validate, buildsOn, gate: gateLine(gate), findings: gate.file }
}

/**
 * `interlock checkpoint [<change>] [--json]`. Exit 0 when the change resolves,
 * whatever the card says: the verb reports the checkpoint and gates nothing. A
 * change that does not resolve exits 1 through `io.requireChange`, naming the
 * open changes.
 */
export function checkpointCommand(io, root, positional, flags, json) {
  const requested = typeof flags.change === 'string' && flags.change.trim() ? flags.change.trim() : positional[1]
  const change = io.requireChange(root, requested, json)
  const fields = checkpointFields(root, change)
  io.emit(json, fields, checkpointCard(fields).map(line => line.text).join('\n') + '\n')
}
