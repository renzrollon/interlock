// The pure manifest reader behind the `diff.dependencies` signal.
//
// It holds no I/O and reaches for no other module: the path rules, three line-level
// parsers (npm, pip, go), the added-names comparison, and the rule for what a design
// counts as declaring. Change `declare-new-dependencies-in-the-design`, design 1 and 3.

// Path rules, compared with exact case as the package managers read these files.
const READ_NAMES = Object.freeze({ 'package.json': 'npm', 'go.mod': 'go' })

const UNREAD_NAMES = Object.freeze({
  'Cargo.toml': 'cargo',
  'pyproject.toml': 'pyproject',
  'setup.py': 'setuptools',
  'setup.cfg': 'setuptools',
  'pom.xml': 'maven',
  'build.gradle': 'gradle',
  'build.gradle.kts': 'gradle',
  Gemfile: 'ruby',
  'composer.json': 'composer',
  Pipfile: 'pipenv'
})

const LOCKFILES = new Set([
  'package-lock.json',
  'npm-shrinkwrap.json',
  'yarn.lock',
  'pnpm-lock.yaml',
  'bun.lock',
  'bun.lockb',
  'go.sum',
  'Cargo.lock',
  'poetry.lock',
  'uv.lock',
  'Pipfile.lock',
  'Gemfile.lock',
  'composer.lock'
])

const VENDORED_SEGMENTS = new Set(['node_modules', 'vendor'])

/** Which dependency file a path is, by the path alone. */
export function classifyDependencyPath(path) {
  if (typeof path !== 'string' || path === '') return null
  const segments = path.split('/')
  const base = segments[segments.length - 1]
  const parent = segments.length > 1 ? segments[segments.length - 2] : ''

  let found = null
  if (Object.prototype.hasOwnProperty.call(READ_NAMES, base)) {
    found = { kind: 'manifest', format: READ_NAMES[base] }
  } else if (
    base.endsWith('.txt') &&
    (base.startsWith('requirements') || base.endsWith('requirements.txt') || parent === 'requirements')
  ) {
    found = { kind: 'manifest', format: 'pip' }
  } else if (Object.prototype.hasOwnProperty.call(UNREAD_NAMES, base)) {
    found = { kind: 'unread', format: UNREAD_NAMES[base] }
  } else if (LOCKFILES.has(base)) {
    found = { kind: 'lockfile' }
  }
  if (!found) return null
  if (segments.slice(0, -1).some(s => VENDORED_SEGMENTS.has(s))) return { kind: 'vendored' }
  return found
}

/**
 * Whether a local entry's target runs through a `node_modules` or `vendor`
 * directory: `file:vendor/wrapper`, `link:../node_modules/x`, `-e ./vendor/pkg`.
 * The manifest there is vendored, so this signal never reads what it adds, and a
 * local entry pointing at it settles nothing (review finding M11, owner's call).
 */
export function pointsIntoVendored(spec) {
  const target = String(spec ?? '').replace(/^(?:file|link|portal):/, '')
  return target.split(/[\\/]/).some(s => VENDORED_SEGMENTS.has(s))
}

// --- parsers -------------------------------------------------------------------------------

const NPM_SECTIONS = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
const NPM_EXACT = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
const NPM_LOCAL = /^(?:workspace|file|link|portal):/

function parseNpm(text) {
  let doc
  try {
    doc = JSON.parse(text)
  } catch (error) {
    return { ok: false, reason: `not valid JSON: ${error && error.message ? error.message : 'parse error'}` }
  }
  if (doc === null || typeof doc !== 'object' || Array.isArray(doc)) {
    return { ok: false, reason: 'the top level is not a JSON object' }
  }
  const entries = []
  for (const section of NPM_SECTIONS) {
    const block = doc[section]
    if (block === undefined || block === null) continue
    if (typeof block !== 'object' || Array.isArray(block)) {
      return { ok: false, reason: `"${section}" is not an object` }
    }
    for (const [name, value] of Object.entries(block)) {
      const spec = typeof value === 'string' ? value : String(value)
      entries.push({
        name,
        spec,
        exact: NPM_EXACT.test(spec),
        local: NPM_LOCAL.test(spec),
        indirect: false
      })
    }
  }
  return { ok: true, entries }
}

