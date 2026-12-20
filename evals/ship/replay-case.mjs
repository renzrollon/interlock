// The pure rules of a replay case: a case built from a change that already shipped (design sections 1 to 4,
// 6, 7, 9, 11, 12 and 16 of build-eval-cases-from-what-already-shipped).
//
// Everything here is over plain values. No file is read, no process is run, no git is called: the git reads
// (`replay-git.mjs`), the boundary (`replay-boundary.mjs`) and the script (`replay.mjs`) hand this module
// facts and take back a decision. A function that needs a clock takes it as a parameter.
//
// The number that marks a case held out is `EVAL_CAPS.replayHeldOutPercent`, read from `lib/limits.mjs`
// and restated nowhere.

import { createHash } from 'node:crypto'
import { EVAL_CAPS } from '../../lib/limits.mjs'
import { formOf, isProofFile, outcomeOf } from '../../lib/run-red-proof.mjs'
import { readingClassOf } from '../../lib/diff-reading.mjs'

export const SCHEMA = 'interlock.replay-case/1'
export const BUILD_SCHEMA = 'interlock.replay-build/1'
export const EXPORT_SCHEMA = 'interlock.replay-export/1'

/** The commit of chronometer the task format was read at (design section 11). */
export const CHRONOMETER_COMMIT = '822525f227d821746c77f11a0b40f6fd9157a1ca'

/** The longest id a case may have: it keeps `replay:<id>@<revision>` under the history's 80 characters. */
export const MAX_ID_LENGTH = 60

export const KINDS = Object.freeze(['shipped-change', 'later-fix'])
export const SOURCES = Object.freeze(['receipt', 'tasks-history', 'named'])
export const OUTCOMES = Object.freeze(['built', 'already built', 'left out', 'not admitted'])

/** Why a change is left out, in the order the first that applies is taken (design section 3). */
export const EXCLUSIONS = Object.freeze([
  'no commit found',
  'more than one run commit',
  'more than one candidate commit',
  'history not readable',
  'not a single-parent commit',
  'more than one change in the commit',
  'no artifacts at the commit',
  'no test file',
  'no source file',
  'no single-file test command',
  'name too long for a row'
])

/** Why a case is not admitted (design section 6). */
export const NOT_ADMITTED = Object.freeze([
  'could not run',
  'the parent passes the held-back tests',
  'the reference fails the held-back tests'
])

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isString = v => typeof v === 'string' && v.length > 0
const isHex = (v, n) => typeof v === 'string' && new RegExp(`^[0-9a-f]{${n}}$`).test(v)
const isCount = v => Number.isInteger(v) && v >= 0
const posix = p => String(p ?? '').replace(/\\/g, '/')
const sha256Hex = text => createHash('sha256').update(text).digest('hex')

// --- the revision (D30) ------------------------------------------------------------------

/**
 * The first 12 hex characters of SHA-256 over a JSON array of what a case measures, in a fixed order:
 * `id`, `kind`, `change`, `base`, `commit`, `artifacts`, `test`, `heldBack` without `tests`, `oracle`,
 * `heldOut`. A new `admitted.at`, Node or test count is not in it, so a rebuild that measures the same
 * thing keeps its revision.
 */
export function revisionOf(manifest) {
  const m = isObject(manifest) ? manifest : {}
  const test = isObject(m.test) ? m.test : {}
  const list = value => (Array.isArray(value) ? value : [])
  const parts = [
    m.id ?? null,
    m.kind ?? null,
    m.change ?? null,
    m.base ?? null,
    m.commit ?? null,
    m.artifacts ?? null,
    { command: test.command ?? null, cwd: test.cwd ?? null, singleFile: test.singleFile ?? null, source: test.source ?? null },
    list(m.heldBack).map(f => ({ path: f?.path ?? null, sha256: f?.sha256 ?? null, status: f?.status ?? null, role: f?.role ?? null })),
    list(m.oracle).map(f => ({ path: f?.path ?? null, sha256: f?.sha256 ?? null, class: f?.class ?? null })),
    m.heldOut === true
  ]
  return sha256Hex(JSON.stringify(parts)).slice(0, 12)
}

