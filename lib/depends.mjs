// What an active change builds on (change `say-what-a-change-waits-for`, spec
// `change-dependencies`, design §1-§6, §8, §9 and §11).
//
// Pure parts: validate the record, build the entry for a base, say what state a
// base is in and whether it moved, find a cycle, order the changes, find the
// bases a change leans on without declaring them, and one renderer for each
// surface that decides to build the change (`checkLines`, `cardRows`,
// `readinessBlockers`, `shipBanners`, `briefLine`). Every renderer reads one
// result, the one `assessDepends` returns, so one function decides what every
// surface says.
//
// I/O parts: `assessDepends` reads and never throws, `recordBase` and
// `dropBase` write the record through a temporary file beside it and a rename.
//
// Nothing here prints text taken from a file without cleaning it: a reason, a
// requirement title or a name has its control characters and backticks removed
// and is one line (a backtick would make a surface's text a printed command).
// A reason for an unreadable input is a fixed phrase or an fs error code and
// quotes nothing from the file.

import { createHash, randomBytes } from 'node:crypto'
import { existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { inspectChange, listChanges, resolveChange } from './artifacts.mjs'
import { locateRepoFile, readRepoFile, writeRepoFile } from './repo-file.mjs'
import { isChangeName } from './ship-stage.mjs'
import { parseSpec } from './spec-text.mjs'

export const DEPENDS_SCHEMA = 'interlock.depends-on/1'

/** The prefixes a ship banner can start with; `docs/04-when-it-stops.md` has a heading for each. */
export const SHIP_BANNER_PREFIXES = Object.freeze([
  'BASE NOT BUILT:',
  'BASE MISSING:',
  'BASE MOVED:',
  'UNDECLARED BASE:',
  'DEPENDS SELF:',
  'DEPENDS CYCLE:',
  'DEPENDS RECORD UNREADABLE:',
  'DEPENDS INPUT NOT READ:'
])

// A display bound of the text form, as the report's and the merge verdict's are: not a published limit.
const DISPLAY_BOUND = 200
const CHANGES = 'openspec/changes'
const RECORD_FILE = 'depends-on.json'
const TEMP_PREFIX = '.depends-on.json.'
const RECORD_CAP = 1 << 20
const SPEC_CAP = 4 << 20

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0)
const byPath = (a, b) => cmp(a.path, b.path)
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const codeOf = err => (err && typeof err.code === 'string' ? err.code : 'an error')

