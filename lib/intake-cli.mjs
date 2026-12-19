// The `interlock intake` subcommand (change record-the-tier-and-lane-a-change-would-take,
// spec intake/shadow-tier, design section 6): the reading verb and the record verb.
//
//   interlock intake <change> [--base <ref>] [--json]            prints the reading; writes nothing
//   interlock intake record --point dispatch --route <skill> [--change <name>]
//   interlock intake record --point spec --change <name>         appends one row
//
// This module gathers nothing of its own and holds no rule: the facts come from
// `lib/intake-facts.mjs`, the reading and the row from `lib/intake-points.mjs`. What only the entry file has (its output and exit helpers, the ref
// check, the state home and the git readers) comes in as `io`, as for every `*-cli` module.
//
// A record prints neither a tier, a lane, a depth nor a signal (design D8): the line a skill
// runs is a bookkeeping call, not a reading. A failed write is a line, never an exit code.

import { join } from 'node:path'
import { factsFromChange, factsFromMergeInput } from './intake-facts.mjs'
import { readingOf, recordDispatchPoint, recordSpecPoint } from './intake-points.mjs'
import { INTAKE_DIR, INTAKE_ROUTES } from './intake-record.mjs'
import { gatherMergeEvidence } from './merge-evidence.mjs'

const RECORD_POINTS = ['dispatch', 'spec']
const SIGNALS = ['wide', 'long', 'devops', 'human']

const str = v => (typeof v === 'string' && v.trim() ? v.trim() : null)
const show = v => (v === null || v === undefined ? 'not established' : String(v))

function formatReading(change, reading) {
  const lines = [
    `intake: ${change}  shadow; nothing routes on it`,
    `  tier   ${show(reading.tier)}`,
    `  lane   ${show(reading.lane)}`,
    `  depth  ${show(reading.depth)}`
  ]
  for (const s of SIGNALS) lines.push(`  ${s.padEnd(6)} ${reading.signals[s] === null ? 'not established' : reading.signals[s] ? 'raised' : 'not raised'}`)
  for (const [key, value] of Object.entries(reading.inputs)) lines.push(`  ${key.padEnd(12)} ${show(value)}`)
  for (const n of reading.notEstablished) lines.push(`  not established: ${n.signal}: ${n.reason}`)
  return lines.join('\n') + '\n'
}

/** The planned reading, or with a base the reading of the diff from that base to HEAD. */
function readFacts(io, root, name, base) {
  if (!base) return factsFromChange(root, name, io.git)
  const { input, notes } = gatherMergeEvidence(root, {
    change: name,
    base,
    headSha: io.headShaOf(root),
    deps: io.git
  })
  for (const note of notes) io.warn(`${note.what}: ${note.reason}`)
  return factsFromMergeInput(root, name, input)
}

function reading(io, root, positional, flags, json) {
  const name = io.requireChange(root, str(flags.change) || positional[1], json)
  const base = io.baseRefOf(root, flags)
  const out = readingOf(readFacts(io, root, name, base))
  io.emit(
    json,
    { change: name, tier: out.tier, lane: out.lane, depth: out.depth, signals: out.signals, inputs: out.inputs, notEstablished: out.notEstablished },
    formatReading(name, out)
  )
}

function record(io, root, flags, json) {
  const point = str(flags.point)
  if (!RECORD_POINTS.includes(point)) {
    const hint = point === 'close' || point === 'settle' ? `: the CLI itself writes ${point}, and no skill line does` : ''
    io.die(`intake record --point ${point ?? '<missing>'} is refused${hint}; a skill records ${RECORD_POINTS.join(' or ')} (the CLI itself writes close and settle)`)
  }
  const route = str(flags.route)
  if (point === 'dispatch' && (!route || !INTAKE_ROUTES.includes(route))) {
    io.die(`intake record --point dispatch needs --route ${route ? `to be one of: ${INTAKE_ROUTES.join(', ')} (got ${route})` : `<skill>: ${INTAKE_ROUTES.join(', ')}`}`)
  }
  const requested = str(flags.change)
  // A flag given with no name is not the same as no flag: the row would say no change existed.
  if (flags.change !== undefined && !requested) io.die('intake record --change needs a change name')
  if (point === 'spec' && !requested) io.die('intake record --point spec needs --change <name>')
  // A change that does not resolve ends the command before anything is written.
  const change = requested ? io.requireChange(root, requested, json) : null

  const resolved = io.home()
  const { home } = resolved
  // The planned reading takes REVIEW.md at HEAD through the entry file's own git reader.
  const deps = { factsFromChange: (r, n) => factsFromChange(r, n, io.git) }
  const written =
    point === 'dispatch' ? recordDispatchPoint(home, root, { route, change }, deps) : recordSpecPoint(home, root, { change }, deps)
  const reason = written.written ? null : written.reason || 'the record could not be written'
  // A home that could not be resolved is the working root: the report may never read the row there.
  if (resolved.resolvedFrom === 'fallback') {
    io.warn(
      `intake record ${written.written ? `written to ${join(home, INTAKE_DIR)}` : `not written under ${home}`}: ` +
        `state home not resolved (${resolved.reason || 'unknown'})`
    )
  }
  // On standard error, so neither the one printed line nor the `--json` object changes.
  if (written.notice) io.warn(written.notice)
  io.emit(
    json,
    { recorded: written.written === true, point, file: written.path ?? null, reason },
    written.written ? `intake: recorded (${point})  shadow; nothing routes on it\n` : `INTAKE NOT RECORDED: ${reason}\n`
  )
}

/**
 * @param {object} io `emit`, `die`, `warn`, `requireChange`, `baseRefOf`, `headShaOf`,
 *   `home()` (the corpus home) and `git` (the readers the merge gather takes)
 */
export function intakeCommand(io, root, positional, flags, json) {
  if (positional[1] === 'record') return record(io, root, flags, json)
  return reading(io, root, positional, flags, json)
}