/** A history row's fixture identity (D17): `replay:<id>@<revision>`. */
export const rowIdentity = (id, revision) => `replay:${id}@${revision}`

/** Held out by the hash of the id against the published share (D6). Depends on the id and the share alone. */
export function heldOutOf(id) {
  const n = Number.parseInt(sha256Hex(String(id)).slice(0, 8), 16)
  return n % 100 < EVAL_CAPS.replayHeldOutPercent
}

// --- the manifest ------------------------------------------------------------------------

/** Whether a name can be a case id: it is a file name, a task directory and part of a row's identity. */
export const isCaseId = id => isString(id) && /^[A-Za-z0-9_-]+$/.test(id)

/**
 * The shape of a committed manifest, by field. It runs no git and no test. Every problem begins with the
 * field it is about.
 *
 * @returns {{ ok: boolean, problems: string[] }}
 */
export function validateManifest(manifest) {
  const problems = []
  const add = (field, message) => problems.push(`${field}: ${message}`)
  if (!isObject(manifest)) return { ok: false, problems: ['manifest: not an object'] }
  const m = manifest

  if (m.schema !== SCHEMA) add('schema', `must be ${SCHEMA}`)
  if (!isCaseId(m.id)) add('id', 'must be letters, digits, _ and -')
  else if (m.id.length > MAX_ID_LENGTH) add('id', `must be at most ${MAX_ID_LENGTH} characters`)
  if (!isHex(m.revision, 12)) add('revision', 'must be 12 hex characters')
  else if (m.revision !== revisionOf(m)) add('revision', 'does not match the manifest\'s own fields')
  if (!KINDS.includes(m.kind)) add('kind', `must be one of ${KINDS.join(', ')}`)
  if (m.change !== null && m.change !== undefined && !isString(m.change)) add('change', 'must be a string or null')
  if (m.kind === 'later-fix') {
    const f = m.fixes
    if (!isObject(f) || !isString(f.runId) || !isString(f.change) || !isHex(f.commit, 40)) {
      add('fixes', 'a later-fix names { runId, change, commit }, the commit in full')
    }
  } else if (m.fixes !== null && m.fixes !== undefined) {
    add('fixes', 'is for a later-fix only')
  }
  if (!isHex(m.base, 40)) add('base', 'must be 40 hex characters')
  if (!isHex(m.commit, 40)) add('commit', 'must be 40 hex characters')
  if (!SOURCES.includes(m.source)) add('source', `must be one of ${SOURCES.join(', ')}`)
  if (m.kind === 'later-fix') {
    if (m.artifacts !== null && m.artifacts !== undefined) add('artifacts', 'a later-fix has none')
  } else if (!isString(m.artifacts)) {
    add('artifacts', 'a shipped change names the directory that holds them')
  }

  if (!isObject(m.test)) add('test', 'must be { command, cwd, singleFile, source }')
  else {
    for (const key of ['command', 'cwd', 'singleFile']) if (!isString(m.test[key])) add(`test.${key}`, 'must be a non-empty string')
    if (m.test.source !== 'base' && m.test.source !== 'current') add('test.source', 'must be base or current')
  }

  if (!Array.isArray(m.heldBack)) add('heldBack', 'must be a list')
  else {
    m.heldBack.forEach((f, i) => {
      const at = `heldBack[${i}]`
      if (!isObject(f)) return add(at, 'must be an object')
      if (!isString(f.path)) add(`${at}.path`, 'must be a path')
      if (!isHex(f.sha256, 64)) add(`${at}.sha256`, 'must be 64 hex characters')
      if (f.status !== 'added' && f.status !== 'changed') add(`${at}.status`, 'must be added or changed')
      if (f.role !== 'test' && f.role !== 'support') add(`${at}.role`, 'must be test or support')
      if (f.tests !== null && f.tests !== undefined && !isCount(f.tests)) add(`${at}.tests`, 'must be a count or null')
    })
  }

  if (!Array.isArray(m.oracle)) add('oracle', 'must be a list')
  else {
    m.oracle.forEach((f, i) => {
      const at = `oracle[${i}]`
      if (!isObject(f)) return add(at, 'must be an object')
      if (!isString(f.path)) add(`${at}.path`, 'must be a path')
      if (!isHex(f.sha256, 64)) add(`${at}.sha256`, 'must be 64 hex characters')
      if (f.class !== 'source' && f.class !== 'prose') add(`${at}.class`, 'must be source or prose')
    })
  }

  if (!isObject(m.size)) add('size', 'must be { oracleFiles, oracleLines, heldBackFiles, heldBackTests }')
  else {
    for (const key of ['oracleFiles', 'oracleLines', 'heldBackFiles']) if (!isCount(m.size[key])) add(`size.${key}`, 'must be a count')
    if (m.size.heldBackTests !== null && !isCount(m.size.heldBackTests)) add('size.heldBackTests', 'must be a count or null')
  }

  if (!isString(m.type)) add('type', 'must be the commit type or untyped')
  if (typeof m.heldOut !== 'boolean') add('heldOut', 'must be true or false')

  const a = m.admitted
  if (!isObject(a)) add('admitted', 'must be { at, node, base, reference }')
  else {
    if (!isString(a.at)) add('admitted.at', 'must be a time')
    if (!isString(a.node)) add('admitted.node', 'must be the Node version that measured it')
    const paths = v => Array.isArray(v) && v.every(isString)
    if (!isObject(a.base) || !paths(a.base.red) || !paths(a.base.passes)) add('admitted.base', 'must be { red, passes }, each a list of paths')
    if (!isObject(a.reference) || !paths(a.reference.passes)) add('admitted.reference', 'must be { passes }, a list of paths')
  }

  return { ok: problems.length === 0, problems }
}

