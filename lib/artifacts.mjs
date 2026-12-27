// OpenSpec change-artifact inspection.
//
// Answers two questions the flow asks constantly, without a model call:
// "is this change ready to implement?" and "how far through tasks.md are we?"
//
// Deliberately thin. OpenSpec's own CLI (`openspec status --json`,
// `openspec validate`) is the authority on schema conformance; this module only
// covers the filesystem-level checks the flow gates on, so a skill can branch
// before spending a turn.
//
// Exposed to skills as `interlock validate --change <name>`.

import { existsSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { LIMITS } from './limits.mjs'
import { checkJourneys, citedCapabilities, isJourneyCapability } from './journeys.mjs'
import { lintWording } from './requirement-wording.mjs'

// Extensions whose lines a coverage tool can meaningfully attribute. Anything
// outside this set (docs, JSON/YAML/TOML config, lockfiles, shell) is dropped
// before we ever ask an agent to measure it.
const SOURCE_EXTENSIONS = new Set([
  '.js', '.jsx', '.mjs', '.cjs',
  '.ts', '.tsx', '.mts', '.cts',
  '.py', '.go', '.rs', '.rb', '.java', '.kt', '.kts',
  '.swift', '.php', '.cs', '.scala', '.vue', '.svelte'
])

const EXCLUDED_DIR =
  /(^|\/)(node_modules|dist|build|out|coverage|vendor|__tests__|__mocks__|__fixtures__|tests?|e2e|fixtures)(\/|$)/i

function extensionOf(path) {
  const base = path.slice(path.lastIndexOf('/') + 1)
  const dot = base.lastIndexOf('.')
  return dot <= 0 ? '' : base.slice(dot).toLowerCase()
}

// Diff coverage is only reported for real source files. Test files, config
// files, generated output and docs are skipped — covering them is meaningless
// and warning about them is noise.
export function isCoverableSource(path) {
  if (typeof path !== 'string' || path.length === 0) return false
  const p = path.replace(/\\/g, '/')
  if (p.split('/').some(seg => seg.startsWith('.'))) return false
  if (!SOURCE_EXTENSIONS.has(extensionOf(p))) return false
  if (EXCLUDED_DIR.test(p)) return false
  const base = p.slice(p.lastIndexOf('/') + 1)
  if (/\.(test|spec)\./i.test(base)) return false
  if (/\.(config|conf|d)\./i.test(base)) return false
  return true
}

/**
 * A changed file a review must cite: coverable source, or an extensionless file
 * directly under a `bin/` or `cli/` directory (an executable such as
 * `cli/interlock`, which no coverage tool attributes but which is source all the
 * same). Decided by the path alone; the shebang is not read.
 */
export function isReviewSource(path) {
  if (isCoverableSource(path)) return true
  if (typeof path !== 'string' || path.length === 0) return false
  const p = path.replace(/\\/g, '/')
  if (p.split('/').some(seg => seg.startsWith('.')) || EXCLUDED_DIR.test(p)) return false
  return /(^|\/)(bin|cli)\/[^/]+$/.test(p) && extensionOf(p) === ''
}

const CHANGES_DIR = join('openspec', 'changes')

const LIVING_SPECS = 'openspec/specs'
const messageOf = err => (err && (err.code || err.message)) || String(err)

/**
 * Every capability with a living spec in the working tree, sorted, and why the
 * list may be short: `problems` names each directory under `openspec/specs`
 * that exists and could not be read. A tree with no `openspec/specs` has no
 * living spec, which is not a problem.
 *
 * @returns {{ capabilities: string[], problems: string[] }}
 */
export function readLivingCapabilities(root = '.') {
  const top = join(root, 'openspec', 'specs')
  const found = []
  const problems = []
  const walk = (dir, rel) => {
    let entries
    try {
      entries = readdirSync(dir, { withFileTypes: true })
    } catch (err) {
      if (rel || err?.code !== 'ENOENT') problems.push(`${rel ? `${LIVING_SPECS}/${rel}` : LIVING_SPECS} could not be read (${messageOf(err)})`)
      return
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue
      const child = rel ? `${rel}/${e.name}` : e.name
      if (existsSync(join(dir, e.name, 'spec.md'))) found.push(child)
      walk(join(dir, e.name), child)
    }
  }
  walk(top, '')
  return { capabilities: found.sort(), problems }
}

/** Every capability with a living spec in the working tree (`openspec/specs/<capability>/spec.md`), sorted. */
export function listLivingCapabilities(root = '.') {
  return readLivingCapabilities(root).capabilities
}

/**
 * Every living spec's text, for the domain selection's citation scan
 * (prove-the-review-covered-the-diff design D6). At `ref` the capability list is
 * the ref's own, from one `git ls-tree`, and every text comes from one
 * `git cat-file --batch`: two spawns however many specs there are. With no ref
 * both come from the working tree, as `listLivingCapabilities` and a file read
 * give them. `gitText(root, args, { input, encoding })` runs git in `root` and
 * throws with git's words on failure (cli/interlock's `gitText`).
 *
 * Never throws. `problems` names each list or text that could not be read, so a
 * caller that scanned fewer specs than there are can say so.
 *
 * @param {string} root
 * @param {string|null} ref
 * @param {{ gitText?: Function }} [io]
 * @returns {{ capabilities: string[], texts: Record<string, string>, problems: string[] }}
 */
export function readLivingSpecs(root = '.', ref = null, { gitText } = {}) {
  const texts = {}
  if (!ref) {
    const { capabilities, problems } = readLivingCapabilities(root)
    for (const capability of capabilities) {
      const rel = `${LIVING_SPECS}/${capability}/spec.md`
      try {
        texts[capability] = readFileSync(join(root, rel), 'utf8')
      } catch (err) {
        problems.push(`${rel} could not be read (${messageOf(err)})`)
      }
    }
    return { capabilities, texts, problems }
  }
  const where = `the living specs at ${ref}`
  const none = problem => ({ capabilities: [], texts, problems: [problem] })
  if (typeof ref !== 'string' || ref.startsWith('-')) return none(`${where}: not a ref`)
  if (typeof gitText !== 'function') return none(`${where}: this host supplies no git reader`)
  let listing
  try {
    listing = String(gitText(root, ['ls-tree', '-r', '-z', '--full-tree', `${ref}^{commit}`, '--', LIVING_SPECS]))
  } catch (err) {
    return none(`${where} could not be listed (${messageOf(err)})`)
  }
  const blobs = []
  for (const entry of listing.split('\0')) {
    const m = /^\d+ blob ([0-9a-f]+)\t(openspec\/specs\/(.+)\/spec\.md)$/.exec(entry)
    if (m) blobs.push({ sha: m[1], path: m[2], capability: m[3] })
  }
  blobs.sort((a, b) => (a.capability < b.capability ? -1 : a.capability > b.capability ? 1 : 0))
  const capabilities = blobs.map(b => b.capability)
  const problems = []
  if (!blobs.length) return { capabilities, texts, problems }
  let out
  try {
    out = gitText(root, ['cat-file', '--batch'], { input: Buffer.from(`${blobs.map(b => b.sha).join('\n')}\n`), encoding: 'buffer' })
  } catch (err) {
    return { capabilities, texts, problems: [`${where} could not be read (${messageOf(err)})`] }
  }
  // `<sha> <type> <size>\n<size bytes>\n` per object, in input order; `<sha> missing\n` for none.
  const bytes = Buffer.isBuffer(out) ? out : Buffer.from(String(out), 'utf8')
  let at = 0
  for (const blob of blobs) {
    const eol = bytes.indexOf(0x0a, at)
    if (eol === -1) {
      problems.push(`${blob.path} at ${ref}: the batch read ended early`)
      break
    }
    const header = /^[0-9a-f]+ \S+ (\d+)$/.exec(bytes.subarray(at, eol).toString('utf8'))
    at = eol + 1
    if (!header) {
      problems.push(`${blob.path} at ${ref} could not be read`)
      continue
    }
    const size = Number(header[1])
    texts[blob.capability] = bytes.subarray(at, at + size).toString('utf8')
    at += size + 1
  }
  return { capabilities, texts, problems }
}

/** List change directories under openspec/changes/, excluding archive/ and dot-named directories (`.claude/`, `.cache/`). */
export function listChanges(root = '.') {
  const dir = join(root, CHANGES_DIR)
  if (!existsSync(dir)) return []
  return readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isDirectory() && e.name !== 'archive' && !e.name.startsWith('.'))
    .map(e => e.name)
    .sort()
}

