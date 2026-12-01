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
// No reason quotes text from the plan: an item is named by its `change` when that
// is one directory name, and by its position in `items` otherwise (D29). Every
// name is checked with `isChangeName` before it is joined to a path. Nothing here
// throws once the plan has passed its shape check: an input that cannot be read
// makes its item `unread`, never clean (D20).

import { existsSync, readdirSync, readFileSync, renameSync, statSync, unlinkSync } from 'node:fs'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

import { inspectChange, listChanges, resolveChange } from './artifacts.mjs'
import { findCycle, landingOrder } from './depends.mjs'
import { findNewestFindingsFile, readArtifactGate } from './gate-reading.mjs'
import { NEEDS_HUMAN, readLedger } from './ledger.mjs'
import { LIMITS } from './limits.mjs'
import { writeRepoFile } from './repo-file.mjs'
import { canonicalizePath } from './risk.mjs'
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

/** Text taken from the plan, as one printable line: no control character, no backtick. */
export function planText(value) {
  return String(value ?? '')
    .replace(/[\u0000-\u001f\u007f-\u009f`]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const nonEmpty = v => typeof v === 'string' && v.trim() !== ''

// ---------------------------------------------------------------------------
// The plan file
// ---------------------------------------------------------------------------

/** The plan's absolute path: as given when absolute, else under the root. */
function planLocation(root, planPath) {
  return isAbsolute(planPath) ? planPath : resolve(root, planPath)
}

/**
 * Read and parse the plan. Every failure is one fixed reason that quotes
 * nothing from the file.
 * @returns {{ok: true, plan: any, abs: string} | {ok: false, problem: string}}
 */
function readPlan(root, planPath) {
  if (typeof planPath !== 'string' || !planPath.trim()) return { ok: false, problem: 'the plan could not be read' }
  const abs = planLocation(root, planPath)
  let text
  try {
    text = readFileSync(abs, 'utf8')
  } catch {
    return { ok: false, problem: 'the plan could not be read' }
  }
  try {
    return { ok: true, plan: JSON.parse(text), abs }
  } catch {
    return { ok: false, problem: 'the plan is not JSON' }
  }
}

// ---------------------------------------------------------------------------
// The check (design sections 2-4)
// ---------------------------------------------------------------------------

/**
 * What the repository already holds, for the "already exists" problems and the
 * edges to changes outside the plan.
 * @returns {{active: Set<string>|null, isArchived: (name: string) => boolean, findings: (name: string) => {file: string|null, error: string|null}}}
 */
function repositoryView(root) {
  let active = null
  try {
    active = new Set(listChanges(root))
  } catch {
    active = null
  }
  const isArchived = name => {
    try {
      return resolveChange(root, name, { archived: true }).archived === true
    } catch {
      return false
    }
  }
  return { active, isArchived, findings: name => findNewestFindingsFile(root, name) }
}

/**
 * Check a parsed plan's shape, names, edges and cycles. Pure but for `view`,
 * which answers what already exists.
 *
 * @param {*} plan the parsed plan
 * @param {{resume?: boolean, reader?: boolean, cap?: number}} opts `resume` and
 *   `reader` drop the three "already exists" problems
 * @param {ReturnType<typeof repositoryView>} view
 * @returns {{problems: string[], names: string[], items: object[], order: string[], over: string[]}}
 */
export function checkPlan(plan, opts, view) {
  const problems = []
  const cap = opts.cap ?? LIMITS.maxBatchChanges
  const fail = () => ({ problems, names: [], items: [], order: [], over: [] })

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

  const labelOf = (it, i) => (isObject(it) && isChangeName(it.change) ? it.change : `item ${i + 1}`)
  const seen = new Map()
  for (const [i, it] of plan.items.entries()) {
    const label = labelOf(it, i)
    if (!isObject(it)) {
      problems.push(`${label} is not an object`)
      continue
    }
    if (it.change === undefined) problems.push(`${label} has no change name`)
    else if (!isChangeName(it.change)) problems.push(`${label} has a change name that is not one directory name`)
    else seen.set(it.change, (seen.get(it.change) || 0) + 1)
    if (!nonEmpty(it.intent)) problems.push(`${label} has no intent`)
    if (!BATCH_KINDS.includes(it.kind)) problems.push(`${label} has no kind of ${BATCH_KINDS.join(' or ')}`)
    if (!Array.isArray(it.after)) problems.push(`${label} has no after list`)
    if (it.brief !== undefined && it.brief !== null && !nonEmpty(it.brief)) problems.push(`${label} has a brief that is not a path`)
    if (it.deferred !== undefined && !nonEmpty(it.deferred)) problems.push(`${label} has a deferral that is not a reason`)
  }
  for (const [name, count] of seen) if (count > 1) problems.push(`${name} is listed more than once`)

  const valid = plan.items.filter(it => isObject(it) && isChangeName(it.change))
  const names = [...new Set(valid.map(it => it.change))]
  const inPlan = new Set(names)

  if (view.active === null) problems.push('the changes under openspec/changes could not be listed')
  const active = view.active || new Set()
  const exists = name => active.has(name) || view.isArchived(name)

  // The three "already exists" problems: a name taken by an active change, an
  // archived change, or a findings file. Dropped under `--resume` and for the
  // readers, whose items are expected to exist.
  if (!opts.resume && !opts.reader) {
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

  // Edges.
  const basesInPlan = new Map()
  for (const [i, it] of plan.items.entries()) {
    if (!isObject(it) || !Array.isArray(it.after)) continue
    const label = labelOf(it, i)
    const bases = []
    for (const [j, base] of it.after.entries()) {
      if (isObject(it) && base === it.change && isChangeName(base)) {
        problems.push(`${label} is after itself`)
        continue
      }
      if (!isChangeName(base) || (!inPlan.has(base) && !exists(base))) {
        problems.push(`${label}: after entry ${j + 1} names neither an item of the plan nor an existing change`)
        continue
      }
      if (inPlan.has(base)) bases.push(base)
    }
    if (isChangeName(it.change)) basesInPlan.set(it.change, [...(basesInPlan.get(it.change) || []), ...bases])
  }

  const basesOf = name => basesInPlan.get(name) || []
  const cycle = findCycle(names, basesOf)
  if (cycle) problems.push(`cycle: ${cycle.join(' → ')}`)

  if (problems.length) return fail()
  const order = landingOrder(names, basesOf, names) || []
  return { problems, names, items: valid, order, over: order.slice(cap) }
}

/** The check's text lines: the order and the over-cap line, or the problems. */
function checkLinesOf({ problems, order, over, cap }, planPath, reader) {
  if (problems.length) {
    const lines = problems.map(p => `problem: ${p}`)
    if (reader) lines.push(`the plan fails its check: run interlock batch check ${planText(planPath)} and fix what it names`)
    return lines
  }
  const lines = [`batch plan: ${order.length} item(s), landing order ${order.join(' → ')}`]
  if (over.length) {
    lines.push(
      `BATCH OVER CAP: ${over.length} item(s) past the cap of ${cap} — ${over.join(', ')} — deferred; put them in a new plan`
    )
  }
  return lines
}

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
 *     wide: boolean, unreadReason: string|null, gate: object|null}>}} input
 *   `gate` is a `readArtifactGate` result.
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
      set(name, 'writing')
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

/** What one item's change looks like on disk. Never throws. */
function readFacts(root, name, view) {
  const exists = view.active ? view.active.has(name) : false
  const fact = {
    archived: !exists && view.isArchived(name),
    exists,
    ready: false,
    wide: false,
    unreadReason: null,
    gate: null,
    width: null,
    needsHuman: null,
    ledgerNote: null
  }
  if (!exists) return fact

  const dir = join(root, 'openspec', 'changes', name)
  let inspected = null
  try {
    readdirSync(dir)
    inspected = inspectChange(root, name)
  } catch {
    fact.unreadReason = 'the change directory could not be read'
    fact.needsHuman = 'not read'
    return fact
  }
  fact.ready = inspected.ready === true
  fact.wide = Boolean(inspected.width && inspected.width.wide)
  fact.width = {
    capabilities: inspected.width ? inspected.width.capabilities : 0,
    tasks: inspected.width ? inspected.width.tasks : 0,
    wide: fact.wide
  }

  try {
    const ledger = readLedger(root, name)
    if (!ledger.exists) fact.needsHuman = 'missing'
    else if (ledger.parseable === false) {
      fact.needsHuman = 'not read'
      fact.ledgerNote = 'ledger unparseable'
    } else fact.needsHuman = (ledger.rows || []).filter(r => r.valid && r.class === NEEDS_HUMAN).length
  } catch {
    fact.unreadReason = 'the ledger could not be read'
    fact.needsHuman = 'not read'
    fact.ledgerNote = 'ledger not read'
  }

  fact.gate = readArtifactGate(root, name)
  return fact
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
 * @param {{resume?: boolean, reader?: boolean}} [opts] `resume` is the check's
 *   `--resume`; `reader` is how status and note read (no "already exists"
 *   problem, and a failing plan names `interlock batch check`)
 * @returns {{ok: boolean, problems: string[], order: string[], over: string[], cap: number, lines: string[],
 *   plan?: string, title?: string, items?: object[], next?: string|null,
 *   gates?: {ran: number, clean: number, blocked: number}, allClean?: boolean, credited?: boolean}}
 */
export function assessBatch(root, planPath, opts = {}) {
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
  const lines = checkLinesOf(head, planPath, reader)

  const facts = {}
  for (const name of order) facts[name] = readFacts(root, name, view)
  const derived = deriveStates({ items: checked.items, order, facts, cap })

  const byName = new Map(checked.items.map(it => [it.change, it]))
  const items = order.map(name => {
    const it = byName.get(name)
    const f = facts[name]
    const s = derived.states[name]
    const gate = f.exists && !f.unreadReason ? f.gate : null
    return {
      change: name,
      state: s.state,
      reason: s.state === 'deferred' || s.state === 'unread' ? s.reason : null,
      cause: s.cause,
      note: s.note,
      intent: it.intent,
      kind: it.kind,
      after: [...it.after],
      brief: nonEmpty(it.brief) ? it.brief : null,
      exists: f.exists,
      findings: gate ? gate.file : null,
      gate: f.unreadReason && f.exists ? 'not read' : gateField(gate),
      needsHuman: f.needsHuman,
      ledgerNote: f.ledgerNote,
      width: f.width,
      bases: s.bases,
      taskListBases: s.taskListBases
    }
  })

  return {
    ...head,
    lines,
    plan: planPath,
    title: read.plan.title,
    items,
    next: derived.next,
    gates: derived.gates,
    allClean: derived.allClean,
    credited: read.plan.credited === true
  }
}

// ---------------------------------------------------------------------------
// The card (design section 9)
// ---------------------------------------------------------------------------

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`

function stateText(entry) {
  if (entry.state === 'clean' || entry.state === 'blocked') {
    const g = isObject(entry.gate) ? entry.gate : {}
    const parts = ['blocker', 'warning', 'suggestion', 'malformed'].filter(k => g[k] > 0).map(k => `${k} ${g[k]}`)
    return parts.length ? `${entry.state} (${parts.join(' · ')})` : entry.state
  }
  if (entry.state === 'deferred' || entry.state === 'unread') return `${entry.state}: ${planText(entry.reason)}`
  return entry.state
}

/** What clears a deferred row, in plain text. */
function clearText(entry, planPath) {
  if (entry.cause === 'cap') return 'put it in a new plan'
  if (entry.cause === 'noted') return `clear with: interlock batch note ${planText(planPath)} ${entry.change} --clear`
  const bases = entry.bases.length ? entry.bases.join(' and ') : 'its base'
  return `settle ${bases}, then run the batch again with this plan`
}

function rowOf(entry, i, planPath) {
  const parts = [`${i + 1}. ${entry.change} — ${stateText(entry)}`]
  if (entry.needsHuman !== null && entry.needsHuman !== undefined) {
    if (typeof entry.needsHuman === 'number') parts.push(`needs you: ${entry.needsHuman}`)
    else if (entry.needsHuman === 'missing') parts.push('ledger missing')
    else parts.push(entry.ledgerNote || 'ledger not read')
  }
  if (entry.width) parts.push(`${plural(entry.width.capabilities, 'capability', 'capabilities')}, ${plural(entry.width.tasks, 'task', 'tasks')}`)
  const taskList = new Set(entry.taskListBases || [])
  const bases = entry.after.map(b => (taskList.has(b) ? `${b} (${TASK_LIST_NOTE})` : b))
  parts.push(`builds on: ${bases.length ? bases.join(', ') : 'nothing'}`)
  if (entry.state !== 'landed' && !entry.brief) parts.push('no brief')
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
  const lines = [`BATCH: ${planText(a.title)} — ${planText(a.plan)}`]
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
 * through a temporary file beside it and a rename; on any refusal the file is
 * byte-identical.
 * @returns {{ok: true} | {ok: false, problem: string}}
 */
export function noteItem(root, planPath, change, fact = {}) {
  const given = NOTE_FLAGS.filter(k => fact && fact[k] !== undefined && fact[k] !== false && fact[k] !== null)
  if (given.length !== 1) return { ok: false, problem: `give exactly one of --${NOTE_FLAGS.join(', --')}` }
  const [flag] = given

  const status = assessBatch(root, planPath, { reader: true })
  if (!status.ok) {
    return { ok: false, problem: `${status.problems.join('; ')} — run interlock batch check ${planText(planPath)} and fix what it names` }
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
    const abs = isAbsolute(fact.brief) ? fact.brief : resolve(root, fact.brief)
    let isFile = false
    try {
      isFile = existsSync(abs) && statSync(abs).isFile()
    } catch {
      isFile = false
    }
    if (!isFile) return { ok: false, problem: 'the brief does not exist as a file' }
    it.brief = fact.brief
  } else if (flag === 'defer') {
    const reason = typeof fact.defer === 'string' ? fact.defer.replace(/\s+/g, ' ').trim() : ''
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
  const written = writeRepoFile(root, tmp, JSON.stringify(plan, null, 2) + '\n')
  if (!written.ok) return { ok: false, problem: `the plan was not written: ${written.reason}` }
  try {
    renameSync(tmp, abs)
  } catch (err) {
    try {
      unlinkSync(tmp)
    } catch {
      // The temporary file is already gone.
    }
    return { ok: false, problem: `the plan was not written (${(err && err.code) || 'an error'})` }
  }
  return { ok: true }
}