// --- finding the commit (D2) -------------------------------------------------------------

/**
 * Take the commit a change shipped in, from plain facts.
 *
 * `receipts` are the full ids the run receipts name. `commits` are the commits that touched the change's
 * task list, oldest first, each with its status and its boxes by task id (`true` ticked).
 *
 * @returns {{ commit: string, source: 'receipt'|'tasks-history' } | { reason: string, commits: string[] }}
 */
export function chooseCommit({ receipts = [], commits = [] } = {}) {
  const distinct = [...new Set((Array.isArray(receipts) ? receipts : []).filter(isString))]
  if (distinct.length === 1) return { commit: distinct[0], source: 'receipt' }
  if (distinct.length > 1) return { reason: 'more than one run commit', commits: distinct }

  // A deletion is never a candidate: the archive commit removes the list.
  const lists = (Array.isArray(commits) ? commits : []).filter(c => isObject(c) && c.status !== 'D')
  const ticked = boxes => isObject(boxes) && Object.values(boxes).some(v => v === true)
  const at = lists.findIndex(c => ticked(c.boxes))
  if (at === -1) return { reason: 'no commit found', commits: [] }

  const candidate = lists[at]
  // The work was spread over commits when a later one ticks a box that was open in the candidate's list.
  const later = lists.slice(at + 1).filter(c => {
    const boxes = isObject(c.boxes) ? c.boxes : {}
    return Object.entries(candidate.boxes).some(([id, was]) => was === false && boxes[id] === true)
  })
  if (later.length) return { reason: 'more than one candidate commit', commits: [candidate.commit, ...later.map(c => c.commit)] }
  return { commit: candidate.commit, source: 'tasks-history' }
}

// --- what is left out (D3) ---------------------------------------------------------------

/**
 * The first reason of design section 3 that applies, or null when nothing leaves the change out.
 * `choice` is `chooseCommit`'s answer (or `{ commit, source: 'named' }`); `changes` are the change names
 * with a path under `openspec/changes/` in the commit.
 */
