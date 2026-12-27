// The spec batch: one plan file indexing several changes, checked by the CLI,
// with each item's state derived from the repository on every read and one
// writer for the three facts the repository cannot hold (spec/batch-run, design
// sections 2-9 and 13).
//
// Pure parts: the plan's check (`checkPlan`), its landing order through the base
// change's `findCycle` and `landingOrder`, the state table (`deriveStates`), the
// deferral rule and the card (`cardLines`). I/O parts: `assessBatch`, which reads
// the plan and the repository and writes nothing, and `noteItem`, which writes
// the plan through a temporary file and a rename.
//
// A check problem quotes no text from the plan: an item is named by its `change`
// when that is a kebab-case directory name, and by its position in `items`
// otherwise (D29). The one text of the plan a row prints is a noted deferral, and
// it goes through `planText`. Every name is checked before it is joined to a
// path, and the plan is read inside the repository root, under a published byte
// cap (D32).
//
// An input that cannot be read makes its item `unread`, never clean (D20), and
// the reason names the input and the error's code. `assessBatch` catches what is
// left: a failure nobody foresaw is one problem with exit 1, never a throw and
// never a card.
//
// An item may name the issue file it was drafted from (change
// read-linked-issues-into-a-spec-batch, design sections 6 and 7). The check asks
// that file of an item not written yet: that it reads, that no other item holds
// its issue, and that `after` holds the edges its open blockers ask for.
// `status` reads it on every read and never changes an item's state for it. Its
// text is strangers', so a printed value goes through `planText`, and a URL,
// held to plain characters by `validateIssue`, is printed whole.
//
// One session writes one plan. `noteItem` reads, changes and renames with no
// lock (D27): two notes sent at once can lose one, so the procedure runs every
// note one command at a time.

import { lstatSync, readdirSync, realpathSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'

import { inspectChange, listChanges, resolveChange } from './artifacts.mjs'
import { issueKey, validateIssue } from './batch-issue.mjs'
import { findCycle, landingOrder } from './depends.mjs'
import { findNewestFindingsFile, readArtifactGate } from './gate-reading.mjs'
import { readLedger, summarize } from './ledger.mjs'
import { LIMITS } from './limits.mjs'
import { locateRepoFile, readRepoFile, within, writeRepoFile } from './repo-file.mjs'
import { canonicalizePath } from './risk.mjs'
import { shellQuote } from './session-env.mjs'
import { isChangeName } from './ship-stage.mjs'

export const BATCH_SCHEMA = 'interlock.spec-batch/1'

/** The kinds an item may be. */
export const BATCH_KINDS = Object.freeze(['feature', 'bug-fix'])

/** States an item reads as, in the state table's order (design section 5). */
export const BATCH_STATES = Object.freeze(['landed', 'deferred', 'planned', 'writing', 'unread', 'wide', 'clean', 'blocked', 'written'])

/** A state the loop still acts on; every other state is finished. */
const OPEN_STATES = new Set(['planned', 'writing', 'written'])

const OVER_CAP = 'over the cap'
const TASK_LIST_NOTE = 'gate blocked in its task list'

// What a printed line never holds: a control, bidirectional or zero-width
// character, or a backtick.
const UNPRINTABLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069\ufeff`]/g

// Most characters of one text of the plan a line prints, and a noted reason
// keeps. A display constant of the text form, as `DISPLAY_BOUND` is in
// `lib/depends.mjs`: not a cap the loop obeys, so `interlock limits` lists none.
const PLAN_TEXT_MAX = 200

/** One printable line: whitespace collapsed, nothing `UNPRINTABLE` names. */
const oneLine = value => String(value ?? '').replace(UNPRINTABLE, ' ').replace(/\s+/g, ' ').trim()

/** Text taken from the plan, as one printable line of bounded length. */
export function planText(value) {
  const text = oneLine(value)
  return text.length > PLAN_TEXT_MAX ? `${text.slice(0, PLAN_TEXT_MAX - 1).trimEnd()}…` : text
}

/** A path as one shell word of a printed command: bare when every character is safe, single-quoted otherwise. */
function shellWord(value) {
  const text = oneLine(value)
  return /^[A-Za-z0-9_@%+=:,./-]+$/.test(text) ? text : shellQuote(text)
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonEmpty = v => typeof v === 'string' && v.trim() !== ''
const codeOf = err => (err && typeof err.code === 'string' ? err.code : 'an error')

// The shape OpenSpec gives a change name. A name outside it (`--help`, `Alpha`,
// `.hidden`) is one `openspec new change` refuses or reads as a flag.
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** A name an item may carry: one directory name, in kebab-case. */
const isItemName = name => isChangeName(name) && KEBAB.test(name)

// ---------------------------------------------------------------------------
// The plan file
// ---------------------------------------------------------------------------

const PLAN_UNREAD = 'the plan could not be read'
const PLAN_OUTSIDE = 'the plan is outside the repository root: a batch reads and writes its plan inside the repository it runs in'

/**
 * Read and parse the plan: a regular file inside the repository root, not a
 * link, at most `LIMITS.maxBatchPlanBytes` long. Every failure is one fixed
 * reason that quotes nothing from the file. The three verbs read through here,
 * so a plan `note` could not write is one `check` and `status` refuse too.
 *
 * The path is judged once resolved: a plan named through another spelling of
 * the root (a linked parent directory, `/tmp` for `/private/tmp`) is inside it,
 * and `abs` is the resolved path, which the writer then renames over.
 * @returns {{ok: true, plan: any, abs: string} | {ok: false, problem: string}}
 */
function readPlan(root, planPath) {
  if (typeof planPath !== 'string' || !planPath.trim()) return { ok: false, problem: PLAN_UNREAD }
  const top = locateRepoFile(root, '.')
  if (!top.ok) return { ok: false, problem: `${PLAN_UNREAD} (${top.reason})` }
  const abs = resolve(resolve(root), planPath)
  let real
  try {
    // A note renames a new file over the plan: over a link, that would replace
    // the link and leave the file it points to without the note.
    if (lstatSync(abs).isSymbolicLink()) return { ok: false, problem: 'the plan is a link: give the path of the file itself' }
    real = realpathSync(abs)
  } catch (err) {
    return { ok: false, problem: err && err.code === 'ENOENT' ? PLAN_UNREAD : `${PLAN_UNREAD} (${codeOf(err)})` }
  }
  if (!within(top.real, real)) return { ok: false, problem: PLAN_OUTSIDE }
  const read = readRepoFile(root, real, { maxBytes: LIMITS.maxBatchPlanBytes })
  if (!read.ok) return { ok: false, problem: read.absent ? PLAN_UNREAD : `${PLAN_UNREAD}: ${read.reason}` }
  try {
    return { ok: true, plan: JSON.parse(read.text), abs: real }
  } catch {
    return { ok: false, problem: 'the plan is not JSON' }
  }
}

// ---------------------------------------------------------------------------
// The check (design sections 2-4)
// ---------------------------------------------------------------------------

const ARCHIVE = 'openspec/changes/archive'

/** Why a directory cannot be listed, as the error's code; null when it lists, or is not there (`ENOENT`). */
function listError(dir) {
  try {
    readdirSync(dir)
    return null
  } catch (err) {
    return err && err.code === 'ENOENT' ? null : codeOf(err)
  }
}

/**
 * What the repository already holds, for the "already exists" problems and the
 * edges to changes outside the plan. A directory that is there and cannot be
 * listed is never read as an empty one: `active` is null for the changes, and
 * `archiveError` holds the error's code for the archive, where `isArchived`
 * then answers false for every name and the caller says the archive was not read.
 * @returns {{active: Set<string>|null, archiveError: string|null, isArchived: (name: string) => boolean,
 *   findings: (name: string) => {file: string|null, error: string|null},
 *   issue: (path: string) => ReturnType<typeof readIssue>, cites: (name: string) => string[]}}
 */
function repositoryView(root) {
  const changesDir = join(root, 'openspec', 'changes')
  let active = null
  if (listError(changesDir) === null) {
    try {
      active = new Set(listChanges(root))
    } catch {
      active = null
    }
  }
  const archiveError = listError(join(changesDir, 'archive'))
  const isArchived = name => {
    if (archiveError) return false
    try {
      return resolveChange(root, name, { archived: true }).archived === true
    } catch {
      return false
    }
  }
  return {
    active,
    archiveError,
    isArchived,
    findings: name => findNewestFindingsFile(root, name),
    issue: path => readIssue(root, path),
    cites: name => citedIssues(root, name)
  }
}

// A URL as it stands in a sentence or a Markdown link. No issue's is this long,
// and the bound keeps the trim below cheap on a text nobody checked.
const URLS = /https?:\/\/[^\s<>()[\]"'`]{1,500}/g