const ARCHIVE_DIR = join(CHANGES_DIR, 'archive')

// An archived change's directory name: `<YYYY-MM-DD>-<name>`, as `openspec archive` writes it.
const ARCHIVED_NAME = /^(\d{4}-\d{2}-\d{2})-(.+)$/

/**
 * The repo-relative directory of the latest archived copy of `name`, or null.
 * Read-only: nothing here lists an archive as a change.
 */
function findArchived(root, name) {
  const dir = join(root, ARCHIVE_DIR)
  if (!existsSync(dir)) return null
  const dated = readdirSync(dir, { withFileTypes: true })
    .filter(e => e.isDirectory())
    .map(e => ARCHIVED_NAME.exec(e.name))
    .filter(m => m && m[2] === name)
    .map(m => m[0])
    .sort()
  return dated.length ? join(ARCHIVE_DIR, dated[dated.length - 1]) : null
}

/**
 * Resolve which change to act on.
 * Returns { name } on success, or { error, candidates } when ambiguous/absent —
 * the caller decides whether to ask a human or halt.
 *
 * With `{ archived: true }` (read paths only) a named change that is not active
 * resolves from `openspec/changes/archive/<YYYY-MM-DD>-<name>/`, the latest date
 * when several match, and success is `{ name, dir, archived }` with `dir`
 * repo-relative. The no-name default never reads the archive, with or without
 * the option, so an archive never becomes the active change.
 */