export function excludeReason(facts = {}) {
  const f = isObject(facts) ? facts : {}
  const choice = isObject(f.choice) ? f.choice : {}
  if (!isString(choice.commit)) return typeof choice.reason === 'string' ? choice.reason : 'no commit found'
  if (f.readable === false) return 'history not readable'
  if (!Array.isArray(f.parents) || f.parents.length !== 1) return 'not a single-parent commit'
  if (Array.isArray(f.changes) && f.changes.length > 1) return 'more than one change in the commit'
  if (f.kind !== 'later-fix' && !isString(f.artifacts)) return 'no artifacts at the commit'
  if (!(Array.isArray(f.heldBack) ? f.heldBack : []).some(h => h?.role === 'test')) return 'no test file'
  if (!(Array.isArray(f.oracle) ? f.oracle : []).some(o => o?.class === 'source')) return 'no source file'
  if (!isObject(f.testBlock) || typeof f.testBlock.reason === 'string' || !isString(f.testBlock.command)) return 'no single-file test command'
  if (String(f.id ?? '').length > MAX_ID_LENGTH) return 'name too long for a row'
  if (isString(f.id) && !isCaseId(f.id)) return 'name not usable as a case id'
  return null
}

// --- what is held back (D4, D26) ---------------------------------------------------------

/**
 * Put each path the shipped commit added or changed in one list (design section 4). A path the commit
 * deleted, and a path under `openspec/changes/`, are in neither.
 *
 * @param {Array<{ status: string, path: string }>} entries `git show --name-status --no-renames`
 */
export function splitPaths(entries) {
  const heldBack = []
  const oracle = []
  for (const entry of Array.isArray(entries) ? entries : []) {
    const path = posix(entry?.path)
    const status = String(entry?.status ?? '')[0]
    if (!path || status === 'D') continue
    if (path.startsWith('openspec/changes/')) continue
    const named = status === 'A' ? 'added' : 'changed'
    if (isProofFile(path)) heldBack.push({ path, status: named, role: 'test' })
    else {
      const cls = readingClassOf(path).class
      if (cls === 'test') heldBack.push({ path, status: named, role: 'support' })
      else oracle.push({ path, class: cls })
    }
  }
  return { heldBack, oracle }
}

// --- the frozen command (D28) ------------------------------------------------------------

/**
 * The test command a case freezes: the base tree's profile when its unit block builds a single-file
 * command, else the current one. A form the red proof cannot fill is not a command.
 *
 * @param {{ base: object|null, current: object|null }} profiles parsed profiles, or null
 * @returns {{ command: string, cwd: string, singleFile: string, source: 'base'|'current' } | { reason: string }}
 */
export function testBlockOf({ base = null, current = null } = {}) {
  for (const [profile, source] of [[base, 'base'], [current, 'current']]) {
    const unit = isObject(profile) && isObject(profile.unit) ? profile.unit : null
    if (!unit || !isString(unit.command)) continue
    if (!formOf(unit).command) continue
    return {
      command: unit.command,
      cwd: isString(unit.cwd) ? unit.cwd : '.',
      singleFile: unit.single_file.trim(),
      source
    }
  }
  return { reason: 'no single-file test command' }
}

// --- admission (D5, D15, D16) ------------------------------------------------------------

/**
 * Admit a case when one test file or more is red at the start and every file passes at the reference.
 * The first reason that applies otherwise: `could not run`, the parent passes, the reference fails.
 *
 * @param {{ start: Array<{ path: string, exit: number|null }>, reference: Array<{ path: string, exit: number|null }> }} runs
 */
export function judgeAdmission({ start = [], reference = [] } = {}) {
  const read = runs => (Array.isArray(runs) ? runs : []).map(r => ({ path: r.path, outcome: outcomeOf(r.exit) }))
  const s = read(start)
  const r = read(reference)
  const base = { red: s.filter(x => x.outcome === 'red').map(x => x.path), passes: s.filter(x => x.outcome === 'passes').map(x => x.path) }
  const ref = { passes: r.filter(x => x.outcome === 'passes').map(x => x.path) }
  let reason = null
  if ([...s, ...r].some(x => x.outcome === 'couldNotRun')) reason = 'could not run'
  else if (base.red.length === 0) reason = 'the parent passes the held-back tests'
  else if (ref.passes.length !== r.length) reason = 'the reference fails the held-back tests'
  return { admitted: reason === null, reason, base, reference: ref }
}