/**
 * The keys of what the proposal of an active change links to. One written from an
 * issue names that issue there. A proposal that cannot be read names nothing.
 */
function citedIssues(root, name) {
  if (!isItemName(name)) return []
  const read = readRepoFile(root, `openspec/changes/${name}/proposal.md`)
  if (!read.ok) return []
  return (read.text.match(URLS) || []).map(url => issueKey(url.replace(/[.,;:!?*_]+$/, '')))
}

/**
 * An issue file read back: its value, or the fixed reason it cannot be used.
 * No reason quotes the file.
 * @returns {{ok: true, issue: object} | {ok: false, absent?: true, reason: string}}
 */
function readIssue(root, path) {
  const read = readRepoFile(root, path, { maxBytes: LIMITS.maxIssueFileBytes })
  if (!read.ok) return read
  let value
  try {
    value = JSON.parse(read.text)
  } catch {
    return { ok: false, reason: 'it is not JSON' }
  }
  const shape = validateIssue(value)
  return shape.ok ? { ok: true, issue: value } : shape
}

const authorText = author => planText(author) || 'unknown'

/**
 * What the check asks of the items that name an issue (design section 6). Only
 * an unwritten item is asked. A written item's file is read while it is there,
 * so that an unwritten item's edge to it is found.
 *
 * @param {object[]} items the items whose name is a change name
 * @param {ReturnType<typeof repositoryView>} view
 * @param {(name: string) => boolean} isWritten
 * @returns {{problems: string[], lines: string[]}} `lines` is for a passing check
 */