export function resolveChange(root = '.', requested, { archived: readArchive = false } = {}) {
  const changes = listChanges(root)
  const found = name => (readArchive ? { name, dir: join(CHANGES_DIR, name), archived: false } : { name })
  if (requested) {
    if (changes.includes(requested)) return found(requested)
    if (readArchive) {
      const dir = findArchived(root, requested)
      if (dir) return { name: requested, dir, archived: true }
    }
    return { error: `change "${requested}" not found under ${CHANGES_DIR}/`, candidates: changes }
  }
  if (changes.length === 1) return found(changes[0])
  if (changes.length === 0) return { error: `no changes found under ${CHANGES_DIR}/`, candidates: [] }
  return { error: 'multiple active changes — name one explicitly', candidates: changes }
}

/**
 * A tasks.md checkbox line: "- [ ] 1.1 Do the thing", "+ [x] ...", "1. [~] ...".
 *
 * the pinned OpenSpec release's task-line shape, taken from its `dist/utils/task-progress.js`
 * (`^\s*(?:[-*+]|\d{1,9}[.)])\s*\[...\]\s*(.*)`): a `-`, `*` or `+` bullet or an
 * ordered `1.` / `1)` marker, then a box holding any one character or none, then
 * any text, empty included. The negative lookahead leaves link bullets such as
 * `- [A](./notes.md)` out, and there is no `$` anchor so a CRLF line still reads.
 * Only the capture groups differ from upstream's: the box is wrapped so a reader
 * can rewrite its span, and the `d` flag gives that span.
 *
 *   1 the whole box, `[` through `]`   (its span is `m.indices[1]`)
 *   2 the marker character, or undefined when the box holds none
 *   3 the rest of the line, untrimmed
 *
 * Done means the marker is `x` or `X`, as upstream counts it; every other marker
 * is open work. Exported so `hooks/guard-tasks.mjs` reads a checkbox the same way.
 */
export const TASK_LINE = /^\s*(?:[-*+]|\d{1,9}[.)])\s*(\[(?:\s*([^\]\s]?)\s*\](?![([])|\s+\]))\s*(.*)/d

// The marker a TASK_LINE match holds; '' when the box has none.
const taskMarker = m => m[2] || ''
const isDoneMarker = marker => marker === 'x' || marker === 'X'

// Replace a TASK_LINE match's box span with `box`, every other byte untouched.
const rewriteBox = (line, m, box) => line.slice(0, m.indices[1][0]) + box + line.slice(m.indices[1][1])

// The leading `1.2` / `1.2.3` of a checkbox line: exactly the token
// `taskMatchesId` compares against, so an id read here is an id `tasks tick`
// would act on. A bare `3` counts, because the ticker accepts it — agreeing
// with the ticker matters more than guessing which numbers were meant as ids.
const TASK_ID = /^(\d+(?:\.\d+)*)(?:\s|$)/

/**
 * Rewrite every checkbox the reader matches to `[ ]`, whatever its marker, leaving
 * the rest of the line byte-identical. The span rewritten is the box `TASK_LINE`
 * matched, which is the pinned OpenSpec release's own reading of a task line.
 *
 * The plan fingerprint (`lib/plan-fingerprint.mjs`) hashes `tasks.md` through
 * this, so ticking a task does not invalidate the plan covering the tasks that
 * remain — while adding, removing, reordering or rewording one still does,
 * because every other byte of the line is hashed as written. It lives here
 * rather than there so `TASK_LINE` stays the single reader of what a checkbox
 * looks like; a second regex for the same shape is how the two drift apart.
 */