// --- the held-back-tests-pass criterion (design section 9) -------------------------------

/**
 * Read the held-back files' results as one criterion. Red wins over unobserved; a file with no recorded
 * count and no printed counts is read by its exit code alone.
 *
 * An exit of 0 is not a pass by itself: the runner exits 0 for a file whose every test was skipped. So
 * where the counts were printed, a file that ran no test to a pass is unobserved, and so is one that
 * skipped more tests than the reference skips (`expectedSkipped`, none where it is not given).
 *
 * @param {{ recorded: Array<{ path: string, tests: number|null }>,
 *   results: Array<{ path: string, exit: number|null, tests: number|null, passed?: number|null, skipped?: number|null,
 *     expectedSkipped?: number|null, hashOk: boolean, unobserved?: string }> }} input
 * @returns {{ status: 'pass'|'fail'|'unobserved', detail: string, exitCode: number|null }}
 */
export function judgeHeldBack({ recorded = [], results = [] } = {}) {
  const counts = new Map((Array.isArray(recorded) ? recorded : []).map(f => [f.path, f.tests]))
  const byPath = new Map((Array.isArray(results) ? results : []).map(r => [r.path, r]))
  const paths = [...new Set([...counts.keys(), ...byPath.keys()])]

  const red = paths.filter(p => outcomeOf(byPath.get(p)?.exit) === 'red')
  if (red.length) return { status: 'fail', detail: `red: ${red.join(', ')}`, exitCode: 1 }

  const why = []
  for (const path of paths) {
    const r = byPath.get(path)
    if (!r) why.push(`${path}: not run`)
    else if (typeof r.unobserved === 'string' && r.unobserved) why.push(`${path}: ${r.unobserved}`)
    else if (r.hashOk === false) why.push(`${path}: the content read is not the one recorded`)
    else if (outcomeOf(r.exit) === 'couldNotRun') why.push(`${path}: could not run`)
    else {
      const want = counts.get(path)
      if (isCount(want)) {
        if (!isCount(r.tests)) why.push(`${path}: printed no test count where ${want} is recorded`)
        else if (r.tests < want) why.push(`${path}: printed fewer tests than recorded (${r.tests} of ${want})`)
      }
      const skipped = isCount(r.skipped) ? r.skipped : 0
      const expected = isCount(r.expectedSkipped) ? r.expectedSkipped : 0
      if (isCount(r.passed) && r.passed === 0) {
        why.push(`${path}: no test ran to a pass (${isCount(r.tests) ? r.tests : 'an unknown number of'} tests, ${skipped} skipped)`)
      } else if (skipped > expected) {
        why.push(`${path}: skipped ${skipped} test${skipped === 1 ? '' : 's'} where the reference skips ${expected}`)
      }
    }
  }
  if (why.length) return { status: 'unobserved', detail: why.join('; '), exitCode: null }
  return { status: 'pass', detail: `every held-back test file passes (${paths.length})`, exitCode: 0 }
}

// --- the build summary (D34) -------------------------------------------------------------

const ENTRY_KEYS = ['id', 'outcome', 'reason', 'type', 'oracleLines', 'at']

function entryOf(entry, at) {
  return {
    id: entry.id,
    outcome: entry.outcome,
    reason: entry.reason ?? null,
    type: entry.type ?? null,
    oracleLines: entry.oracleLines ?? null,
    at: entry.at ?? at
  }
}

/**
 * Merge one build's entries into the summary. A build replaces the entries it considered, in place, and
 * leaves the rest; `already built` leaves its entry as it is. Building in parts gives the file building at
 * once gives.
 */
export function mergeSummary(previous, considered, { at } = {}) {
  const old = isObject(previous) && Array.isArray(previous.entries) ? previous.entries : []
  const entries = old.filter(isObject).map(e => entryOf(e, null))
  for (const next of Array.isArray(considered) ? considered : []) {
    if (!isObject(next) || !isString(next.id)) continue
    const i = entries.findIndex(e => e.id === next.id)
    if (next.outcome === 'already built' && i !== -1) continue
    const written = entryOf({ ...next, at: undefined }, at)
    if (i === -1) entries.push(written)
    else entries[i] = written
  }
  return { schema: BUILD_SCHEMA, entries: entries.map(e => Object.fromEntries(ENTRY_KEYS.map(k => [k, e[k]]))) }
}