function checkIssues(items, view, isWritten) {
  const problems = []
  const held = []
  const seen = new Set()
  for (const it of items) {
    // A name listed two times is a problem of its own, and not two holders.
    if (!nonEmpty(it.issue) || seen.has(it.change)) continue
    seen.add(it.change)
    const written = isWritten(it.change)
    const got = view.issue(it.issue)
    if (got.ok) held.push({ name: it.change, after: it.after, written, issue: got.issue, key: issueKey(got.issue.url) })
    else if (!written) problems.push(`${it.change}'s issue file could not be used (${got.reason})`)
  }

  const byKey = new Map()
  for (const entry of held) byKey.set(entry.key, [...(byKey.get(entry.key) || []), entry])
  for (const same of byKey.values()) {
    if (same.length > 1 && same.some(e => !e.written)) {
      problems.push(`${same.map(e => e.name).join(' and ')} name one issue: one issue is one change`)
    }
  }

  // The edges the open blockers ask for, and the blockers neither an item holds
  // nor a change outside the plan that `after` already names.
  const unwritten = held.filter(e => !e.written)
  const asked = new Map()
  const outside = []
  for (const { name, after, issue } of unwritten) {
    const bases = new Set()
    const beyond = []
    const changes = (Array.isArray(after) ? after : []).filter(base => !seen.has(base))
    const builtOn = new Set(changes.flatMap(base => view.cites(base)))
    for (const url of issue.blockers.open) {
      const holders = byKey.get(issueKey(url))
      if (holders) {
        for (const holder of holders) if (holder.name !== name) bases.add(holder.name)
      } else if (!builtOn.has(issueKey(url))) {
        beyond.push(oneLine(url))
      }
    }
    asked.set(name, [...bases])
    if (beyond.length) outside.push(`ISSUE BLOCKED OUTSIDE THE BATCH: ${name} — ${beyond.join(', ')}`)
  }

  // Cycles are looked for in the blockers alone, before `after` is asked: to
  // demand a cycle's edges would ask the plan for a cycle (D22). Each cycle
  // that shares no item with one already named is a problem of its own.
  const basesOf = name => asked.get(name) || []
  let rest = [...asked.keys()]
  for (;;) {
    const left = new Set(rest)
    const cycle = findCycle(rest, name => basesOf(name).filter(base => left.has(base)))
    if (!cycle) break
    problems.push(
      `the issues of ${cycle.join(' → ')} block each other: a person says which goes first, by unlinking one on the forge and reading that issue again, or by removing issue from the item that goes first; either way, that item must then name no other item of the cycle under after`
    )
    rest = rest.filter(name => !cycle.includes(name))
  }
  // An edge is on some cycle when its base leads back to its item.
  const reaches = (from, to, seen = new Set([from])) =>
    basesOf(from).some(base => base === to || (!seen.has(base) && Boolean(seen.add(base)) && reaches(base, to, seen)))
  const onCycle = (name, base) => reaches(base, name)
  for (const { name, after } of unwritten) {
    if (!Array.isArray(after)) continue
    for (const base of basesOf(name)) {
      if (!after.includes(base) && !onCycle(name, base)) problems.push(`${name}'s issue is blocked by ${base}'s issue: add ${base} to its after list`)
    }
  }

  const lines = unwritten.map(({ name, issue }) => `issue: ${name} — ${planText(issue.ref)} by ${authorText(issue.author)} — ${oneLine(issue.url)}`)
  lines.push(...outside)
  const notRead = unwritten.flatMap(({ name, issue }) => {
    const { read, unlisted } = issue.blockers
    if (!read) return [`${name} (none read)`]
    return unlisted > 0 ? [`${name} (${unlisted} not listed)`] : []
  })
  if (notRead.length) lines.push(`ISSUE BLOCKERS NOT READ: ${notRead.join(', ')}`)
  return { problems, lines }
}

/**
 * Check a parsed plan's shape, names, issues, edges and cycles. Pure but for
 * `view`, which answers what already exists and what an issue file holds.
 *
 * @param {*} plan the parsed plan
 * @param {{resume?: boolean, reader?: boolean, cap?: number}} opts `resume` and
 *   `reader` drop the three "already exists" problems, and `reader` asks
 *   nothing of an issue file
 * @param {ReturnType<typeof repositoryView>} view
 * @returns {{problems: string[], names: string[], items: object[], order: string[], over: string[], existing: string[], issueLines: string[]}}
 *   `existing` is what `--resume` took as the plan's own: each name that is a
 *   change, an archived change or has a findings file, with which. `issueLines`
 *   is what a passing check says of the issues.
 */
