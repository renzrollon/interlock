// The `interlock depends` subcommand: `add`, `drop`, `check` and `order`
// (change `say-what-a-change-waits-for`, spec `change-dependencies`, design §4,
// §5 and §11).
//
// The decisions are `lib/depends.mjs`'s: `recordBase` and `dropBase` write the
// record, `assessDepends` is the check. This module reads the arguments, resolves
// the change the way the CLI's other verbs do, prints what those functions
// returned, and sets the exit code. `depends order` is the one verb that reads
// every active change, so its listing lives here.
//
// The entry file's own output and exit helpers come in as `io` (`emit`, `die`),
// so stdout and exit codes stay exactly the CLI's, as in `lib/checkpoint-cli.mjs`.
//
// Every verb prints one object with `--json` and the same lines without it, on
// standard output, and exits 1 when its result holds an error. A change
// directory whose name is not one plain name is left out of every name this
// module prints.

import { inspectChange, listChanges, resolveChange } from './artifacts.mjs'
import {
  ODD_PROBLEM,
  assessDepends,
  baseState,
  cycleLine,
  dropBase,
  findCycle,
  landingOrder,
  problemLine,
  readRecord,
  recordBase,
  unreadableLine
} from './depends.mjs'
import { isChangeName } from './ship-stage.mjs'

const NOT_PLAIN = 'a change name must be one directory name under openspec/changes'
const FREE_STATES = new Set(['built', 'landed'])
const ORDER_AGAIN = 'interlock depends order'
const codeOf = err => (err && typeof err.code === 'string' ? err.code : 'an error')

const str = value => (typeof value === 'string' ? value : '')

/**
 * The name of the change this verb is for: `--change` when given, else the
 * positional after the verb; with neither, the one active change. A name that
 * does not resolve (an archived one included) answers `error` and `candidates`
 * and exits 1, as `requireChange` does, with no directory name that is not one
 * plain name in either.
 */
function resolveName(io, root, positional, flags, json) {
  const requested = str(flags.change).trim() || positional[2]
  const resolved = resolveChange(root, requested)
  if (!resolved.error && isChangeName(resolved.name)) return resolved.name
  const plain = requested === undefined || isChangeName(requested)
  const error = resolved.error ? (plain ? resolved.error : `change not found: ${NOT_PLAIN}`) : 'a change directory name is not one plain name'
  const candidates = (resolved.candidates ?? listChanges(root)).filter(isChangeName)
  if (json) {
    io.emit(true, { error, candidates }, '')
    process.exit(1)
  }
  io.die(`${error}${candidates.length ? `\n  candidates: ${candidates.join(', ')}` : ''}`)
}

/** Print one result: its object with `--json`, its lines without; exit 1 when it holds an error. */
function finish(io, json, result) {
  io.emit(json, result, result.lines.length ? `${result.lines.join('\n')}\n` : '')
  if (result.errors.length) process.exit(1)
}

/**
 * Every active change after the active changes it builds on, ties broken by
 * name. Never throws. `order` is null when an unreadable record or a cycle
 * stops it, and `errors` then says which. A change whose task list could not
 * be read is still ordered: its state is `unread`, its tasks are null, a
 * `problems` entry names the file, and nothing that builds on it reads free.
 * @returns {{ order: object[]|null, errors: {code: string, message: string}[], problems: {input: string, reason: string}[], lines: string[] }}
 */
export function assessOrder(root) {
  try {
    return orderChanges(root)
  } catch {
    const message = 'DEPENDS INPUT NOT READ: the order (the check could not finish) — nothing is ordered'
    return { order: null, errors: [{ code: 'failed', message }], problems: [], lines: [message] }
  }
}

function orderChanges(root) {
  const listed = listChanges(root)
  const names = listed.filter(isChangeName)
  const problems = names.length < listed.length ? [{ ...ODD_PROBLEM }] : []
  const said = p => problemLine(p, ORDER_AGAIN)
  const stop = errors => ({ order: null, errors, problems, lines: [...errors.map(e => e.message), ...problems.map(said)] })

  const basesOf = new Map()
  const unreadable = []
  for (const name of names) {
    const rec = readRecord(root, name)
    if (rec.kind === 'bad') unreadable.push({ code: 'unreadable', message: unreadableLine(name, rec.reason) })
    else basesOf.set(name, rec.kind === 'ok' ? rec.entries.map(e => e.change).filter(b => b !== name) : [])
  }
  // An order drawn with an edge set that could not be read would be a guess.
  if (unreadable.length) return stop(unreadable)

  const cycle = findCycle(names, name => basesOf.get(name) ?? [])
  if (cycle) return stop([{ code: 'cycle', message: cycleLine(cycle) }])
  const sorted = landingOrder(names, name => basesOf.get(name) ?? [], names)
  if (sorted === null) return stop([{ code: 'cycle', message: cycleLine([]) }])

  const own = new Map()
  for (const name of names) {
    try {
      const info = inspectChange(root, name)
      const total = info.exists ? info.tasks.total : 0
      const done = info.exists ? info.tasks.done : 0
      own.set(name, { ...baseState({ found: 'active', tasks: { total, done } }) })
    } catch (err) {
      // Not `open`: whether it is built was not read, and the line below says which file.
      own.set(name, { state: 'unread', tasks: null })
      problems.push({ input: `openspec/changes/${name}/tasks.md`, reason: `could not be read (${codeOf(err)})` })
    }
  }
  const stateOf = base => {
    if (own.has(base)) return own.get(base).state
    return resolveChange(root, base, { archived: true }).error ? 'missing' : 'landed'
  }

  const order = sorted.map(name => {
    const { state, tasks } = own.get(name)
    const bases = basesOf.get(name) ?? []
    const waitsFor = bases.filter(b => !FREE_STATES.has(stateOf(b)))
    return { change: name, state, tasks, bases, waitsFor, free: waitsFor.length === 0 }
  })
  const rows = order.map(
    (o, i) =>
      `${i + 1}. ${o.change} — ${o.tasks ? `${o.state} (${o.tasks.done} of ${o.tasks.total} done)` : 'state not read'} · ${o.free ? 'free' : `waits for ${o.waitsFor.join(', ')}`}`
  )
  return { order, errors: [], problems, lines: [...(rows.length ? rows : ['(none)']), ...problems.map(said)] }
}

/**
 * `interlock depends add|drop|check|order`. `add` and `drop` take the base as
 * `--on`; `add` also takes `--why` and `--again`. `check`, `add` and `drop` read
 * the change as `checkpointCommand` does.
 */
export function dependsCommand(io, root, positional, flags, json) {
  const verb = positional[1]
  switch (verb) {
    case 'add': {
      const change = resolveName(io, root, positional, flags, json)
      finish(io, json, recordBase(root, change, str(flags.on), str(flags.why), { again: flags.again === true }))
      return
    }
    case 'drop': {
      const change = resolveName(io, root, positional, flags, json)
      finish(io, json, dropBase(root, change, str(flags.on)))
      return
    }
    case 'check': {
      const change = resolveName(io, root, positional, flags, json)
      finish(io, json, assessDepends(root, change))
      return
    }
    case 'order':
      finish(io, json, assessOrder(root))
      return
    default:
      io.die('depends needs a verb: add, drop, check or order')
  }
}