/** The four outcomes sum to the changes considered, and each reason's counts sum to its outcome. */
export function tallyOutcomes(entries) {
  const list = (Array.isArray(entries) ? entries : []).filter(isObject)
  const outcomes = Object.fromEntries(OUTCOMES.map(o => [o, 0]))
  const reasons = { 'left out': {}, 'not admitted': {} }
  for (const e of list) {
    outcomes[e.outcome] = (outcomes[e.outcome] ?? 0) + 1
    if (reasons[e.outcome]) {
      const reason = isString(e.reason) ? e.reason : 'unknown'
      reasons[e.outcome][reason] = (reasons[e.outcome][reason] ?? 0) + 1
    }
  }
  return { considered: list.length, outcomes, reasons }
}

// --- the mix (D24) -----------------------------------------------------------------------

function mixOfList(items) {
  const list = (Array.isArray(items) ? items : []).filter(isObject)
  const types = {}
  for (const item of list) {
    const type = isString(item.type) ? item.type : 'unknown'
    types[type] = (types[type] ?? 0) + 1
  }
  const sized = list.map(i => i.oracleLines).filter(isCount).sort((a, b) => a - b)
  return {
    count: list.length,
    types,
    sizes: {
      smallest: sized.length ? sized[0] : null,
      // The lower middle of an even count: a size that was seen, not an average of two.
      middle: sized.length ? sized[(sized.length - 1) >> 1] : null,
      largest: sized.length ? sized[sized.length - 1] : null,
      unknown: list.length - sized.length
    }
  }
}

/** The count by commit type and the smallest, middle and largest `oracleLines`, for two lists, and the count held out. */
export function mixOf(considered, admitted) {
  const adm = Array.isArray(admitted) ? admitted : []
  return {
    considered: mixOfList(considered),
    admitted: mixOfList(adm),
    heldOut: adm.filter(a => isObject(a) && a.heldOut === true).length
  }
}

// --- the export (D9, D21, D22, D33) ------------------------------------------------------