export function checkPlan(plan, opts, view) {
  const problems = []
  const cap = opts.cap ?? LIMITS.maxBatchChanges
  const fail = () => ({ problems, names: [], items: [], order: [], over: [], existing: [], issueLines: [] })

  if (!isObject(plan)) {
    problems.push('the plan is not a JSON object')
    return fail()
  }
  if (plan.schema !== BATCH_SCHEMA) problems.push(`the plan's schema is not ${BATCH_SCHEMA}`)
  if (!nonEmpty(plan.title)) problems.push('the plan has no title')
  if (!nonEmpty(plan.source)) problems.push('the plan has no source')
  if (!Array.isArray(plan.items)) {
    problems.push('the plan has no items list')
    return fail()
  }
  if (plan.items.length === 0) {
    problems.push('the plan has an empty items list')
    return fail()
  }
  if (plan.credited !== undefined && typeof plan.credited !== 'boolean') problems.push('the plan has a credited field that is not true or false')

  const labelOf = (it, i) => (isObject(it) && isItemName(it.change) ? it.change : `item ${i + 1}`)
  const seen = new Map()
  for (const [i, it] of plan.items.entries()) {
    const label = labelOf(it, i)
    if (!isObject(it)) {
      problems.push(`${label} is not an object`)
      continue
    }
    if (it.change === undefined) problems.push(`${label} has no change name`)
    else if (!isChangeName(it.change)) problems.push(`${label} has a change name that is not one directory name`)
    else if (!KEBAB.test(it.change)) problems.push(`${label} has a change name that is not kebab-case: lowercase letters and digits, joined by single hyphens`)
    else seen.set(it.change, (seen.get(it.change) || 0) + 1)
    if (!nonEmpty(it.intent)) problems.push(`${label} has no intent`)
    if (!BATCH_KINDS.includes(it.kind)) problems.push(`${label} has no kind of ${BATCH_KINDS.join(' or ')}`)
    if (!Array.isArray(it.after)) problems.push(`${label} has no after list`)
    if (it.brief !== undefined && it.brief !== null && !nonEmpty(it.brief)) problems.push(`${label} has a brief that is not a path`)
    if (it.deferred !== undefined && !nonEmpty(it.deferred)) problems.push(`${label} has a deferral that is not a reason`)
    if (it.issue !== undefined && it.issue !== null && !nonEmpty(it.issue)) problems.push(`${label} has an issue that is not a path`)
  }
  for (const [name, count] of seen) if (count > 1) problems.push(`${name} is listed more than once`)

  const valid = plan.items.filter(it => isObject(it) && isItemName(it.change))
  const names = [...new Set(valid.map(it => it.change))]
  const inPlan = new Set(names)

  if (view.active === null) problems.push('the changes under openspec/changes could not be listed')
  const active = view.active || new Set()
  const exists = name => active.has(name) || view.isArchived(name)

  // The three "already exists" problems: a name taken by an active change, an
  // archived change, or a findings file. Dropped under `--resume` and for the
  // readers, whose items are expected to exist. `--resume` names what it took
  // instead, so a plan no batch wrote does not pass in silence (D31).
  const existing = []
  if (opts.resume && !opts.reader) {
    for (const name of names) {
      if (active.has(name)) existing.push(`${name} (a change)`)
      else if (view.isArchived(name)) existing.push(`${name} (archived)`)
      else if (view.findings(name).file) existing.push(`${name} (a findings file)`)
    }
  }
  if (!opts.resume && !opts.reader) {
    if (view.archiveError) problems.push(`${ARCHIVE} could not be listed (${view.archiveError}), so no name was checked against the archived changes`)
    let metricsReported = false
    for (const name of names) {
      if (active.has(name)) problems.push(`${name} is already a change`)
      else if (view.isArchived(name)) problems.push(`${name} is already an archived change`)
      else {
        const f = view.findings(name)
        if (f.error && !metricsReported) {
          metricsReported = true
          problems.push(`.claude/metrics could not be listed (${f.error}), so no name's findings history was read`)
        } else if (f.file) problems.push(`${name} already has an artifact-gate findings file`)
      }
    }
  }

  // The issues, on the check alone. Unwritten is what `--resume` would not take
  // as the plan's own, so a run cut short is asked again (D21).
  const isWritten = name => active.has(name) || view.isArchived(name) || Boolean(view.findings(name).file)
  const issues = opts.reader ? { problems: [], lines: [] } : checkIssues(valid, view, isWritten)
  problems.push(...issues.problems)

  // Edges.
  const basesInPlan = new Map()
  for (const [i, it] of plan.items.entries()) {
    if (!isObject(it) || !Array.isArray(it.after)) continue
    const label = labelOf(it, i)
    const bases = []
    for (const [j, base] of it.after.entries()) {
      if (base === it.change && isChangeName(base)) {
        problems.push(`${label} is after itself`)
        continue
      }
      if (isChangeName(base) && !inPlan.has(base) && !active.has(base) && view.archiveError) {
        problems.push(`${label}: after entry ${j + 1} could not be looked up: ${ARCHIVE} could not be listed (${view.archiveError})`)
        continue
      }
      if (!isChangeName(base) || (!inPlan.has(base) && !exists(base))) {
        problems.push(`${label}: after entry ${j + 1} names neither an item of the plan nor an existing change`)
        continue
      }
      if (inPlan.has(base)) bases.push(base)
    }
    if (isItemName(it.change)) basesInPlan.set(it.change, [...(basesInPlan.get(it.change) || []), ...bases])
  }

  const basesOf = name => basesInPlan.get(name) || []
  const cycle = findCycle(names, basesOf)
  if (cycle) problems.push(`cycle: ${cycle.join(' → ')}`)

  if (problems.length) return fail()
  // `landingOrder` answers null on a cycle. `findCycle` found none, so a null
  // here is the two disagreeing: a problem, never an empty plan that holds.
  const order = landingOrder(names, basesOf, names)
  if (!order) {
    problems.push('the landing order could not be worked out')
    return fail()
  }
  return { problems, names, items: valid, order, over: order.slice(cap), existing, issueLines: issues.lines }
}

/** The check's text lines: the order, the over-cap line and the issues, or the problems. */
function checkLinesOf({ problems, order, over, cap, existing = [], issueLines = [] }, planPath, reader) {
  if (problems.length) {
    const lines = problems.map(p => `problem: ${p}`)
    if (reader) lines.push(`the plan fails its check: run ${resumeCheck(planPath)} and fix what it names`)
    return lines
  }
  const lines = [`batch plan: ${order.length} item(s), landing order ${order.join(' → ')}`]
  if (over.length) {
    lines.push(
      `BATCH OVER CAP: ${over.length} item(s) past the cap of ${cap} — ${over.join(', ')} — deferred; put them in a new plan`
    )
  }
  if (existing.length) {
    lines.push(
      `BATCH RESUMED: ${existing.length} item(s) taken as this plan's own — ${existing.join(', ')}. A plan no batch wrote is checked without --resume first`
    )
  }
  lines.push(...issueLines)
  return lines
}

/**
 * The check a reader names when it refuses a plan. With `--resume`, because
 * status and note read a plan whose items may exist: the bare check would add
 * "already a change" for each of them (PR #50 review, M2).
 */
const resumeCheck = planPath => `interlock batch check ${shellWord(planPath)} --resume`

// ---------------------------------------------------------------------------
// The state table (design sections 5-7)
// ---------------------------------------------------------------------------