/** The name as the package index folds it: lower case, each run of - _ . one -. */
function foldPipName(name) {
  return String(name).toLowerCase().replace(/[-_.]+/g, '-')
}

const PIP_NAME_LIKE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const PIP_PATH_LIKE = /^(?:\.{1,2}\/|\/|~|[A-Za-z]:[\\/]|file:)/
const PIP_ARCHIVE = /\.(?:whl|zip|tar\.gz|tgz|tar\.bz2)$/i
// `==`, `===`, `!=`, `~=`, `<`, `<=`, `>`, `>=`, `(` or `@`.
const PIP_SPEC_START = /^(?:[=!~]=|[<>(@])/

/** Whether the `# via` items name only packages and no `-r` or `-c` file. */
function viaIsIndirect(items) {
  if (items.length === 0) return false
  return items.every(item => PIP_NAME_LIKE.test(item))
}

const isSpace = ch => ch !== undefined && ch.trim() === ''

/**
 * The index of the first `token` at the start of `line` or after whitespace, or -1.
 *
 * The pip reader finds its comment and option boundaries with this scan, not
 * with a `\s+X.*$` pattern. The head side of a diff is the pull request's own
 * text. Such a pattern retries from every position in a whitespace run and
 * rescans to the end each time, so one long line took quadratic time. The byte
 * cap bounds the size of a line but not that time. This scan is linear.
 */
function tokenAfterSpace(line, token) {
  for (let at = line.indexOf(token); at !== -1; at = line.indexOf(token, at + 1)) {
    if (at === 0 || isSpace(line[at - 1])) return at
  }
  return -1
}

/** The items of a `via` annotation body: `''` for a bare `via`, `null` when the body is not one. */
function viaBody(body) {
  if (!body.startsWith('via')) return null
  if (body.length === 3) return ''
  return isSpace(body[3]) ? body.slice(3).trim() : null
}

function parsePip(text) {
  // Join a trailing backslash with the next line. Each physical line is tested
  // on its own, so a long run of continued lines costs linear time, not a
  // rescan of everything joined so far.
  const logical = []
  let pending = null
  for (const raw of String(text).split('\n')) {
    const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw
    const body = line.trimEnd()
    if (body.endsWith('\\')) {
      const part = body.slice(0, -1)
      pending = pending === null ? part : `${pending} ${part}`
    } else {
      logical.push(pending === null ? line : `${pending} ${line}`)
      pending = null
    }
  }
  if (pending !== null) logical.push(pending)

  const entries = []
  let last = null // { entry, via: string[], open: boolean }
  const close = () => {
    if (last) last.entry.indirect = viaIsIndirect(last.via)
    last = null
  }

  for (let i = 0; i < logical.length; i++) {
    const trimmed = logical[i].trim()
    if (trimmed === '') {
      close()
      continue
    }
    if (trimmed.startsWith('#')) {
      if (!last) continue
      const body = trimmed.replace(/^#+/, '').trim()
      const via = viaBody(body)
      if (via !== null) {
        last.open = true
        if (via) last.via.push(...via.split(',').map(s => s.trim()).filter(Boolean))
      } else if (last.open && body !== '') {
        last.via.push(...body.split(',').map(s => s.trim()).filter(Boolean))
      }
      continue
    }
    close()

    // A trailing comment, read for a `via` annotation, then removed.
    let line = trimmed
    let inlineVia = null
    const hash = tokenAfterSpace(line, '#')
    if (hash !== -1) {
      const via = viaBody(line.slice(hash + 1).trim())
      line = line.slice(0, hash).trim()
      if (via) inlineVia = via.split(',').map(s => s.trim()).filter(Boolean)
    }
    if (line === '') continue

    let entry
    if (/^(?:-e|--editable)(?:\s|=|$)/.test(line)) {
      const target = line.replace(/^(?:-e|--editable)[\s=]*/, '').trim()
      // Local only when the target is a path. A URL or VCS target is fetched
      // from elsewhere, so it reads as the URL line below does (review M1).
      const local = target === '.' || PIP_PATH_LIKE.test(target)
      entry = { name: target, spec: target, exact: false, local, indirect: false }
    } else if (line.startsWith('-')) {
      continue
    } else {
      // Per-requirement options (whitespace, then --) go before the line is parsed.
      const option = tokenAfterSpace(line, '--')
      if (option > 0) line = line.slice(0, option).trim()
      if (PIP_PATH_LIKE.test(line) || (PIP_ARCHIVE.test(line) && !line.includes('=='))) {
        entry = { name: line, spec: line, exact: false, local: true, indirect: false }
      } else if (/^[A-Za-z][A-Za-z0-9+.-]*:\/\//.test(line)) {
        entry = { name: line, spec: line, exact: false, local: false, indirect: false }
      } else {
        // The name, an optional [extras] group, then the specifier up to a `;` marker.
        const name = /^[A-Za-z0-9][A-Za-z0-9._-]*/.exec(line)
        if (!name) return { ok: false, reason: `line ${i + 1} is not a requirement` }
        let rest = line.slice(name[0].length).trimStart()
        if (rest.startsWith('[')) {
          const extras = rest.indexOf(']')
          if (extras !== -1) rest = rest.slice(extras + 1).trimStart()
        }
        const marker = rest.indexOf(';')
        const spec = (marker === -1 ? rest : rest.slice(0, marker)).trim()
        // A specifier opens with a comparison, the old parenthesised form or a
        // direct reference. Anything else is prose, not a requirement (review M9).
        if (spec !== '' && !PIP_SPEC_START.test(spec)) {
          return { ok: false, reason: `line ${i + 1} is not a requirement` }
        }
        const exact = /^===?\s*[^\s,*;]+$/.test(spec) && !spec.includes('*')
        entry = { name: foldPipName(name[0]), spec, exact, local: false, indirect: false }
      }
    }
    entries.push(entry)
    last = { entry, via: inlineVia ? [...inlineVia] : [], open: inlineVia !== null }
  }
  close()
  return { ok: true, entries }
}

// Anchored at the start, so a line with an inner CR after `//` costs one pass, not
// one per slash (measured 0 ms on 100k slashes; review M2 asked).
const GO_BLOCK = /^(require|replace|exclude|retract|module|go|toolchain|godebug|tool|ignore)\s*\(\s*(?:\/\/.*)?$/

// The go.mod text is the pull request's own. A `\/\/.*$` or `^require\s+(.+)$`
// pattern retries from every slash or every space when an inner CR stops `.`,
// so one long line took quadratic time (review M2: 3.2 s on 100k slashes).
// These reads find the comment and the keyword with `indexOf` and a scan.
function parseGo(text) {
  const entries = []
  let block = null
  for (const raw of String(text).split('\n')) {
    const line = raw.replace(/\r$/, '').trim()
    if (line === '' || line.startsWith('//')) continue
    if (block !== null) {
      if (line.startsWith(')')) {
        block = null
        continue
      }
      if (block === 'require') pushGo(entries, line)
      continue
    }
    const open = GO_BLOCK.exec(line)
    if (open) {
      block = open[1]
      continue
    }
    if (line.startsWith('require') && isSpace(line[7])) pushGo(entries, line.slice(7))
  }
  return { ok: true, entries }
}

const WORD_CHAR = /[A-Za-z0-9_]/

/** Whether a `//` at or after `from` opens `indirect` as a whole word, as `\/\/\s*indirect\b` read it. */
function goIndirect(line, from) {
  for (let at = from; at !== -1; at = line.indexOf('//', at + 1)) {
    let i = at + 2
    while (i < line.length && isSpace(line[i])) i++
    if (line.startsWith('indirect', i) && !(i + 8 < line.length && WORD_CHAR.test(line[i + 8]))) return true
  }
  return false
}

function pushGo(entries, line) {
  const comment = line.indexOf('//')
  const indirect = comment !== -1 && goIndirect(line, comment)
  const parts = (comment === -1 ? line : line.slice(0, comment)).trim().split(/\s+/)
  if (parts.length < 2 || parts[0] === '') return
  entries.push({ name: parts[0], spec: parts[1], exact: true, local: false, indirect })
}

/** Read one manifest's text: `{ ok, entries }` or `{ ok: false, reason }`. */
export function parseManifest(format, text) {
  if (typeof text !== 'string') return { ok: false, reason: 'no text to read' }
  if (format === 'npm') return parseNpm(text)
  if (format === 'pip') return parsePip(text)
  if (format === 'go') return parseGo(text)
  return { ok: false, reason: `no reader for the format ${JSON.stringify(format)}` }
}

/** The head entries whose name the base side holds in no section. */
export function addedNames(format, baseText, headText) {
  let held = new Set()
  if (baseText !== null && baseText !== undefined) {
    const base = parseManifest(format, baseText)
    if (!base.ok) return { ok: false, reason: base.reason, side: 'base' }
    held = new Set(base.entries.map(e => e.name))
  }
  const head = parseManifest(format, headText)
  if (!head.ok) return { ok: false, reason: head.reason, side: 'head' }
  const seen = new Set()
  const added = []
  for (const entry of head.entries) {
    if (held.has(entry.name) || seen.has(entry.name)) continue
    seen.add(entry.name)
    added.push(entry)
  }
  return { ok: true, added }
}

// --- the design's declaration ----------------------------------------------------------------

// A name stands as a whole token when the character before it is none of
// `BEFORE_BLOCKED` and the one after it none of `AFTER_BLOCKED` (D19). The two
// sets differ only in `@`, so `left-pad@1.3.0` declares `left-pad`.
const BEFORE_BLOCKED = /[A-Za-z0-9@/._-]/
const AFTER_BLOCKED = /[A-Za-z0-9/._-]/
const PIP_TOKEN = /[A-Za-z0-9][A-Za-z0-9._-]*/g

const code = ch => ch.charCodeAt(0)
const [C0, C9, CA, CZ, Ca, Cz] = ['0', '9', 'A', 'Z', 'a', 'z'].map(code)
const isDigitAt = (s, i) => {
  const c = s.charCodeAt(i)
  return c >= C0 && c <= C9
}
const isAlnumAt = (s, i) => {
  const c = s.charCodeAt(i)
  return (c >= C0 && c <= C9) || (c >= CA && c <= CZ) || (c >= Ca && c <= Cz)
}
/** In `[A-Za-z0-9@/._-]`, the run a name of npm or go is read from. */
const isRunAt = (s, i) => isAlnumAt(s, i) || '@/._-'.includes(s[i] ?? 'x')

/**
 * The version tokens of `line` from `from` on, as the pattern
 * `(?<![A-Za-z0-9.])[v=]*\d+(?:\.\d+)+(?:[-+][0-9A-Za-z][0-9A-Za-z.+-]*)?` read
 * them with `from` as the start of the text, each with a trailing run of `.`, `+`
 * and `-` trimmed. A hand scan, because the design is the pull request's own
 * text: that pattern retried from every `=` of a long run (round-1 F-745e134b:
 * 4.5 s on 100k), and the trim's `[.+-]+$` from every dot (review M3: 3.1 s on
 * 100k). Each character is read a bounded number of times.
 */
function versionsAfter(line, from = 0) {
  const out = []
  const n = line.length
  let i = from
  while (i < n) {
    // The lookbehind: not after a letter, a digit or a dot.
    if (i > from && (isAlnumAt(line, i - 1) || line[i - 1] === '.')) {
      i++
      continue
    }
    let j = i
    while (j < n && (line[j] === 'v' || line[j] === '=')) j++
    let k = j
    while (k < n && isDigitAt(line, k)) k++
    // No digits: every start inside the v/= run fails the same way.
    if (k === j) {
      i = j > i ? j : i + 1
      continue
    }
    let p = k
    while (p + 1 < n && line[p] === '.' && isDigitAt(line, p + 1)) {
      p += 2
      while (p < n && isDigitAt(line, p)) p++
    }
    // One part only: no start before k can do better.
    if (p === k) {
      i = k
      continue
    }
    if (p + 1 < n && (line[p] === '-' || line[p] === '+') && isAlnumAt(line, p + 1)) {
      p += 2
      while (p < n && (isAlnumAt(line, p) || '.+-'.includes(line[p]))) p++
    }
    let e = p
    while (e > i && '.+-'.includes(line[e - 1])) e--
    out.push(line.slice(i, e))
    i = p
  }
  return out
}

/** Whether a name can be looked up as one run: every character in the run set, `@` only first. */
const isRunName = name => {
  for (let i = 0; i < name.length; i++) {
    if (!isRunAt(name, i) || (i > 0 && name[i] === '@')) return false
  }
  return true
}

/**
 * The first place on each line where `name` stands as a whole token, for a name
 * the run index cannot hold (a character outside the run set, or an `@` after
 * the first). Every occurrence on a line is found once by a KMP scan, so a name
 * that overlaps itself costs the line's length, not its length times the
 * name's (review M10: 6.7 s for a 100k name before).
 */
function scanName(lines, name) {
  const L = name.length
  const back = new Array(L).fill(0)
  for (let i = 1, j = 0; i < L; i++) {
    while (j > 0 && name[i] !== name[j]) j = back[j - 1]
    if (name[i] === name[j]) j++
    back[i] = j
  }
  const hits = []
  for (let l = 0; l < lines.length; l++) {
    const line = lines[l]
    for (let i = 0, j = 0; i < line.length; i++) {
      while (j > 0 && line[i] !== name[j]) j = back[j - 1]
      if (line[i] === name[j]) j++
      if (j < L) continue
      const at = i - L + 1
      const end = i + 1
      const before = at > 0 ? line[at - 1] : ''
      const after = end < line.length ? line[end] : ''
      if (!(before && BEFORE_BLOCKED.test(before)) && !(after && AFTER_BLOCKED.test(after))) {
        hits.push({ line: l, end })
        break
      }
      j = back[j - 1]
    }
  }
  return hits
}

/**
 * A design read once for one format, so each added name costs a lookup, not a
 * pass over the whole design (review M4: 2,000 names against 283 KB took 6.8 s).
 * Each line is cut once into its whole tokens: for `pip` the tokens `[A-Za-z0-9][A-Za-z0-9._-]*`
 * that pass the D19 boundary, keyed by their fold; for any other format each run
 * of `[A-Za-z0-9@/._-]`, keyed by its text up to the first `@` after its first
 * character, which is exactly where a name of that shape can stand whole. The
 * first token of each key on each line is kept, as the line scan found it.
 * `declaredAt(name)` gives the same list the single-name `declaredAt` does.
 */
export function indexDesign(designText, format) {
  const lines = typeof designText === 'string' ? designText.split('\n') : []
  const first = new Map()
  for (let l = 0; l < lines.length; l++) {
    const line = lines[l]
    const seen = new Set()
    const keep = (key, end) => {
      if (seen.has(key)) return
      seen.add(key)
      if (!first.has(key)) first.set(key, [])
      first.get(key).push({ line: l, end })
    }
    if (format === 'pip') {
      for (const m of line.matchAll(PIP_TOKEN)) {
        const before = m.index > 0 ? line[m.index - 1] : ''
        const end = m.index + m[0].length
        const after = end < line.length ? line[end] : ''
        if (before && BEFORE_BLOCKED.test(before)) continue
        if (after && AFTER_BLOCKED.test(after)) continue
        keep(foldPipName(m[0]), end)
      }
      continue
    }
    for (let i = 0; i < line.length; ) {
      if (!isRunAt(line, i)) {
        i++
        continue
      }
      const start = i
      let at = -1
      for (i++; i < line.length && isRunAt(line, i); i++) if (at === -1 && line[i] === '@') at = i
      const end = at === -1 ? i : at
      keep(line.slice(start, end), end)
    }
  }
  const versions = new Map()
  const versionsOf = ({ line, end }) => {
    const key = `${line}:${end}`
    if (!versions.has(key)) versions.set(key, versionsAfter(lines[line], end))
    return versions.get(key)
  }
  return {
    /** The versions the design names for `name`, on the lines that mention it as a whole token. */
    declaredAt(name) {
      if (typeof name !== 'string' || name === '' || !lines.length) return []
      let hits
      if (format === 'pip') hits = first.get(foldPipName(name)) || []
      else if (isRunName(name)) hits = first.get(name) || []
      else hits = scanName(lines, name)
      return hits.flatMap(versionsOf)
    }
  }
}

/** The versions the design names for `name`, on the lines that mention it as a whole token. */
export function declaredAt(designText, format, name) {
  if (typeof designText !== 'string' || typeof name !== 'string' || name === '') return []
  return indexDesign(designText, format).declaredAt(name)
}

const bare = v => String(v).replace(/^[v=]+/, '')

/** Whether two version strings are equal once a leading v and leading = signs are dropped. */
export function sameVersion(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  return bare(a) === bare(b)
}