export function normalizeTaskMarkers(markdown) {
  return (markdown || '')
    .split('\n')
    .map(line => {
      const m = TASK_LINE.exec(line)
      return m ? rewriteBox(line, m, '[ ]') : line
    })
    .join('\n')
}

/**
 * The heading token `/interlock:spec` writes above a TDD change's leading
 * failing-test section.
 *
 * Exported because it is the ONE contract between a prose surface and a code
 * surface in this repo: `skills/spec/SKILL.md` writes it and this module reads
 * it, so a reword on either side would silently stop every TDD change from
 * being detected as one. `test/skills.test.mjs` asserts the skill still writes
 * this exact value rather than a copy of it.
 */
export const RED_SECTION_MARKER = 'Failing tests first'

// A numbered tasks.md section heading: "## 1. Failing tests first". Separate
// from TASK_LINE because it reads a different line shape, and kept beside it so
// the two readers of tasks.md structure stay together.
const SECTION_HEADING = /^\s*##\s+(\d+)\s*\.\s*(.*?)\s*$/

/**
 * The group number of the leading failing-test section, or `null`.
 *
 * Deterministic and pure: the shape of a TDD run is decided by what the author
 * wrote in `tasks.md`, not by a model re-reading it at plan time. Only the
 * LOWEST matching section counts — a marker further down the file describes
 * tests that run after implementation, which is not a red wave, and treating it
 * as one would reorder a change its author did not write for TDD.
 *
 * The caller decides what to do with the answer; nothing here validates it
 * against a classification (see `resolveRedWave` in `lib/red-wave.mjs`).
 */
export function detectRedSection(markdown) {
  const marker = RED_SECTION_MARKER.toLowerCase()
  let lowest = null
  for (const line of (markdown || '').split('\n')) {
    const m = SECTION_HEADING.exec(line)
    if (!m) continue
    if (!m[2].toLowerCase().includes(marker)) continue
    const group = Number(m[1])
    if (!Number.isInteger(group)) continue
    if (lowest === null || group < lowest) lowest = group
  }
  return lowest
}

export function parseTasks(markdown) {
  const tasks = []
  const lines = (markdown || '').split('\n')
  lines.forEach((line, i) => {
    const m = TASK_LINE.exec(line)
    if (!m) return
    const text = m[3].trim()
    tasks.push({
      done: isDoneMarker(taskMarker(m)),
      text,
      // The id a caller would tick, resolved here rather than by every reader.
      // A host that has to split the text itself is a host that can get it
      // wrong, and `null` says "this line carries no id" instead of inventing
      // one from prose.
      id: TASK_ID.exec(text) ? TASK_ID.exec(text)[1] : null,
      line: i + 1
    })
  })
  return tasks
}

/** True when checkbox text is exactly `id` or starts with `id` plus a space. */
export function taskMatchesId(text, id) {
  if (typeof text !== 'string' || typeof id !== 'string' || !id) return false
  return text === id || text.startsWith(`${id} `)
}

/**
 * Tick the matched box to `[x]` for checkbox lines whose text matches an id,
 * whatever bullet or marker the line carries. Missing ids are reported, never
 * invented. An `x`/`X` box is listed as already, not re-written.
 */
export function tickTasks(root, changeName, ids) {
  const wanted = [...new Set((ids || []).map(String).map(s => s.trim()).filter(Boolean))]
  const path = join(root, CHANGES_DIR, changeName, 'tasks.md')
  if (!existsSync(path)) {
    return { change: changeName, path, ticked: [], already: [], missing: wanted, written: false }
  }
  const lines = readFileSync(path, 'utf8').split('\n')
  const ticked = []
  const already = []
  const found = new Set()
  const next = lines.map(line => {
    const m = TASK_LINE.exec(line)
    if (!m) return line
    const id = wanted.find(i => taskMatchesId(m[3].trim(), i))
    if (!id) return line
    found.add(id)
    if (isDoneMarker(taskMarker(m))) {
      if (!already.includes(id)) already.push(id)
      return line
    }
    if (!ticked.includes(id)) ticked.push(id)
    return rewriteBox(line, m, '[x]')
  })
  const missing = wanted.filter(id => !found.has(id))
  if (ticked.length) writeFileSync(path, next.join('\n'))
  return { change: changeName, path, ticked, already, missing, written: ticked.length > 0 }
}