/** Why a base that did not hold defers what builds on it, or null when it held. */
function baseDefers(base, state, gate) {
  if (state === 'wide') return `${base} is wide`
  if (state === 'unread') return `${base} is unread`
  if (state === 'deferred') return `${base} is deferred`
  if (state === 'blocked') {
    const own = `openspec/changes/${base}/tasks.md`
    const files = (gate && Array.isArray(gate.blockerFiles) ? gate.blockerFiles : []).map(f => canonicalizePath(f))
    if (files.length === 0 || files.some(f => f !== own)) return `${base}'s gate blocked outside its task list`
  }
  return null
}

/** A base blocked in its task list alone: it does not defer, and the row says so. */
const blockedInTaskList = (state, reason) => state === 'blocked' && reason === null

/** The fixed reason a gate reading makes an item unread, or null. */
function gateUnreadReason(gate) {
  if (!gate) return null
  if (gate.reading === 'not read') {
    return gate.file ? 'the findings file could not be read' : `.claude/metrics could not be listed (${planText(gate.reason || 'an error')})`
  }
  if (gate.reading === 'no findings list') return 'the findings file carries no findings list'
  return null
}

/**
 * Derive every item's state from facts passed in. Pure.
 *
 * @param {{items: Array<{change: string, after?: string[], deferred?: string}>,
 *   order: string[], cap: number,
 *   facts: Record<string, {archived: boolean, exists: boolean, ready: boolean,
 *     wide: boolean, unreadReason: string|null, gate: object|null, journeyProblems?: number}>}} input
 *   `gate` is a `readArtifactGate` result. `journeyProblems` counts the
 *   `journey cite` problems of a change that has every artifact and is not ready.
 * @returns {{states: Record<string, {state: string, reason: string|null, note: string|null,
 *   cause: 'cap'|'noted'|'base'|null, bases: string[], taskListBases: string[]}>,
 *   next: string|null, gates: {ran: number, clean: number, blocked: number}, allClean: boolean}}
 */
export function deriveStates({ items, order, facts, cap }) {
  const byName = new Map(items.map(it => [it.change, it]))
  const states = {}
  const set = (name, state, extra = {}) => {
    states[name] = { state, reason: null, note: null, cause: null, bases: [], taskListBases: [], ...extra }
  }

  for (const [idx, name] of order.entries()) {
    const it = byName.get(name) || { change: name, after: [] }
    const f = facts[name] || {}
    const gate = f.gate || null
    const hasFindings = Boolean(f.ready && gate && gate.file)

    if (f.archived && !f.exists) {
      set(name, 'landed')
      continue
    }
    if (idx >= cap) {
      set(name, 'deferred', { reason: OVER_CAP, cause: 'cap' })
      continue
    }
    if (nonEmpty(it.deferred) && !hasFindings) {
      set(name, 'deferred', { reason: it.deferred, cause: 'noted' })
      continue
    }
    if (nonEmpty(f.unreadReason)) {
      set(name, 'unread', { reason: f.unreadReason })
      continue
    }
    if (!f.exists) {
      const blocking = []
      const why = []
      const taskListBases = []
      for (const base of Array.isArray(it.after) ? it.after : []) {
        const b = states[base]
        if (base === name || !byName.has(base) || !b) continue
        const reason = baseDefers(base, b.state, facts[base] && facts[base].gate)
        if (reason) {
          blocking.push(base)
          why.push(reason)
        } else if (blockedInTaskList(b.state, reason)) taskListBases.push(base)
      }
      const note = taskListBases.length ? taskListBases.map(b => `${b}'s ${TASK_LIST_NOTE}`).join('; ') : null
      if (blocking.length) set(name, 'deferred', { reason: why.join('; '), cause: 'base', bases: blocking, note, taskListBases })
      else set(name, 'planned', { note, taskListBases })
      continue
    }
    if (!f.ready) {
      // Every artifact is there and journey cites alone keep the change from
      // ready: the row says so, so `writing` never reads as a missing artifact
      // (PR #52 review, F-71b0e587). `reason` stays a deferred or unread field.
      const n = Number.isInteger(f.journeyProblems) ? f.journeyProblems : 0
      set(name, 'writing', n > 0 ? { note: `${n} journey cite problem${n === 1 ? '' : 's'}; interlock validate names ${n === 1 ? 'it' : 'them'}` } : {})
      continue
    }
    const unread = gateUnreadReason(gate)
    if (unread) {
      set(name, 'unread', { reason: unread })
      continue
    }
    if (f.wide) set(name, 'wide')
    else if (gate && gate.reading === 'passed') set(name, 'clean')
    else if (gate && gate.reading === 'blocked') set(name, 'blocked')
    else set(name, 'written')
  }

  const next = order.find(name => OPEN_STATES.has(states[name].state)) ?? null
  const clean = order.filter(name => states[name].state === 'clean').length
  const blocked = order.filter(name => states[name].state === 'blocked').length
  const within = order.slice(0, cap)
  const allClean = within.length > 0 && within.every(name => states[name].state === 'clean')
  return { states, next, gates: { ran: clean + blocked, clean, blocked }, allClean }
}

// ---------------------------------------------------------------------------
// Reading the repository
// ---------------------------------------------------------------------------

/** The repo-relative path an fs error names, when it is inside the root; else `fallback`. */
function inputOf(root, err, fallback) {
  const path = err && typeof err.path === 'string' ? err.path : null
  if (!path) return fallback
  const rel = relative(resolve(root), resolve(path))
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel.split(sep).join('/') : fallback
}

/**
 * What one item's change looks like on disk. Never throws. Each input is read
 * on its own, so one that fails blanks its own field and no other: the reason
 * names the path and the error's code, and the gate is read whenever the change
 * has a directory (PR #50 review, M18).
 */