/** chronometer's glob: `*` stays in one path segment, `**` crosses segments. */
function globOf(pattern) {
  let re = ''
  const p = posix(pattern)
  for (let i = 0; i < p.length; i += 1) {
    const c = p[i]
    if (c === '*') {
      if (p[i + 1] === '*') {
        i += 1
        if (p[i + 1] === '/') {
          i += 1
          re += '(?:.*/)?'
        } else re += '.*'
      } else re += '[^/]*'
    } else if (c === '?') re += '[^/]'
    else re += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${re}$`)
}

/** Does a path match any of the patterns. */
export function matchesAny(patterns, path) {
  return (Array.isArray(patterns) ? patterns : []).some(p => typeof p === 'string' && globOf(p).test(posix(path)))
}

const GLOB_CHARS = /[*?[\]{}]/
const wholeStrings = v => Array.isArray(v) && v.length > 0 && v.every(isString)

/**
 * The fields of a chronometer target declaration the export reads, refused by field. Test paths are
 * matched by the two forms a declaration of ours uses, an exact path and `<dir>/**`.
 */
export function targetProblems(declaration) {
  const d = isObject(declaration) ? declaration : null
  if (!d) return ['declaration: not an object']
  const problems = []
  if (!isString(d.name)) problems.push('name: must be the target name')
  if (!wholeStrings(d.testPaths)) problems.push('testPaths: must be a list of paths')
  else {
    for (const pattern of d.testPaths) {
      const dir = pattern.endsWith('/**') ? pattern.slice(0, -3) : pattern
      if (GLOB_CHARS.test(dir)) problems.push(`testPaths: "${pattern}" is neither an exact path nor <dir>/**`)
    }
  }
  if (!wholeStrings(d.sourcePaths)) problems.push('sourcePaths: must be a list of source paths')
  if (!wholeStrings(d.requiredAllowed)) problems.push('requiredAllowed: must be a list of the entries every allowed.txt holds')
  if (!isString(d.briefLine)) problems.push('briefLine: must be the line every brief ends with')
  return problems
}

/** The held-back paths a declaration's test paths do not cover. */
export function hiddenOutside(manifest, declaration) {
  const hidden = (Array.isArray(manifest?.heldBack) ? manifest.heldBack : []).map(f => f.path)
  return hidden.filter(p => !matchesAny(declaration?.testPaths, p))
}

/**
 * `task.json` of a chronometer task. `strip` is the artifacts directory, and is left out for a case with
 * none, or when the caller finds the base does not hold it (`options.strip` false).
 */
export function chronometerTask(manifest, declaration, options = {}) {
  const hidden = manifest.heldBack.map(f => f.path)
  const oracle = manifest.oracle.map(f => f.path)
  const sha256 = {}
  for (const f of [...manifest.heldBack, ...manifest.oracle]) sha256[f.path] = f.sha256
  const task = { task: manifest.id, target: declaration.name, base: manifest.base }
  if (isString(manifest.artifacts) && options.strip !== false) task.strip = [`${manifest.artifacts.replace(/\/+$/, '')}/**`]
  task.commit = manifest.commit
  task.hidden = hidden
  task.oracle = oracle
  task.sha256 = sha256
  return task
}

/** `allowed.txt`: the declaration's required entries, then the hidden and oracle paths. */
export function allowedOf(manifest, declaration) {
  const lines = [...declaration.requiredAllowed, ...manifest.heldBack.map(f => f.path), ...manifest.oracle.map(f => f.path)]
  return `${[...new Set(lines)].join('\n')}\n`
}

// chronometer reads a commit id as seven to forty hex characters holding a digit and a letter.
const COMMIT_ID = /\b(?=[0-9a-f]*[0-9])(?=[0-9a-f]*[a-f])[0-9a-f]{7,40}\b/g
const PATH_TOKEN = /[A-Za-z0-9_@~-][A-Za-z0-9_@~.-]*(?:\/[A-Za-z0-9_@~-][A-Za-z0-9_@~.-]*)+/g

const withoutCommitIds = text => String(text ?? '').replace(COMMIT_ID, 'an earlier commit')

/** A section of a markdown document: its heading and its text up to the next heading of the same level. */
function sectionOf(markdown, title) {
  const lines = String(markdown ?? '').split('\n')
  const start = lines.findIndex(l => new RegExp(`^##\\s+${title}\\s*$`, 'i').test(l))
  if (start === -1) return ''
  let end = lines.length
  for (let i = start + 1; i < lines.length; i += 1) {
    if (/^##\s/.test(lines[i])) {
      end = i
      break
    }
  }
  return lines.slice(start, end).join('\n').trim()
}

/** The brief without its closing line: a shipped change's Why and What Changes, or a fix's subject and body. Empty when there is nothing. */
export function briefBodyOf({ kind, proposal, subject, body } = {}) {
  const parts = kind === 'later-fix'
    ? [String(subject ?? '').trim(), String(body ?? '').trim()]
    : [sectionOf(proposal, 'Why'), sectionOf(proposal, 'What Changes')]
  return withoutCommitIds(parts.filter(Boolean).join('\n\n')).trim()
}

/** The brief: its body, no commit id, and the declaration's line last. */
export function briefOf({ kind, proposal, subject, body, line } = {}) {
  const text = briefBodyOf({ kind, proposal, subject, body })
  return `${text ? `${text}\n\n` : ''}${line ?? ''}\n`
}

/**
 * The source paths a text names that the declaration lists, each once, in order.
 *
 * A token with an extension is read as a file. One without — `cli/interlock` — reads the same as a
 * directory or a turn of phrase (`lib/host`, `and/or`), so it is taken only when `files` holds it: the
 * paths known to be files, which for a contract are the reference's own.
 */
export function sourcePathsNamed(text, declaration, files = null) {
  const known = files instanceof Set ? files : new Set(Array.isArray(files) ? files : [])
  const found = []
  for (const token of String(text ?? '').match(PATH_TOKEN) ?? []) {
    const path = token.replace(/\.+$/, '')
    const isFile = /\.[A-Za-z0-9]+$/.test(path) || known.has(path)
    if (isFile && matchesAny(declaration?.sourcePaths, path) && !found.includes(path)) found.push(path)
  }
  return found
}

function resolveFrom(fromPath, specifier) {
  const parts = posix(fromPath).split('/')
  parts.pop()
  for (const seg of specifier.split('/')) {
    if (seg === '.' || seg === '') continue
    if (seg === '..') parts.pop()
    else parts.push(seg)
  }
  return parts.join('/')
}

/** Each module a file imports from a relative specifier, with the names it takes (`*` for a namespace). */
function importsOf(text) {
  const out = []
  const take = (specifier, names) => {
    if (specifier.startsWith('.')) out.push({ specifier, names })
  }
  const source = String(text ?? '')
  const staticImport = /\bimport\s+(?:([\w$]+)\s*,?\s*)?(?:\*\s*as\s+[\w$]+|\{([^}]*)\})?\s*from\s*(['"])([^'"\n]+)\3/g
  for (const m of source.matchAll(staticImport)) {
    const names = []
    if (m[1]) names.push('default')
    if (/\*\s*as/.test(m[0].slice(0, m[0].lastIndexOf('from')))) names.push('*')
    if (m[2]) {
      for (const part of m[2].split(',')) {
        const name = part.trim().split(/\s+as\s+/)[0].trim()
        if (name) names.push(name)
      }
    }
    take(m[4], names)
  }
  const sideEffect = /\bimport\s*(['"])([^'"\n]+)\1/g
  for (const m of source.matchAll(sideEffect)) take(m[2], [])
  const dynamic = /(?:(?:const|let|var)\s*\{([^}]*)\}\s*=\s*)?(?:await\s+)?\bimport\(\s*(['"])([^'"\n]+)\2\s*\)/g
  for (const m of source.matchAll(dynamic)) {
    const names = m[1] ? m[1].split(',').map(p => p.trim().split(/\s*:\s*/)[0].trim()).filter(Boolean) : []
    take(m[3], names)
  }
  return out
}

const EXTENSIONS = ['', '.mjs', '.js', '.cjs', '.ts', '.tsx', '/index.mjs', '/index.js', '/index.ts']

/**
 * `contract.md`: each reference module a hidden test imports, statically or by a literal dynamic import,
 * with the names it takes, then the source paths the brief itself names (D22).
 *
 * @param {{ hidden: Array<{ path: string, text: string }>, oracle: Array<{ path: string }>, brief: string, declaration: object }} input
 */
export function contractOf({ hidden = [], oracle = [], brief = '', declaration = {} } = {}) {
  const reference = new Set((Array.isArray(oracle) ? oracle : []).map(o => posix(o.path)))
  const modules = new Map()
  for (const file of Array.isArray(hidden) ? hidden : []) {
    for (const { specifier, names } of importsOf(file.text)) {
      const joined = resolveFrom(file.path, specifier)
      const path = EXTENSIONS.map(ext => `${joined}${ext}`).find(candidate => reference.has(candidate))
      if (!path) continue
      const have = modules.get(path) ?? new Set()
      for (const name of names) have.add(name)
      modules.set(path, have)
    }
  }
  for (const path of sourcePathsNamed(brief, declaration, reference)) if (!modules.has(path)) modules.set(path, new Set())

  const lines = ['# Contract', '']
  if (modules.size === 0) lines.push('The held-back tests import no module of the reference.')
  else {
    lines.push('The modules the held-back tests import, and the names they take:', '')
    for (const [path, names] of modules) {
      const taken = [...names].filter(n => n !== '*')
      const all = names.has('*')
      const text = [...(all ? ['`*` (every export)'] : []), ...taken.map(n => `\`${n}\``)].join(', ')
      lines.push(text ? `- \`${path}\`: ${text}` : `- \`${path}\``)
    }
  }
  return `${lines.join('\n')}\n`
}