/**
 * Every remaining unchecked checkbox must be claimed by a classified id.
 * Omitted entries are the checkbox text, so a halt names what was dropped.
 */
export function planCoverage(parsedTasks, classifiedTasks) {
  const items = Array.isArray(parsedTasks) ? parsedTasks : []
  const classified = Array.isArray(classifiedTasks) ? classifiedTasks : []
  const ids = classified.map(t => t && t.id).filter(Boolean)
  const remaining = items.filter(t => !t.done)
  const omitted = remaining
    .filter(t => !ids.some(id => taskMatchesId(t.text, id)))
    .map(t => t.text)
  return {
    ok: omitted.length === 0,
    remaining: remaining.length,
    classified: ids.length,
    omitted
  }
}

// --- journeys -----------------------------------------------------------------
// Change `check-journeys-against-living-requirements`, design sections 5 to 7.

const JOURNEYS_DIR = `${LIVING_SPECS}/journeys`
const ARCHIVE_PREFIX = 'openspec/changes/archive/'

const posix = p => String(p).split(sep).join('/')

/** One line of a message, bounded, for a reason printed in a line. */
const oneLine = text => String(text ?? '').replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029\s]+/g, ' ').replace(/`/g, '').trim().slice(0, 200)

/** A capability name safe to join under `openspec/specs/`: no empty, `.` or `..` segment, no separator trick. */
function safeCapability(capability) {
  if (typeof capability !== 'string' || !capability || capability.includes('\0') || capability.includes('\\')) return false
  return capability.split('/').every(seg => seg && seg !== '.' && seg !== '..')
}

/**
 * Read one spec file. `{ absent: true }` when nothing is there, `{ text }` when
 * it is a readable regular file, `{ reason }` (the error code) otherwise. A
 * directory, FIFO or socket is never opened.
 */
function readSource(path) {
  let st
  try {
    st = statSync(path)
  } catch (err) {
    if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return { absent: true }
    return { reason: String(err?.code || 'an error') }
  }
  if (!st.isFile()) return { reason: 'not a regular file' }
  try {
    return { text: readFileSync(path, 'utf8') }
  } catch (err) {
    return { reason: String(err?.code || 'an error') }
  }
}

/**
 * The capabilities (`journeys`, `journeys/<area>`, ...) under the living journeys
 * directory that hold a `spec.md` entry. A symlinked directory is followed, once:
 * a directory whose real path was already walked is skipped, so a link back to an
 * ancestor ends the walk there instead of nesting until the OS refuses (PR #52
 * review, F-6e044fa3). Its spec was read under the first path that reached it.
 */
function livingJourneyCapabilities(dir, unread) {
  const found = []
  const seen = new Set()
  const walk = (abs, rel) => {
    let real
    try {
      real = realpathSync(abs)
    } catch {
      real = resolve(abs)
    }
    if (seen.has(real)) return
    seen.add(real)
    let entries
    try {
      entries = readdirSync(abs, { withFileTypes: true })
    } catch (err) {
      unread.push({ file: `${rel ? `${LIVING_SPECS}/${rel}` : JOURNEYS_DIR}/spec.md`, reason: String(err?.code || 'an error') })
      return
    }
    if (existsSync(join(abs, 'spec.md'))) found.push(rel)
    for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      let isDir = e.isDirectory()
      if (!isDir && e.isSymbolicLink()) {
        try {
          isDir = statSync(join(abs, e.name)).isDirectory()
        } catch {
          isDir = false
        }
      }
      if (isDir) walk(join(abs, e.name), `${rel}/${e.name}`)
    }
  }
  walk(dir, 'journeys')
  return found
}

/**
 * Read what `checkJourneys` needs, in two steps: the journeys specs and the
 * change's journeys deltas, then only the capabilities their cites name, from
 * the living specs, the change's deltas and the other active changes.
 *
 * `root` is what every caller passes. `change` is null for the living check, or
 * `{ name, dir, specFiles }`: the directory and delta list `inspectChange`
 * resolved (`dir` as that function used it, `root` already joined).
 * Presence costs one `existsSync` of `openspec/specs/journeys` and one scan of
 * `specFiles`; with neither, nothing more is read. Writes nothing. A source that
 * is present and is not a readable regular file goes to `unread` with its error
 * code. `file` values are repository-relative with `/` separators.
 *
 * @param {string} root
 * @param {null | { name: string, dir: string, specFiles: string[] }} change
 * @returns {{
 *   journeys: Array<{ capability: string, file: string, text: string }>,
 *   specs: Record<string, string|null>,
 *   others: Array<{ change: string, capability: string, text: string|null }>,
 *   unread: Array<{ file: string, reason: string }>,
 *   change: null | { name: string, deltas: Array<{ capability: string, file: string, text: string }> }
 * }}
 */
export function readJourneySources(root = '.', change = null) {
  const top = resolve(root)
  const rel = abs => posix(relative(top, abs))
  const out = { journeys: [], specs: {}, others: [], unread: [], change: change ? { name: change.name, deltas: [] } : null }

  let changeDir = null
  let deltaFiles = [] // { capability, abs, file }
  if (change) {
    changeDir = change.dir
    if (typeof changeDir === 'string' && !isAbsolute(changeDir) && !existsSync(changeDir) && existsSync(join(root, changeDir))) changeDir = join(root, changeDir)
    for (const f of change.specFiles ?? []) {
      const norm = posix(f)
      if (!norm.endsWith('/spec.md')) continue
      const capability = norm.slice(0, -'/spec.md'.length)
      if (!safeCapability(capability)) continue
      const abs = resolve(changeDir, 'specs', norm)
      deltaFiles.push({ capability, abs, file: rel(abs) })
    }
  }

  const journeyDeltas = deltaFiles.filter(d => isJourneyCapability(d.capability))
  if (!existsSync(join(root, JOURNEYS_DIR)) && journeyDeltas.length === 0) return out

  const sources = [] // texts the cites are read from
  if (existsSync(join(root, JOURNEYS_DIR))) {
    for (const capability of livingJourneyCapabilities(join(root, JOURNEYS_DIR), out.unread)) {
      const abs = join(root, LIVING_SPECS, capability, 'spec.md')
      const file = `${LIVING_SPECS}/${capability}/spec.md`
      const r = readSource(abs)
      if (r.absent) continue
      if (r.text === undefined) out.unread.push({ file, reason: r.reason })
      else {
        out.journeys.push({ capability, file, text: r.text })
        sources.push(r.text)
      }
    }
  }
  for (const d of journeyDeltas) {
    const r = readSource(d.abs)
    if (r.absent) continue
    if (r.text === undefined) out.unread.push({ file: d.file, reason: r.reason })
    else {
      out.change.deltas.push({ capability: d.capability, file: d.file, text: r.text })
      sources.push(r.text)
    }
  }

  const cited = citedCapabilities(sources).filter(safeCapability)
  const others = change ? listChanges(root).filter(n => n !== change.name) : listChanges(root)
  for (const capability of cited) {
    const living = readSource(join(root, LIVING_SPECS, capability, 'spec.md'))
    if (!living.absent) {
      if (living.text === undefined) {
        out.specs[capability] = null
        out.unread.push({ file: `${LIVING_SPECS}/${capability}/spec.md`, reason: living.reason })
      } else out.specs[capability] = living.text
    }
    for (const d of deltaFiles.filter(x => x.capability === capability && !isJourneyCapability(x.capability))) {
      const r = readSource(d.abs)
      if (r.absent) continue
      if (r.text === undefined) {
        // The change's own delta decides this capability's cites; withhold them.
        out.specs[capability] = null
        out.unread.push({ file: d.file, reason: r.reason })
      } else out.change.deltas.push({ capability, file: d.file, text: r.text })
    }
    for (const other of others) {
      const abs = join(root, CHANGES_DIR, other, 'specs', capability, 'spec.md')
      const r = readSource(abs)
      if (r.absent) continue
      if (r.text === undefined) {
        out.others.push({ change: other, capability, text: null })
        out.unread.push({ file: rel(resolve(abs)), reason: r.reason })
      } else out.others.push({ change: other, capability, text: r.text })
    }
  }
  return out
}

/** The journeys block of a check that did not run. */
function notCheckedBlock(reason, { silent = false } = {}) {
  return {
    checked: false,
    reason,
    present: false,
    count: 0,
    cites: 0,
    uncited: 0,
    rows: [],
    touched: [],
    malformed: [],
    unread: [],
    lines: silent ? [] : [`JOURNEYS NOT CHECKED: ${reason}`]
  }
}

/** Whether a change directory sits under `openspec/changes/archive/`. */
function underArchive(root, dir) {
  const p = posix(relative(resolve(root), resolve(dir)))
  return p === ARCHIVE_PREFIX.slice(0, -1) || p.startsWith(ARCHIVE_PREFIX)
}

/**
 * The journeys block and problems for one active change. Never throws: an error
 * is `checked` false with a reason beginning `the journeys check failed:`, no
 * problem, and the one `JOURNEYS NOT CHECKED:` line (D31).
 */
function journeysFor(root, changeName, dir, specFiles, readJourneys) {
  try {
    const input = readJourneys(root, { name: changeName, dir, specFiles })
    const { block, problems } = checkJourneys(input)
    return { block, problems }
  } catch (err) {
    const message = oneLine(err && err.message ? err.message : err)
    return { block: notCheckedBlock(`the journeys check failed: ${message}`), problems: [] }
  }
}

const JOURNEY_GAP = /^(?:JOURNEYS NOT CHECKED|JOURNEY UNREAD):/

/**
 * The lines of an inspection's journeys block that say the check did not run,
 * or ran without one of its sources: `JOURNEYS NOT CHECKED:` and `JOURNEY
 * UNREAD:`. `interlock validate` prints every line of the block; the readers
 * that print only the verdict (run start, `interlock ready`, the checkpoint
 * card) carry these, so a verdict read from a partial check never looks like a
 * whole one (PR #52 blast radius, B6; D42). Empty for an archived change, whose
 * skipped check says nothing, and for any input with no journeys block.
 *
 * @param {{journeys?: {lines?: unknown}}|null|undefined} inspection
 * @returns {string[]}
 */
export function journeyGaps(inspection) {
  const lines = inspection && inspection.journeys && Array.isArray(inspection.journeys.lines) ? inspection.journeys.lines : []
  return lines.filter(l => typeof l === 'string' && JOURNEY_GAP.test(l))
}

const REQUIRED = ['proposal.md', 'design.md', 'tasks.md']

/**
 * Filesystem readiness of one change.
 * @returns {{
 *   change: string, path: string, exists: boolean, ready: boolean,
 *   present: string[], missing: string[],
 *   tasks: {total: number, done: number, remaining: number, items: Array},
 *   specFiles: string[], problems: string[],
 *   width: {capabilities: number, tasks: number, caps: object, wide: boolean, over: string[]},
 *   wording?: {file: string, line: number, phrase: string|null, reason: string, message: string}[],
 *   archived?: true
 * }}
 *
 * `opts.wording` adds the advisory `wording` entries, which only `interlock
 * validate` prints: every other caller would read and scan each delta spec for a
 * field it never looks at (PR #47 review, M8). Without it there is no `wording` key.
 * `opts.dir` is the repo-relative directory `resolveChange` returned; without it
 * the change is read from `openspec/changes/<changeName>`. `opts.archived` adds
 * `archived: true` to the result, so a reader can say the change came from the
 * archive; an active change's result carries no such key.
 */
export function inspectChange(root = '.', changeName, opts = {}) {
  const dir = join(root, typeof opts.dir === 'string' && opts.dir ? opts.dir : join(CHANGES_DIR, changeName))
  const problems = []
  const fromArchive = opts.archived === true ? { archived: true } : {}
  const lint = opts.wording === true
  const archived = opts.archived === true || underArchive(root, dir)

  if (!existsSync(dir)) {
    return {
      change: changeName,
      path: dir,
      exists: false,
      ready: false,
      present: [],
      missing: [...REQUIRED],
      tasks: { total: 0, done: 0, remaining: 0, items: [], redSection: null },
      specFiles: [],
      width: measureWidth([], 0),
      ...(lint ? { wording: [] } : {}),
      journeys: archived ? notCheckedBlock('the change is archived', { silent: true }) : notCheckedBlock('the change directory does not exist'),
      problems: [`change directory does not exist: ${dir}`],
      ...fromArchive
    }
  }

  const present = []
  const missing = []
  for (const f of REQUIRED) {
    const p = join(dir, f)
    if (existsSync(p) && statSync(p).size > 0) present.push(f)
    else missing.push(f)
  }

  let items = []
  // The leading failing-test section, read from the same bytes as the tasks so
  // the shape of a change and its task list can never disagree about which file
  // they came from. `null` for a change with no tasks.md at all.
  let redSection = null
  if (present.includes('tasks.md')) {
    const markdown = readFileSync(join(dir, 'tasks.md'), 'utf8')
    items = parseTasks(markdown)
    redSection = detectRedSection(markdown)
    if (items.length === 0) problems.push('tasks.md contains no checkbox task lines')
  }

  const specDir = join(dir, 'specs')
  const specFiles = existsSync(specDir) ? walkSpecs(specDir, specDir) : []

  for (const f of missing) problems.push(`missing or empty: ${f}`)

  // The journeys block: an archived change's deltas are already in the living
  // specs, so it is not checked (D27).
  let journeys
  let journeyProblems = []
  if (archived) journeys = notCheckedBlock('the change is archived', { silent: true })
  else {
    const checked = journeysFor(root, changeName, dir, specFiles, typeof opts.readJourneys === 'function' ? opts.readJourneys : readJourneySources)
    journeys = checked.block
    journeyProblems = checked.problems
    problems.push(...journeyProblems)
  }

  const done = items.filter(t => t.done).length
  return {
    change: changeName,
    path: dir,
    exists: true,
    ready: missing.length === 0 && items.length > 0 && journeyProblems.length === 0,
    present,
    missing,
    tasks: { total: items.length, done, remaining: items.length - done, items, redSection },
    specFiles,
    width: measureWidth(specFiles, items.length),
    journeys,
    problems,
    ...(lint ? { wording: lintSpecs(specDir, specFiles) } : {}),
    ...fromArchive
  }
}

/**
 * The wording entries of a change's delta specs, as `lintWording` reports them,
 * under their change-relative path. Advisory, like `width`: it never touches
 * `ready` or `problems`. A spec that cannot be read is one entry saying its
 * wording was not checked, never a silent skip (PR #47 review, M11).
 */
function lintSpecs(specDir, specFiles) {
  const out = []
  for (const f of specFiles) {
    const path = join(specDir, f)
    let text
    try {
      if (!statSync(path).isFile()) throw Object.assign(new Error('not a regular file'), { code: 'not a regular file' })
      text = readFileSync(path, 'utf8')
    } catch (err) {
      const reason = `could not be read (${err && typeof err.code === 'string' ? err.code : 'an error'}); its wording was not checked`
      out.push({ file: `specs/${f}`, line: 0, phrase: null, reason, message: `WORDING: specs/${f} ${reason}` })
      continue
    }
    out.push(...lintWording(`specs/${f}`, text))
  }
  return out
}

/**
 * How wide a change is: its capabilities (`spec.md` files under `specs/`, at any
 * depth, so a stray note is not one) and its tasks, each against the cap
 * `interlock limits` publishes. Advisory: it never touches `ready`.
 */
function measureWidth(specFiles, taskTotal) {
  const capabilities = specFiles.filter(f => f === 'spec.md' || f.endsWith('/spec.md')).length
  const caps = { maxChangeCapabilities: LIMITS.maxChangeCapabilities, maxChangeTasks: LIMITS.maxChangeTasks }
  const over = []
  if (capabilities > caps.maxChangeCapabilities) over.push('capabilities')
  if (taskTotal > caps.maxChangeTasks) over.push('tasks')
  return { capabilities, tasks: taskTotal, caps, wide: over.length > 0, over }
}

function walkSpecs(dir, base) {
  const out = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walkSpecs(p, base))
    // A file or a link to one; a FIFO or a socket named `.md` would hang a reader.
    else if ((entry.isFile() || entry.isSymbolicLink()) && entry.name.endsWith('.md')) out.push(p.slice(base.length + 1))
  }
  return out.sort()
}

export function formatInspection(r) {
  const lines = []
  lines.push(
    r.ready
      ? `READY — ${r.change}: ${r.tasks.remaining} of ${r.tasks.total} task(s) remaining`
      : `NOT READY — ${r.change}`
  )
  if (r.present.length) lines.push(`  present: ${r.present.join(', ')}`)
  if (r.specFiles.length) lines.push(`  specs: ${r.specFiles.length} file(s)`)
  const w = r.width
  if (w && w.wide) {
    if (w.over.includes('capabilities')) {
      lines.push(`CHANGE WIDE: ${w.capabilities} capabilities (max ${w.caps.maxChangeCapabilities})`)
      for (const f of r.specFiles) {
        if (f === 'spec.md' || f.endsWith('/spec.md')) lines.push(`  capability: ${f.slice(0, -'spec.md'.length).replace(/\/$/, '') || '.'}`)
      }
    }
    if (w.over.includes('tasks')) lines.push(`CHANGE WIDE: ${w.tasks} tasks (max ${w.caps.maxChangeTasks})`)
  }
  for (const p of r.problems) lines.push(`  problem: ${p}`)
  for (const l of r.journeys?.lines || []) lines.push(l)
  for (const h of r.wording || []) lines.push(h.message)
  return lines.join('\n') + '\n'
}