function readFacts(root, name, view) {
  const exists = view.active ? view.active.has(name) : false
  const fact = {
    archived: !exists && view.isArchived(name),
    exists,
    ready: false,
    journeyProblems: 0,
    wide: false,
    unreadReason: null,
    gate: null,
    width: null,
    needsHuman: null,
    ledgerNote: null,
    ledgerInvalid: 0
  }
  if (!exists) {
    // With an archive that cannot be listed, "no directory" says neither planned
    // nor landed: writing a landed change again is the case D19 exists for.
    if (view.archiveError) fact.unreadReason = `${ARCHIVE} could not be listed (${view.archiveError})`
    return fact
  }

  const rel = `openspec/changes/${name}`
  const unread = new Set()
  const failed = (err, fallback) => unread.add(`${inputOf(root, err, fallback)} could not be read (${codeOf(err)})`)

  let listed = true
  try {
    readdirSync(join(root, rel))
  } catch (err) {
    listed = false
    failed(err, rel)
  }

  if (listed) {
    try {
      const inspected = inspectChange(root, name)
      fact.ready = inspected.ready === true
      // Counted only when nothing else stops it, so the note never hides a
      // missing artifact behind a journey cite.
      if (!fact.ready && inspected.missing.length === 0 && inspected.tasks.total > 0) {
        fact.journeyProblems = inspected.problems.filter(p => p.startsWith('journey cite ')).length
      }
      fact.wide = Boolean(inspected.width && inspected.width.wide)
      fact.width = {
        capabilities: inspected.width ? inspected.width.capabilities : 0,
        tasks: inspected.width ? inspected.width.tasks : 0,
        wide: fact.wide
      }
    } catch (err) {
      failed(err, rel)
    }
    try {
      const ledger = readLedger(root, name)
      if (!ledger.exists) fact.needsHuman = 'missing'
      else if (ledger.parseable === false) {
        fact.needsHuman = 'not read'
        fact.ledgerNote = 'ledger unparseable'
      } else {
        // The audit's own roll-up: an invalid row blocks exactly like a
        // `needs_human` one, so it is counted beside them, never dropped.
        const audit = summarize(ledger)
        fact.needsHuman = audit.needsHuman
        fact.ledgerInvalid = audit.invalidCount
      }
    } catch (err) {
      failed(err, `${rel}/decisions.md`)
      fact.needsHuman = 'not read'
      fact.ledgerNote = 'ledger not read'
    }
  } else {
    fact.needsHuman = 'not read'
    fact.ledgerNote = 'ledger not read'
  }

  fact.gate = readArtifactGate(root, name)
  if (unread.size) fact.unreadReason = [...unread].join('; ')
  return fact
}

/**
 * An item's recorded brief, looked at again on every read: the path when it is
 * still a file inside the repository, else null with why (PR #50 review, M12).
 * @returns {{brief: string|null, briefNote: string|null}}
 */
function briefOf(root, it) {
  if (!nonEmpty(it.brief)) return { brief: null, briefNote: null }
  const at = locateRepoFile(root, it.brief)
  if (at.ok) {
    try {
      if (statSync(at.real).isFile()) return { brief: it.brief, briefNote: null }
    } catch {
      // Falls through: a brief that cannot be looked at is not one to read.
    }
    return { brief: null, briefNote: 'brief not found' }
  }
  if (at.absent) return { brief: null, briefNote: 'brief not found' }
  return { brief: null, briefNote: /outside the repository root$/.test(at.reason) ? 'brief outside the repository' : 'brief not read' }
}

/**
 * An item's issue file, looked at again on every read, as `briefOf` looks at
 * the brief: what the card shows of it, or null with why.
 * @returns {{issue: {path: string, ref: string, url: string, author: string|null,
 *   confidential: boolean|null, readAt: string}|null, issueNote: string|null}}
 */
function issueOf(root, it) {
  if (!nonEmpty(it.issue)) return { issue: null, issueNote: null }
  const got = readIssue(root, it.issue)
  if (got.ok) {
    const { ref, url, author, confidential, readAt } = got.issue
    return {
      issue: {
        path: it.issue,
        ref: planText(ref),
        url: oneLine(url),
        author: author === null ? null : planText(author),
        confidential,
        readAt: planText(readAt)
      },
      issueNote: null
    }
  }
  if (got.absent) return { issue: null, issueNote: 'issue file not found' }
  const outside = /outside the repository root$/.test(got.reason)
  return { issue: null, issueNote: outside ? 'issue file outside the repository' : 'not an issue file' }
}

/** The `gate` field of an item entry: the counts, `not read`, or null. */
function gateField(gate) {
  if (!gate || gate.reading === 'none') return null
  if (gate.reading === 'passed' || gate.reading === 'blocked') return { ...gate.counts, malformed: gate.malformed }
  return 'not read'
}

/**
 * Read the plan and the repository. Writes nothing.
 *
 * @param {string} root
 * @param {string} planPath as given; a relative path is read under `root`
 * @param {{resume?: boolean, reader?: boolean, shallow?: boolean}} [opts] `resume`
 *   is the check's `--resume`; `reader` is how status and note read (no "already
 *   exists" problem, and a failing plan names `interlock batch check --resume`);
 *   `shallow` stops after the check, for a caller that prints no item
 * @returns {{ok: boolean, problems: string[], order: string[], over: string[], cap: number, lines: string[],
 *   plan?: string, title?: string, items?: object[], next?: string|null,
 *   gates?: {ran: number, clean: number, blocked: number}, allClean?: boolean, credited?: boolean}}
 */
export function assessBatch(root, planPath, opts = {}) {
  try {
    return assess(root, planPath, opts)
  } catch (err) {
    // What nothing above foresaw (a plan deep enough to exhaust the stack, a
    // file that changed under the read). One problem and exit 1, never a throw.
    const cap = LIMITS.maxBatchChanges
    const why = codeOf(err) === 'an error' ? (err && err.name) || 'an error' : codeOf(err)
    const r = { ok: false, problems: [`the batch could not be assessed (${why})`], order: [], over: [], cap }
    return { ...r, lines: checkLinesOf(r, planPath, opts.reader === true) }
  }
}

