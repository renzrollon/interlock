// The `interlock batch` subcommand: `check`, `status` and `note` over a spec
// batch plan (change `spec-several-changes-in-one-run`, spec `spec/batch-run`,
// design sections 2-9 and 17), and `refs` and `issue`, which read the issues a
// batch is named by (change `read-linked-issues-into-a-spec-batch`, spec
// `spec/batch-issues`, design sections 1-4).
//
// The decisions are `lib/batch.mjs`'s: `assessBatch` checks the plan and derives
// each item's state, `cardLines` renders the card, `noteItem` is the only verb
// that writes the plan (the session writes it first). This module reads the
// arguments, prints what those returned and sets the exit code.
//
// The entry file's own output and exit helpers come in as `io` (`emit`, `die`),
// so stdout and exit codes stay exactly the CLI's, as in `lib/checkpoint-cli.mjs`.
//
// `refs` and `issue` decide nothing either: `lib/batch-issue.mjs` turns a
// reference into a read line and a forge document into an issue file's value.
// This module asks git for the origin remote and whether the issue files are
// ignored, reads the document, passes the clock's time in and writes the file.
//
// Every verb prints one object with `--json` and its lines without, on standard
// output, and exits 1 when the plan, the note, every reference or the issue is
// refused. `refs`, `check` and `status` write nothing. The status object carries
// no `lines`: the card is the text form, and the loop that reads the object
// several times a run prints none of it (PR #50 review, M21). A refused status
// prints the check's fields, `lines` included.

import { spawnSync } from 'node:child_process'
import { readFileSync } from 'node:fs'

import { assessBatch, cardLines, noteItem } from './batch.mjs'
import { ISSUES_DIR, issueFilePath, issueFromGithub, issueFromGitlab, issueLines, readLines } from './batch-issue.mjs'
import { writeRepoFile } from './repo-file.mjs'

/** The `batch` synopsis, which the entry file puts into its usage text. */
export const BATCH_USAGE = `  interlock batch refs <ref>... [--json]    Print the line that reads each named
                                            issue; writes nothing
  interlock batch issue --github <f> --number <n> [--json]
  interlock batch issue --gitlab <f> --number <n> [--json]
                                            Keep one open issue, cleaned, as a
                                            file; <f> is a path or -
  interlock batch check <plan> [--resume] [--json]
                                            Check a spec batch plan and print its
                                            landing order; writes nothing
  interlock batch status <plan> [--json]    Print the batch card, each item's
                                            state read from the repository
  interlock batch note <plan> <change> --brief <path>
  interlock batch note <plan> <change> --defer "<reason>"
  interlock batch note <plan> <change> --clear
  interlock batch note <plan> --credit      Record one fact on the plan`

/** How long one git call may take, as `lib/intake-record.mjs` allows its own. */
const GIT_TIMEOUT_MS = 10_000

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

const git = (root, args) =>
  spawnSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: GIT_TIMEOUT_MS })

/** The origin remote's URL, `null` when there is none, `false` when git did not answer. */
function originOf(root) {
  const r = git(root, ['remote', 'get-url', 'origin'])
  if (r.status === null) return false
  return r.status === 0 ? r.stdout.trim() : null
}

/** Only exit 1 is git saying "not ignored": no repository, or no answer, says nothing. */
function notIgnoredLines(root) {
  if (git(root, ['check-ignore', '-q', '--', `${ISSUES_DIR}/`]).status !== 1) return []
  return [`ISSUE FILES NOT IGNORED BY GIT: add ${ISSUES_DIR}/ to .gitignore; an issue file holds other people's words`]
}

function refsCommand(io, root, typed, json) {
  if (!typed.length) io.die('batch refs needs at least one issue reference: interlock batch refs <ref>...')
  const { reads, refused, elsewhere } = readLines(typed, { origin: originOf(root) })
  const lines = [
    ...refused.map(r => `ISSUE NOT READ: ${r.ref} — ${r.reason}`),
    ...elsewhere.map(r => `ISSUE ON ANOTHER HOST: ${r.ref} — it is read from ${r.host}, and origin is on ${r.home}`),
    ...notIgnoredLines(root)
  ]
  const ok = reads.length > 0
  finish(io, json, { ok, reads, refused, lines }, [...lines, ...reads.map(r => r.line)], ok)
}

/** The one document `batch issue` was given, and the parser of its forge. */
function documentOf(io, flags) {
  const given = [
    ['github', issueFromGithub],
    ['gitlab', issueFromGitlab]
  ].filter(([name]) => flags[name] !== undefined)
  if (given.length !== 1 || typeof flags[given[0][0]] !== 'string') {
    io.die('batch issue takes one of --github <file|-> and --gitlab <file|->')
  }
  const [[name, parse]] = given
  const source = flags[name]
  if (source === '-') return { parse, text: io.readStdin() }
  try {
    return { parse, text: readFileSync(source, 'utf8') }
  } catch (err) {
    io.die(`batch issue: the --${name} file could not be read (${err.code ?? 'an error'})`)
  }
}

function issueCommand(io, root, extra, flags, json) {
  const typed = typeof flags.number === 'string' && /^[1-9][0-9]*$/.test(flags.number) ? Number(flags.number) : 0
  if (!typed || !Number.isSafeInteger(typed)) io.die('batch issue needs --number <n>, a positive whole number')
  if (extra.length) io.die('batch issue takes --github or --gitlab and --number, and no other word')
  const { parse, text: document } = documentOf(io, flags)
  const refuse = reason => {
    const lines = [`ISSUE NOT READ: #${typed} — ${reason}`]
    finish(io, json, { ok: false, problem: reason, number: typed, file: null, lines }, lines, false)
  }
  const read = parse(document, { number: typed, readAt: new Date().toISOString() })
  if (!read.ok) return refuse(read.reason)
  const file = issueFilePath(read.issue)
  const written = writeRepoFile(root, file, `${JSON.stringify(read.issue, null, 2)}\n`)
  if (!written.ok) return refuse(`its file was not written: ${written.reason}`)
  // What strangers wrote stays in the file (design D24), beside the note that says what it is.
  const { schema, note, title, labels, body, ...facts } = read.issue
  const lines = issueLines(read.issue, file)
  finish(io, json, { ok: true, problem: null, ...facts, file, lines }, lines, true)
}

/**
 * `interlock batch refs|issue|check|status|note`.
 */
export function batchCommand(io, root, positional, flags, json) {
  const verb = positional[1]
  switch (verb) {
    case 'refs':
      refsCommand(io, root, positional.slice(2), json)
      return
    case 'issue':
      issueCommand(io, root, positional.slice(2), flags, json)
      return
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
      io.die('batch needs a verb: refs, issue, check, status or note')
  }
}