const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g
/** One line of text with control characters and backticks removed. */
const clean = text => String(text ?? '').replace(CONTROL, ' ').replace(/`/g, '').replace(/\s+/g, ' ').trim()
const cut = text => (text.length > DISPLAY_BOUND ? `${text.slice(0, DISPLAY_BOUND - 1).trimEnd()}…` : text)
const show = text => cut(clean(text))

// ---------------------------------------------------------------------------
// The record
// ---------------------------------------------------------------------------

const SEGMENT = /^[A-Za-z0-9._-]+$/
const SPEC_PATH = /^specs\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.md$/
const RECORDED_AT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?Z$/
const isSpecPath = path => typeof path === 'string' && SPEC_PATH.test(path) && path.split('/').every(s => s !== '.' && s !== '..')
const isPlainObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)

const REASON = Object.freeze({
  json: 'not valid JSON',
  schema: 'not a depends-on/1 record',
  change: 'an entry names a base that is not one directory name',
  why: 'an entry has a reason that is not one line of text',
  at: 'an entry has a recordedAt that is not a UTC time',
  specs: 'an entry has a specs list that is not a list of path and sha256 strings',
  path: 'an entry has a spec path that is not a specs/ path ending in .md',
  twice: 'two entries name one base'
})

/** @returns {{ ok: true, entries: object[] } | { ok: false, reason: string }} */
export function validateRecord(parsed) {
  if (!isPlainObject(parsed) || parsed.schema !== DEPENDS_SCHEMA || !Array.isArray(parsed.dependsOn)) {
    return { ok: false, reason: REASON.schema }
  }
  const entries = []
  const seen = new Set()
  for (const e of parsed.dependsOn) {
    if (!isPlainObject(e)) return { ok: false, reason: REASON.schema }
    if (!isChangeName(e.change)) return { ok: false, reason: REASON.change }
    if (typeof e.why !== 'string' || /[\r\n]/.test(e.why)) return { ok: false, reason: REASON.why }
    if (typeof e.recordedAt !== 'string' || !RECORDED_AT.test(e.recordedAt)) return { ok: false, reason: REASON.at }
    if (!Array.isArray(e.specs) || !e.specs.every(s => isPlainObject(s) && typeof s.path === 'string' && typeof s.sha256 === 'string')) {
      return { ok: false, reason: REASON.specs }
    }
    if (!e.specs.every(s => isSpecPath(s.path))) return { ok: false, reason: REASON.path }
    if (seen.has(e.change)) return { ok: false, reason: REASON.twice }
    seen.add(e.change)
    entries.push({ change: e.change, why: e.why, recordedAt: e.recordedAt, specs: e.specs.map(s => ({ path: s.path, sha256: s.sha256 })) })
  }
  return { ok: true, entries }
}

/** JSON text to `validateRecord`'s answer; text that is not JSON is refused. */
export function parseRecord(text) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return { ok: false, reason: REASON.json }
  }
  return validateRecord(parsed)
}

/**
 * The entry for one base: a sha256 of the raw bytes of each `.md` under
 * `specs/`, sorted by path, and nothing else.
 * @param {{ change: string, why: string, recordedAt: string, files: { path: string, bytes: Buffer|string }[] }} input
 */
export function buildEntry({ change, why, recordedAt, files }) {
  const specs = files
    .filter(f => typeof f.path === 'string' && f.path.startsWith('specs/') && f.path.endsWith('.md'))
    .map(f => ({ path: f.path, sha256: sha256(f.bytes) }))
    .sort(byPath)
  return { change, why, recordedAt, specs }
}

// ---------------------------------------------------------------------------
// State and movement
// ---------------------------------------------------------------------------

/**
 * @param {{ found: 'active' | 'archived' | null, tasks: { total: number, done: number } | null }} input
 */
export function baseState({ found, tasks }) {
  if (found === null || found === undefined) return { state: 'missing', tasks: null }
  const counted = tasks ? { total: tasks.total, done: tasks.done, remaining: Math.max(0, tasks.total - tasks.done) } : null
  if (found === 'archived') return { state: 'landed', tasks: counted }
  const built = counted !== null && counted.total > 0 && counted.remaining === 0
  return { state: built ? 'built' : 'open', tasks: counted }
}

export function compareHashes(recorded, current) {
  const before = new Map(recorded.map(f => [f.path, f.sha256]))
  const now = new Map(current.map(f => [f.path, f.sha256]))
  const changed = []
  const added = []
  const removed = []
  for (const [path, hash] of before) {
    if (!now.has(path)) removed.push(path)
    else if (now.get(path) !== hash) changed.push(path)
  }
  for (const path of now.keys()) if (!before.has(path)) added.push(path)
  return { changed: changed.sort(cmp), added: added.sort(cmp), removed: removed.sort(cmp) }
}

const movedPaths = moved => (moved ? [...moved.changed, ...moved.added, ...moved.removed].sort(cmp) : [])
const isMoved = moved => movedPaths(moved).length > 0

// ---------------------------------------------------------------------------
// The graph
// ---------------------------------------------------------------------------

/**
 * The cycle through the first name of `names` that lies on one, as
 * `[a, b, ..., a]`; null for none. A self edge is not a cycle.
 */
export function findCycle(names, basesOf) {
  for (const start of names) {
    const visited = new Set([start])
    const walk = (node, path) => {
      for (const base of basesOf(node) ?? []) {
        if (base === node) continue
        if (base === start) return [...path, start]
        if (visited.has(base)) continue
        visited.add(base)
        const found = walk(base, [...path, base])
        if (found) return found
      }
      return null
    }
    const found = walk(start, [start])
    if (found) return found
  }
  return null
}

/**
 * `names` with bases first; `tie` orders what is free at once. Null on a cycle.
 * A base outside `names` and a self edge are ignored.
 */
export function landingOrder(names, basesOf, tie = names) {
  const all = [...new Set(names)]
  const inNames = new Set(all)
  const order = [...new Set(tie)].filter(n => inNames.has(n))
  for (const n of all) if (!order.includes(n)) order.push(n)
  const placed = new Set()
  const out = []
  while (out.length < all.length) {
    const next = order.find(n => !placed.has(n) && (basesOf(n) ?? []).every(b => b === n || !inNames.has(b) || placed.has(b)))
    if (next === undefined) return null
    placed.add(next)
    out.push(next)
  }
  return out
}

// ---------------------------------------------------------------------------
// Undeclared bases
// ---------------------------------------------------------------------------

function addsOf(deltas) {
  const adds = new Map()
  const put = (capability, key) => {
    if (!adds.has(capability)) adds.set(capability, new Set())
    adds.get(capability).add(key)
  }
  for (const { capability, spec } of deltas) {
    for (const r of spec.requirements) if (r.section === 'ADDED') put(capability, r.key)
    for (const pair of spec.renamed) put(capability, pair.to)
  }
  return adds
}

/**
 * The other changes whose ADDED (or newly renamed) requirement this change
 * MODIFIES, REMOVES or RENAMES away without the living spec holding it and
 * without a declared base adding it. One entry for each such change.
 */
export function findUndeclared({ deltas, living, declared, others }) {
  const declaredSet = new Set(declared)
  const declaredAdds = addsOf(others.filter(o => declaredSet.has(o.change)).flatMap(o => o.deltas))
  const candidates = others.filter(o => !declaredSet.has(o.change)).map(o => ({ change: o.change, adds: addsOf(o.deltas) }))
  const found = new Map()
  for (const { capability, spec } of deltas) {
    const held = new Set((living?.[capability]?.requirements ?? []).map(r => r.key))
    const targets = [
      ...spec.requirements.filter(r => r.section === 'MODIFIED' || r.section === 'REMOVED').map(r => ({ requirement: r.key, operation: r.section })),
      ...spec.renamed.map(pair => ({ requirement: pair.from, operation: 'RENAMED' }))
    ]
    for (const t of targets) {
      if (held.has(t.requirement)) continue
      if (declaredAdds.get(capability)?.has(t.requirement)) continue
      for (const c of candidates) {
        if (!c.adds.get(capability)?.has(t.requirement)) continue
        if (!found.has(c.change)) found.set(c.change, new Map())
        found.get(c.change).set(`${capability}\u0000${t.requirement}\u0000${t.operation}`, { capability, requirement: t.requirement, operation: t.operation })
      }
    }
  }
  return [...found.entries()]
    .sort((a, b) => cmp(a[0], b[0]))
    .map(([change, targets]) => ({
      change,
      targets: [...targets.values()].sort((a, b) => cmp(a.capability, b.capability) || cmp(a.requirement, b.requirement) || cmp(a.operation, b.operation))
    }))
}

// ---------------------------------------------------------------------------
// Lines: one function for each, used by the check and by every renderer
// ---------------------------------------------------------------------------

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`
const recordRel = change => `${CHANGES}/${change}/${RECORD_FILE}`

export const unreadableLine = (change, reason) =>
  `DEPENDS RECORD UNREADABLE: ${reason} — restore ${recordRel(change)} from git, or delete it and declare each base again`
const missingLine = (change, base) =>
  `BASE MISSING: ${base} is neither an active nor an archived change — restore it, or a person drops the edge: interlock depends drop ${change} --on ${base}`
const movedLine = (change, b) =>
  `BASE MOVED: ${b.change} changed since ${change} recorded it on ${b.recordedAt.slice(0, 10)}: ${movedPaths(b.moved).map(clean).join(', ')} — re-read ${change}, then: interlock depends add ${change} --on ${b.change} --why "<why it still holds>" --again`
const selfLine = change => `DEPENDS SELF: ${change} names itself — remove the entry: interlock depends drop ${change} --on ${change}`
export const cycleLine = path => `DEPENDS CYCLE: ${path.join(' → ')} — a person drops one edge with interlock depends drop`
const targetList = u => cut(u.targets.map(t => `${clean(t.capability)} › ${clean(t.requirement)}`).join('; '))
const undeclaredLine = (change, u) =>
  `UNDECLARED BASE: ${u.change} adds ${u.targets.length} requirement(s) this change targets (${targetList(u)}) — declare it: interlock depends add ${change} --on ${u.change} --why "<one line>", or correct the delta`
export const problemLine = p =>
  `DEPENDS INPUT NOT READ: ${clean(p.input)} (${clean(p.reason)}) — a cycle or an undeclared base through it is not established`
const tasksNote = b => (b.state === 'open' && b.tasks && b.tasks.remaining > 0 ? `, ${plural(b.tasks.remaining, 'task')} remaining` : '')
const buildsOnLine = b => `BUILDS ON: ${b.change} (${b.state}${tasksNote(b)}) — ${show(b.why) || 'no reason recorded'}`
const notBuiltLine = b =>
  `BASE NOT BUILT: ${b.change} is open${b.tasks && b.tasks.remaining > 0 ? ` with ${plural(b.tasks.remaining, 'task')} remaining` : ''} — build it first, or accept that this change is built against code that is not there yet`
const notBuiltMessage = b =>
  `${b.change} is open${b.tasks && b.tasks.remaining > 0 ? ` with ${plural(b.tasks.remaining, 'task')} remaining` : ''} — build it before this change, then run the check again`

// What an error's message carries after its fixed prefix, up to the next ' — '.
const lead = (message, prefix) => String(message).slice(prefix.length).split(' — ')[0]
const errorOf = (r, code) => r.errors.find(e => e.code === code)

/** The check's text lines, in the order of design §5. */
export function checkLines(r) {
  const un = errorOf(r, 'unreadable')
  if (un) return [un.message]
  const self = errorOf(r, 'self')
  const cycle = errorOf(r, 'cycle')
  const lines = []
  if (r.bases.length === 0 && !self) lines.push('BUILDS ON: nothing declared')
  for (const b of r.bases) lines.push(buildsOnLine(b))
  for (const b of r.bases) if (b.state === 'missing') lines.push(missingLine(r.change, b.change))
  for (const b of r.bases) if (isMoved(b.moved)) lines.push(movedLine(r.change, b))
  if (self) lines.push(self.message)
  if (cycle) lines.push(cycle.message)
  for (const u of r.undeclared) lines.push(undeclaredLine(r.change, u))
  for (const p of r.problems) lines.push(problemLine(p))
  return lines
}

/** One row for each finding, for the checkpoint card; none for a change with nothing to say. */
export function cardRows(r) {
  const un = errorOf(r, 'unreadable')
  if (un) return [`builds on: the record could not be read (${lead(un.message, 'DEPENDS RECORD UNREADABLE: ')})`]
  const rows = []
  for (const b of r.bases) {
    const movement = b.moved === null ? 'movement unknown' : isMoved(b.moved) ? `moved (${movedPaths(b.moved).map(clean).join(', ')})` : 'unchanged'
    rows.push(`builds on: ${b.change} · ${b.state} · ${movement} — ${show(b.why) || 'no reason recorded'}`)
  }
  if (errorOf(r, 'self')) rows.push('builds on: the record names this change itself')
  const cycle = errorOf(r, 'cycle')
  if (cycle) rows.push(`cycle: ${lead(cycle.message, 'DEPENDS CYCLE: ')}`)
  for (const u of r.undeclared) rows.push(`undeclared base: ${u.change} (${targetList(u)})`)
  for (const p of r.problems) rows.push(`not read: ${clean(p.input)} (${clean(p.reason)})`)
  return rows
}

/** What the readiness gate holds against the change: `{ code, message }` for each finding. */
export function readinessBlockers(r) {
  const un = errorOf(r, 'unreadable')
  if (un) return [{ code: 'DEPENDS_UNREADABLE', message: un.message }]
  const out = []
  for (const b of r.bases) {
    if (b.state === 'missing') out.push({ code: 'BASE_MISSING', message: missingLine(r.change, b.change) })
    if (b.state === 'open') out.push({ code: 'BASE_OPEN', message: notBuiltMessage(b) })
    if (isMoved(b.moved)) out.push({ code: 'BASE_MOVED', message: movedLine(r.change, b) })
  }
  const self = errorOf(r, 'self')
  if (self) out.push({ code: 'DEPENDS_SELF', message: self.message })
  const cycle = errorOf(r, 'cycle')
  if (cycle) out.push({ code: 'DEPENDS_CYCLE', message: cycle.message })
  for (const u of r.undeclared) out.push({ code: 'BASE_UNDECLARED', message: undeclaredLine(r.change, u) })
  for (const p of r.problems) out.push({ code: 'DEPENDS_INPUT_UNREAD', message: problemLine(p) })
  return out
}

/** The lines a ship start prints; each starts with one of `SHIP_BANNER_PREFIXES`. */
export function shipBanners(r) {
  const un = errorOf(r, 'unreadable')
  if (un) return [un.message]
  const out = []
  for (const b of r.bases) {
    if (b.state === 'missing') out.push(missingLine(r.change, b.change))
    if (b.state === 'open') out.push(notBuiltLine(b))
    if (isMoved(b.moved)) out.push(movedLine(r.change, b))
  }
  const self = errorOf(r, 'self')
  if (self) out.push(self.message)
  const cycle = errorOf(r, 'cycle')
  if (cycle) out.push(cycle.message)
  for (const u of r.undeclared) out.push(undeclaredLine(r.change, u))
  for (const p of r.problems) out.push(problemLine(p))
  return out
}

/** The artifact reviewer's `BASES:` line. */
export function briefLine(r) {
  const un = errorOf(r, 'unreadable')
  if (un) return `BASES: record unreadable (${lead(un.message, 'DEPENDS RECORD UNREADABLE: ')})`
  const parts = r.bases.map(b => `${b.change} (${b.state}${isMoved(b.moved) ? ', moved' : ''})`)
  if (errorOf(r, 'self')) parts.push('self edge')
  const cycle = errorOf(r, 'cycle')
  if (cycle) parts.push(`cycle: ${lead(cycle.message, 'DEPENDS CYCLE: ')}`)
  if (r.undeclared.length) parts.push(`undeclared: ${r.undeclared.map(u => u.change).join(', ')}`)
  if (r.problems.length) parts.push(`inputs not read: ${r.problems.length}`)
  return `BASES: ${parts.length ? parts.join('; ') : 'none declared'}`
}

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

/** The record of one change: `{ kind: 'absent' }`, `{ kind: 'ok', entries }` or `{ kind: 'bad', reason }`. */
export function readRecord(root, change) {
  const read = readRepoFile(root, `${CHANGES}/${change}/${RECORD_FILE}`, { maxBytes: RECORD_CAP })
  if (!read.ok) return read.absent ? { kind: 'absent' } : { kind: 'bad', reason: `could not be read (${read.reason})` }
  const parsed = parseRecord(read.text)
  return parsed.ok ? { kind: 'ok', entries: parsed.entries } : { kind: 'bad', reason: parsed.reason }
}

/**
 * Every `.md` under `<dir>/specs`, as paths relative to `dir`. A name that is
 * not plain, or a link to a directory, is counted in `odd` and left out; a
 * link to a file is listed, and reading it says whether it stays in the root.
 * `unlisted` holds why a directory could not be listed.
 */
function listSpecs(root, dir) {
  const files = []
  let odd = 0
  let unlisted = null
  const top = join(root, dir, 'specs')
  if (!existsSync(top)) return { files, odd, unlisted }
  const walk = (abs, rel) => {
    let entries
    try {
      entries = readdirSync(abs, { withFileTypes: true })
    } catch (err) {
      unlisted = `could not be listed (${codeOf(err)})`
      return
    }
    for (const e of entries) {
      const child = `${rel}/${e.name}`
      if (!SEGMENT.test(e.name) || e.name === '.' || e.name === '..') {
        odd += 1
        continue
      }
      if (e.isDirectory()) walk(join(abs, e.name), child)
      else if (e.isSymbolicLink() && !e.name.endsWith('.md')) odd += 1
      else if ((e.isFile() || e.isSymbolicLink()) && e.name.endsWith('.md')) files.push(child)
    }
  }
  walk(top, 'specs')
  return { files: files.sort(cmp), odd, unlisted }
}

/** The raw bytes of a regular file inside the root. */
function readBytes(root, abs) {
  const at = locateRepoFile(root, abs)
  if (!at.ok) return { ok: false, reason: at.reason }
  try {
    const st = statSync(at.real)
    if (!st.isFile()) return { ok: false, reason: 'not a regular file' }
    if (st.size > SPEC_CAP) return { ok: false, reason: `over the ${SPEC_CAP}-byte cap` }
    return { ok: true, bytes: readFileSync(at.real) }
  } catch (err) {
    return { ok: false, reason: `unreadable (${codeOf(err)})` }
  }
}

/**
 * A base as it is now: where it resolves, its tasks, and the bytes of each of
 * its delta spec files that could be read. `problems` holds each input that
 * could not be, as `{ input, reason }`.
 */
function readBase(root, base) {
  const res = resolveChange(root, base, { archived: true })
  if (res.error) return { found: null, dir: null, tasks: null, files: [], problems: [] }
  const dir = String(res.dir).split('\\').join('/')
  const found = res.archived ? 'archived' : 'active'
  let tasks = null
  if (found === 'active') {
    try {
      const info = inspectChange(root, base, { dir })
      if (info.exists) tasks = { total: info.tasks.total, done: info.tasks.done }
    } catch {
      tasks = null
    }
  }
  const listing = listSpecs(root, dir)
  const problems = []
  if (listing.unlisted) problems.push({ input: `${dir}/specs`, reason: listing.unlisted })
  if (listing.odd) problems.push({ input: `${dir}/specs`, reason: 'holds a name that is not plain, left out' })
  const files = []
  for (const path of listing.files) {
    const read = readBytes(root, join(root, dir, path))
    if (read.ok) files.push({ path, bytes: read.bytes })
    else problems.push({ input: `${dir}/${path}`, reason: read.reason, path })
  }
  return { found, dir, tasks, files, problems }
}

const hashesOf = files => files.map(f => ({ path: f.path, sha256: sha256(f.bytes) })).sort(byPath)

/**
 * Every other active change's record. `edges` maps a change to the bases of a
 * readable record; `problems` holds each record that could not be read;
 * `odd` says a directory under openspec/changes is not one plain name.
 */
function readGraph(root, own) {
  const edges = new Map()
  const problems = []
  const active = []
  let odd = false
  for (const name of listChanges(root)) {
    if (!isChangeName(name)) {
      odd = true
      continue
    }
    active.push(name)
    if (name === own) continue
    const rec = readRecord(root, name)
    if (rec.kind === 'ok') edges.set(name, rec.entries.map(e => e.change).filter(b => b !== name))
    else if (rec.kind === 'bad') problems.push({ input: recordRel(name), reason: rec.reason })
  }
  return { edges, problems, active, odd }
}

export const ODD_PROBLEM = { input: 'a directory under openspec/changes whose name is not one plain name', reason: 'left out' }

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

function finish(change, parts) {
  const r = {
    change,
    bases: parts.bases ?? [],
    undeclared: parts.undeclared ?? [],
    errors: parts.errors ?? [],
    problems: (parts.problems ?? []).map(p => ({ input: clean(p.input), reason: clean(p.reason) })),
    lines: [],
    ok: true
  }
  r.lines = checkLines(r)
  r.ok = r.errors.length === 0
  return r
}

function assess(root, change) {
  if (typeof root !== 'string' || !isChangeName(change)) throw new TypeError('assessDepends: bad arguments')
  const own = readRecord(root, change)
  if (own.kind === 'bad') {
    return finish(change, { errors: [{ code: 'unreadable', message: unreadableLine(change, own.reason) }] })
  }
  const entries = own.kind === 'ok' ? own.entries : []
  const hasSelf = entries.some(e => e.change === change)
  const declared = entries.filter(e => e.change !== change)
  const errors = []
  const problems = []

  const bases = declared.map(e => {
    const read = readBase(root, e.change)
    const { state, tasks } = baseState({ found: read.found, tasks: read.tasks })
    let moved = null
    if (read.found !== null) {
      const unread = new Set(read.problems.map(p => p.path).filter(Boolean))
      for (const p of read.problems) problems.push({ input: p.input, reason: p.reason })
      moved = compareHashes(
        e.specs.filter(s => !unread.has(s.path)),
        hashesOf(read.files)
      )
    } else {
      errors.push({ code: 'missing-base', message: missingLine(change, e.change) })
    }
    return { change: e.change, why: e.why, recordedAt: e.recordedAt, state, tasks, moved }
  })

  if (hasSelf) errors.push({ code: 'self', message: selfLine(change) })

  const graph = readGraph(root, change)
  problems.push(...graph.problems)
  if (graph.odd) problems.push(ODD_PROBLEM)
  const edges = new Map(graph.edges)
  edges.set(change, declared.map(e => e.change))
  const cycle = findCycle([change], name => edges.get(name) ?? [])
  if (cycle) errors.push({ code: 'cycle', message: cycleLine(cycle) })

  const undeclared = searchUndeclared(root, change, declared.map(e => e.change), graph.active, problems)
  return finish(change, { bases, undeclared, errors, problems })
}

/** The undeclared-base search of design §6; each input it cannot read is pushed on `problems`. */
function searchUndeclared(root, change, declared, active, problems) {
  const dir = `${CHANGES}/${change}`
  const listing = listSpecs(root, dir)
  if (listing.unlisted) problems.push({ input: `${dir}/specs`, reason: listing.unlisted })
  if (listing.odd) problems.push({ input: `${dir}/specs`, reason: 'holds a name that is not plain, left out' })
  const deltas = []
  for (const path of listing.files) {
    const m = /^specs\/(.+)\/spec\.md$/.exec(path)
    if (!m) continue
    const read = readRepoFile(root, `${dir}/${path}`, { maxBytes: SPEC_CAP })
    if (!read.ok) {
      problems.push({ input: `${dir}/${path}`, reason: read.reason })
      continue
    }
    deltas.push({ capability: m[1], spec: parseSpec(read.text) })
  }
  const targeted = [...new Set(deltas.filter(d => d.spec.requirements.some(r => r.section === 'MODIFIED' || r.section === 'REMOVED') || d.spec.renamed.length > 0).map(d => d.capability))].sort(cmp)
  if (targeted.length === 0) return []

  const living = {}
  for (const capability of targeted) {
    const rel = `openspec/specs/${capability}/spec.md`
    const read = readRepoFile(root, rel, { maxBytes: SPEC_CAP })
    if (read.ok) living[capability] = parseSpec(read.text)
    else if (!read.absent) problems.push({ input: rel, reason: read.reason })
  }
  const others = []
  for (const other of active) {
    if (other === change) continue
    const found = []
    for (const capability of targeted) {
      const rel = `${CHANGES}/${other}/specs/${capability}/spec.md`
      const read = readRepoFile(root, rel, { maxBytes: SPEC_CAP })
      if (read.ok) found.push({ capability, spec: parseSpec(read.text) })
      else if (!read.absent) problems.push({ input: rel, reason: read.reason })
    }
    others.push({ change: other, deltas: found })
  }
  return findUndeclared({ deltas, living, declared, others })
}

/**
 * The check's result for one change. Never throws: a file it cannot read is a
 * `problems` entry, and a failure it did not foresee is one problem with the
 * fixed reason `the check could not finish`.
 * @returns {{ change: string, bases: object[], undeclared: object[], errors: {code: string, message: string}[], problems: {input: string, reason: string}[], lines: string[], ok: boolean }}
 */
export function assessDepends(root, change) {
  try {
    return assess(root, change)
  } catch {
    return finish(typeof change === 'string' ? clean(change) : '', { problems: [{ input: 'the check', reason: 'the check could not finish' }] })
  }
}

// ---------------------------------------------------------------------------
// Writing
// ---------------------------------------------------------------------------

function sweepTemp(dir) {
  try {
    for (const name of readdirSync(dir)) {
      if (name.startsWith(TEMP_PREFIX) && name.endsWith('.tmp')) rmSync(join(dir, name), { force: true })
    }
  } catch {
    // an unwritable or absent directory: the write that follows says so
  }
}

/** Write a record through a temporary file beside it and a rename over it. */
function writeRecord(root, change, entries) {
  const dir = join(root, CHANGES, change)
  sweepTemp(dir)
  const tmp = `${CHANGES}/${change}/${TEMP_PREFIX}${process.pid}-${randomBytes(4).toString('hex')}.tmp`
  const text = `${JSON.stringify({ schema: DEPENDS_SCHEMA, dependsOn: [...entries].sort((a, b) => cmp(a.change, b.change)) }, null, 2)}\n`
  const wrote = writeRepoFile(root, tmp, text)
  if (!wrote.ok) {
    rmSync(join(root, tmp), { force: true })
    return { ok: false, reason: wrote.reason }
  }
  try {
    renameSync(join(root, tmp), join(root, recordRel(change)))
  } catch (err) {
    rmSync(join(root, tmp), { force: true })
    return { ok: false, reason: `the rename failed (${codeOf(err)})` }
  }
  return { ok: true }
}

const writeFailed = reason => `the record was not written: ${clean(reason)}`

/**
 * Declare `base` as a base of `change`. Nothing is written over an input that
 * could not be read, an unreadable record, a cycle, or a moved base (unless
 * `again`).
 * @returns {{ change: string, base: string, written: boolean, state: string|null, errors: {code: string, message: string}[], lines: string[] }}
 */
export function recordBase(root, change, base, why, { again = false } = {}) {
  let state = null
  const fail = (code, message) => ({ change, base, written: false, state, errors: [{ code, message }], lines: [message] })
  try {
    if (!isChangeName(change) || !isChangeName(base)) return fail('not-a-name', 'a change name must be one directory name under openspec/changes')
    const names = listChanges(root).filter(isChangeName)
    if (!names.includes(change)) return fail('not-a-name', `${change} is not an active change`)
    if (change === base) return fail('self', `a change cannot build on itself: ${change}`)
    const reason = clean(why)
    if (reason === '') return fail('empty-reason', 'the reason is empty: say in one line why this change builds on the base')
    const read = readBase(root, base)
    if (read.found === null) {
      return fail('missing-base', `${base} is neither an active nor an archived change — active changes: ${names.join(', ') || 'none'}`)
    }
    state = baseState({ found: read.found, tasks: read.tasks }).state
    const own = readRecord(root, change)
    if (own.kind === 'bad') return fail('unreadable', unreadableLine(change, own.reason))
    const entries = own.kind === 'ok' ? own.entries : []
    const graph = readGraph(root, change)
    const unread = [...graph.problems, ...read.problems][0]
    if (unread) return fail('input-unread', `DEPENDS INPUT NOT READ: ${clean(unread.input)} (${clean(unread.reason)}) — nothing was written; a cycle through it is not established`)

    const current = hashesOf(read.files)
    const existing = entries.find(e => e.change === base)
    if (existing) {
      const moved = compareHashes(existing.specs, current)
      if (!isMoved(moved) && !again) {
        return { change, base, written: false, state, errors: [], lines: [`already recorded: ${change} builds on ${base} (${state}) — nothing was written`] }
      }
      if (isMoved(moved) && !again) {
        const message = `BASE MOVED: ${base} changed since ${change} recorded it on ${existing.recordedAt.slice(0, 10)}: ${movedPaths(moved).map(clean).join(', ')} — re-read ${change}, then run the same command with --again`
        return fail('moved', message)
      }
    } else {
      const edges = new Map(graph.edges)
      edges.set(change, [...entries.map(e => e.change), base].filter(b => b !== change))
      const cycle = findCycle([change], name => edges.get(name) ?? [])
      if (cycle) return fail('cycle', `DEPENDS CYCLE: ${cycle.join(' → ')} — this edge would close it; a person drops one edge with interlock depends drop`)
    }

    const entry = buildEntry({ change: base, why: reason, recordedAt: new Date().toISOString(), files: read.files })
    const wrote = writeRecord(root, change, [...entries.filter(e => e.change !== base), entry])
    if (!wrote.ok) return fail('write-failed', writeFailed(wrote.reason))
    const baseNow = baseState({ found: read.found, tasks: read.tasks })
    const note = baseNow.state === 'open' && baseNow.tasks && baseNow.tasks.remaining > 0 ? `, ${plural(baseNow.tasks.remaining, 'task')} remaining` : ''
    return { change, base, written: true, state, errors: [], lines: [`recorded: ${change} builds on ${base} (${baseNow.state}${note})`] }
  } catch {
    return fail('write-failed', writeFailed('the command could not finish'))
  }
}

/**
 * Remove one entry from the record of `change`.
 * @returns {{ change: string, base: string, written: boolean, errors: {code: string, message: string}[], lines: string[] }}
 */
export function dropBase(root, change, base) {
  const fail = (code, message) => ({ change, base, written: false, errors: [{ code, message }], lines: [message] })
  try {
    if (!isChangeName(change) || !isChangeName(base)) return fail('not-a-name', 'a change name must be one directory name under openspec/changes')
    const own = readRecord(root, change)
    if (own.kind === 'bad') return fail('unreadable', unreadableLine(change, own.reason))
    const entries = own.kind === 'ok' ? own.entries : []
    if (!entries.some(e => e.change === base)) return fail('not-recorded', `${base} is not a recorded base of ${change}`)
    const wrote = writeRecord(root, change, entries.filter(e => e.change !== base))
    if (!wrote.ok) return fail('write-failed', writeFailed(wrote.reason))
    return { change, base, written: true, errors: [], lines: [`dropped: ${change} no longer builds on ${base}`] }
  } catch {
    return fail('write-failed', writeFailed('the command could not finish'))
  }
}