function assess(root, planPath, opts) {
  const cap = LIMITS.maxBatchChanges
  const reader = opts.reader === true
  const failed = problems => {
    const r = { ok: false, problems, order: [], over: [], cap }
    return { ...r, lines: checkLinesOf(r, planPath, reader) }
  }

  const read = readPlan(root, planPath)
  if (!read.ok) return failed([read.problem])

  const view = repositoryView(root)
  const checked = checkPlan(read.plan, { resume: opts.resume === true, reader, cap }, view)
  if (checked.problems.length) return failed(checked.problems)

  const { order, over } = checked
  const head = { ok: true, problems: [], order, over, cap }
  const lines = checkLinesOf({ ...head, existing: checked.existing, issueLines: checked.issueLines }, planPath, reader)
  const top = { ...head, lines, plan: planPath, title: read.plan.title, credited: read.plan.credited === true }
  if (opts.shallow === true) return top

  const facts = {}
  for (const name of order) facts[name] = readFacts(root, name, view)
  const derived = deriveStates({ items: checked.items, order, facts, cap })

  const byName = new Map(checked.items.map(it => [it.change, it]))
  const items = order.map(name => {
    const it = byName.get(name)
    const f = facts[name]
    const s = derived.states[name]
    // The gate is null only for a change with no directory: an input that
    // failed elsewhere does not blank a gate that was read.
    const gate = f.gate
    return {
      change: name,
      state: s.state,
      reason: s.state === 'deferred' || s.state === 'unread' ? s.reason : null,
      cause: s.cause,
      note: s.note,
      intent: it.intent,
      kind: it.kind,
      after: [...it.after],
      ...briefOf(root, it),
      ...issueOf(root, it),
      exists: f.exists,
      findings: gate ? gate.file : null,
      gate: gateField(gate),
      needsHuman: f.needsHuman,
      ledgerNote: f.ledgerNote,
      ledgerInvalid: f.ledgerInvalid,
      width: f.width,
      bases: s.bases,
      taskListBases: s.taskListBases
    }
  })

  return { ...top, items, next: derived.next, gates: derived.gates, allClean: derived.allClean }
}

// ---------------------------------------------------------------------------
// The card (design section 9)
// ---------------------------------------------------------------------------

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

function stateText(entry) {
  // A wide item shows its gate too: one gated with a blocker that then grew past
  // the width cap still has that blocker (PR #50 review, M19).
  if (entry.state === 'clean' || entry.state === 'blocked' || entry.state === 'wide') {
    const g = isObject(entry.gate) ? entry.gate : {}
    const parts = ['blocker', 'warning', 'suggestion', 'malformed'].filter(k => g[k] > 0).map(k => `${k} ${g[k]}`)
    return parts.length ? `${entry.state} (${parts.join(' · ')})` : entry.state
  }
  if (entry.state === 'deferred' || entry.state === 'unread') return `${entry.state}: ${planText(entry.reason)}`
  if (entry.state === 'writing' && nonEmpty(entry.note)) return `writing (${planText(entry.note)})`
  return entry.state
}

// The reasons `skills/spec/batch.md` notes when a bug's evidence was missing.
const EVIDENCE_MISSING = /^no (?:log|reproduction)\b/

/** What clears a deferred row, in plain text. */
function clearText(entry, planPath) {
  if (entry.cause === 'cap') return 'put it in a new plan'
  if (entry.cause === 'noted') {
    // The next sitting reads the issue again, so what it lacked belongs there.
    const first = (entry.issue || entry.issueNote) && EVIDENCE_MISSING.test(entry.reason) ? 'add it to the issue, then ' : ''
    return `${first}clear with: interlock batch note ${shellWord(planPath)} ${entry.change} --clear`
  }
  const bases = entry.bases.length ? entry.bases.join(' and ') : 'its base'
  return `settle ${bases}, then run the batch again with this plan`
}

/** What a row says of its item's issue, or null for an item that names none. */
function issueText({ issue, issueNote }) {
  if (!issue) return issueNote || null
  const text = `issue: ${issue.ref} by ${authorText(issue.author)}, read ${issue.readAt.slice(0, 10)}`
  return issue.confidential === true ? `${text} (confidential)` : text
}

function rowOf(entry, i, planPath) {
  const parts = [`${i + 1}. ${entry.change} — ${stateText(entry)}`]
  if (entry.needsHuman !== null && entry.needsHuman !== undefined) {
    if (typeof entry.needsHuman === 'number') {
      parts.push(`needs you: ${entry.needsHuman}`)
      if (entry.ledgerInvalid > 0) parts.push(`ledger invalid ${entry.ledgerInvalid}`)
    } else if (entry.needsHuman === 'missing') parts.push('ledger missing')
    else parts.push(entry.ledgerNote || 'ledger not read')
  }
  if (entry.width) parts.push(`${plural(entry.width.capabilities, 'capability', 'capabilities')}, ${plural(entry.width.tasks, 'task', 'tasks')}`)
  const taskList = new Set(entry.taskListBases || [])
  const bases = entry.after.map(b => (taskList.has(b) ? `${b} (${TASK_LIST_NOTE})` : b))
  parts.push(`builds on: ${bases.length ? bases.join(', ') : 'nothing'}`)
  if (entry.state !== 'landed' && !entry.brief) parts.push(entry.briefNote || 'no brief')
  const issue = issueText(entry)
  if (issue) parts.push(issue)
  const row = parts.join(' · ')
  return entry.state === 'deferred' ? `${row} — ${clearText(entry, planPath)}` : row
}

