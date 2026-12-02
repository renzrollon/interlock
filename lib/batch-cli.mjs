// The `interlock batch` subcommand: `check`, `status` and `note` over a spec
// batch plan (change `spec-several-changes-in-one-run`, spec `spec/batch-run`,
// design sections 2-9 and 17).
//
// The decisions are `lib/batch.mjs`'s: `assessBatch` checks the plan and derives
// each item's state, `cardLines` renders the card, `noteItem` is the only verb
// that writes the plan (the session writes it first). This module reads the
// arguments, prints what those returned and sets the exit code.
//
// The entry file's own output and exit helpers come in as `io` (`emit`, `die`),
// so stdout and exit codes stay exactly the CLI's, as in `lib/checkpoint-cli.mjs`.
//
// Every verb prints one object with `--json` and its lines without, on standard
// output, and exits 1 when the plan or the note is refused. `check` and `status`
// write nothing. The status object carries no `lines`: the card is the text
// form, and the loop that reads the object several times a run prints none of it
// (PR #50 review, M21). A refused status prints the check's fields, `lines`
// included.

import { assessBatch, cardLines, noteItem } from './batch.mjs'

/** The check's fields, in the order the procedure reads them. */
const checkFields = r => ({ ok: r.ok, problems: r.problems, order: r.order, over: r.over, cap: r.cap, lines: r.lines })

const text = lines => (lines.length ? `${lines.join('\n')}\n` : '')

/**
 * A flag that takes no value. The entry file's parser gives a flag followed by a
 * word that word as its value, so `--resume <plan>` would read the plan as the
 * flag's value: a string here is a positional the flag swallowed, given back.
 */
function takeSwitch(flags, name, rest) {
  const value = flags[name]
  if (typeof value === 'string') {
    rest.push(value)
    return true
  }
  return value === true
}

/** The plan path and what follows it: the positionals after the verb, swallowed words included. */
function argsOf(positional, flags, switches) {
  const rest = positional.slice(2)
  const on = {}
  for (const name of switches) on[name] = takeSwitch(flags, name, rest)
  return { plan: rest[0], change: rest[1], extra: rest.slice(2), on }
}

function needPlan(io, plan, verb) {
  if (typeof plan !== 'string' || !plan.trim()) io.die(`batch ${verb} needs a plan path: interlock batch ${verb} <plan>`)
}

/** Print a result and exit 1 when it is refused. */
function finish(io, json, obj, lines, ok) {
  io.emit(json, obj, text(lines))
  if (!ok) process.exit(1)
}

/** What a note recorded, as one line. */
function notedLine(change, fact) {
  if (fact.credit) return 'BATCH NOTE: the batch is credited'
  if (fact.brief) return `BATCH NOTE: ${change} — brief recorded`
  if (fact.defer !== undefined) return `BATCH NOTE: ${change} — deferral recorded`
  return `BATCH NOTE: ${change} — deferral cleared`
}

/**
 * `interlock batch check|status|note`.
 */
export function batchCommand(io, root, positional, flags, json) {
  const verb = positional[1]
  switch (verb) {
    case 'check': {
      const { plan, on } = argsOf(positional, flags, ['resume'])
      needPlan(io, plan, 'check')
      // The check prints no item, so it reads none of their files.
      const r = assessBatch(root, plan, { resume: on.resume, shallow: true })
      finish(io, json, checkFields(r), r.lines, r.ok)
      return
    }
    case 'status': {
      const { plan } = argsOf(positional, flags, [])
      needPlan(io, plan, 'status')
      const r = assessBatch(root, plan, { reader: true })
      if (!r.ok) {
        finish(io, json, checkFields(r), r.lines, false)
        return
      }
      const lines = cardLines(r)
      const { ok, plan: path, title, items, next, gates, allClean, credited, order, over, cap } = r
      finish(io, json, { ok, plan: path, title, items, next, gates, allClean, credited, order, over, cap }, lines, true)
      return
    }
    case 'note': {
      const { plan, change, extra, on } = argsOf(positional, flags, ['clear', 'credit'])
      needPlan(io, plan, 'note')
      const fact = {}
      if (flags.brief !== undefined) fact.brief = typeof flags.brief === 'string' ? flags.brief : ''
      if (flags.defer !== undefined) fact.defer = typeof flags.defer === 'string' ? flags.defer : ''
      if (on.clear) fact.clear = true
      if (on.credit) fact.credit = true
      const r = extra.length
        ? { ok: false, problem: 'batch note takes a plan, at most one change and one flag' }
        : noteItem(root, plan, change ?? null, fact)
      const lines = [r.ok ? notedLine(change, fact) : `BATCH NOTE REFUSED: ${r.problem}`]
      finish(io, json, { ok: r.ok, problem: r.ok ? null : r.problem, plan, change: change ?? null, lines }, lines, r.ok)
      return
    }
    default:
      io.die('batch needs a verb: check, status or note')
  }
}