/**
 * The batch card: the text form of `interlock batch status`. Its only code spans
 * are the `interlock checkpoint` lines and `interlock depends order`; text from
 * the plan is one line with no backtick.
 * @param {ReturnType<typeof assessBatch>} assessment a reader's assessment that is ok
 * @returns {string[]}
 */
export function cardLines(assessment) {
  const a = assessment
  if (!a || !a.ok || !Array.isArray(a.items)) return [...((a && a.lines) || [])]
  const lines = [`BATCH: ${planText(a.title)} — ${oneLine(a.plan)}`]
  a.items.forEach((entry, i) => lines.push(rowOf(entry, i, a.plan)))
  lines.push(`next: ${a.next ?? 'none'}`)
  for (const entry of a.items) if (entry.exists) lines.push(`\`interlock checkpoint ${entry.change}\``)
  lines.push('`interlock depends order`')
  return lines
}

// ---------------------------------------------------------------------------
// The one writer (design section 7)
// ---------------------------------------------------------------------------

const NOTE_FLAGS = Object.freeze(['brief', 'defer', 'clear', 'credit'])

/**
 * Record one fact on the plan: `{brief: path}`, `{defer: reason}`,
 * `{clear: true}` or, with `change` null, `{credit: true}`. Writes the plan
 * through a temporary file beside it and a rename; on any refusal the plan is
 * byte-identical and the temporary file is removed.
 * @returns {{ok: true} | {ok: false, problem: string}}
 */
export function noteItem(root, planPath, change, fact = {}) {
  const given = NOTE_FLAGS.filter(k => fact && fact[k] !== undefined && fact[k] !== false && fact[k] !== null)
  if (given.length !== 1) return { ok: false, problem: `give exactly one of --${NOTE_FLAGS.join(', --')}` }
  const [flag] = given

  // Only the credit reads the items' states: the other three need the check alone.
  const status = assessBatch(root, planPath, { reader: true, shallow: flag !== 'credit' })
  if (!status.ok) {
    return { ok: false, problem: `${status.problems.join('; ')} — run ${resumeCheck(planPath)} and fix what it names` }
  }
  const read = readPlan(root, planPath)
  if (!read.ok) return { ok: false, problem: read.problem }
  const plan = read.plan

  if (flag === 'credit') {
    if (change !== null && change !== undefined) return { ok: false, problem: '--credit takes no change: it records the credit of the whole batch' }
    if (plan.credited === true) return { ok: false, problem: 'the batch is already credited' }
    if (!status.allClean) return { ok: false, problem: 'not every item is clean, so the batch is not credited' }
    plan.credited = true
    return writePlan(root, read.abs, plan)
  }

  if (!isChangeName(change)) return { ok: false, problem: 'the change named is not one directory name' }
  const it = plan.items.find(i => isObject(i) && i.change === change)
  if (!it) return { ok: false, problem: `${change} is not an item of this plan; its items are ${status.order.join(', ')}` }

  if (flag === 'brief') {
    if (!nonEmpty(fact.brief)) return { ok: false, problem: 'the brief is not a path' }
    // Confined like the plan itself: a path or a link that leaves the root is
    // refused, never recorded and read later (PR #50 round 0, F-60a6d253).
    const at = locateRepoFile(root, fact.brief)
    if (!at.ok && !at.absent) return { ok: false, problem: `the brief is not a file inside the repository (${at.reason})` }
    let isFile = false
    try {
      isFile = at.ok && statSync(at.real).isFile()
    } catch {
      isFile = false
    }
    if (!isFile) return { ok: false, problem: 'the brief does not exist as a file' }
    // One brief per item: briefs of one exploration share a stamp, so a slug
    // that is not the item's name gives two items one path (PR #50 review, M11).
    const holder = plan.items.find(other => {
      if (!isObject(other) || other === it || !nonEmpty(other.brief)) return false
      const there = locateRepoFile(root, other.brief)
      return there.ok && there.real === at.real
    })
    if (holder) return { ok: false, problem: `that brief is already recorded for ${holder.change}: each item takes a brief of its own` }
    it.brief = fact.brief
  } else if (flag === 'defer') {
    // Stored as one printable line of bounded length, so no reader of the plan
    // or of `status --json` meets a control character (PR #50 review, M16).
    const reason = typeof fact.defer === 'string' ? planText(fact.defer) : ''
    if (!reason) return { ok: false, problem: 'the reason for the deferral is empty' }
    it.deferred = reason
  } else {
    if (it.deferred === undefined) return { ok: false, problem: `no deferral is recorded for ${change}` }
    delete it.deferred
  }
  return writePlan(root, read.abs, plan)
}

/** Write the plan to a temporary file beside it, then rename that over the plan. */
function writePlan(root, abs, plan) {
  const tmp = join(dirname(abs), `.${basename(abs)}.${process.pid}.${Date.now()}.tmp`)
  const dropTmp = () => {
    try {
      unlinkSync(tmp)
    } catch {
      // The temporary file was never made, or is already gone.
    }
  }
  const written = writeRepoFile(root, tmp, JSON.stringify(plan, null, 2) + '\n')
  if (!written.ok) {
    // A write that failed after its open leaves the file behind (PR #50 round 0, F-385827fa).
    if (locateRepoFile(root, tmp).ok) dropTmp()
    return { ok: false, problem: `the plan was not written: ${written.reason}` }
  }
  try {
    renameSync(tmp, abs)
  } catch (err) {
    dropTmp()
    return { ok: false, problem: `the plan was not written (${codeOf(err)})` }
  }
  return { ok: true }
}
