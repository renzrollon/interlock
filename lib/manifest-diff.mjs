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
      entry = { name: target, spec: target, exact: false, local: true, indirect: false }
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

const GO_BLOCK = /^(require|replace|exclude|retract|module|go|toolchain|godebug|tool|ignore)\s*\(\s*(?:\/\/.*)?$/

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
    const single = /^require\s+(.+)$/.exec(line)
    if (single) pushGo(entries, single[1])
  }
  return { ok: true, entries }
}

function pushGo(entries, line) {
  const indirect = /\/\/\s*indirect\b/.test(line)
  const parts = line.replace(/\/\/.*$/, '').trim().split(/\s+/)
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

const BEFORE_BLOCKED = /[A-Za-z0-9@/._-]/
const AFTER_BLOCKED = /[A-Za-z0-9/._-]/
const VERSION_TOKEN = /(?<![A-Za-z0-9.])[v=]*\d+(?:\.\d+)+(?:[-+][0-9A-Za-z][0-9A-Za-z.+-]*)?/g

function versionsAfter(text) {
  const out = []
  for (const m of text.matchAll(VERSION_TOKEN)) out.push(m[0].replace(/[.+-]+$/, ''))
  return out
}

/** Where on `line` the name first stands as a whole token, as the end index, or -1. */
function matchEnd(line, format, name) {
  if (format === 'pip') {
    const want = foldPipName(name)
    for (const m of line.matchAll(/[A-Za-z0-9][A-Za-z0-9._-]*/g)) {
      const before = m.index > 0 ? line[m.index - 1] : ''
      const end = m.index + m[0].length
      const after = end < line.length ? line[end] : ''
      if (before && BEFORE_BLOCKED.test(before)) continue
      if (after && AFTER_BLOCKED.test(after)) continue
      if (foldPipName(m[0]) === want) return end
    }
    return -1
  }
  let from = 0
  for (;;) {
    const at = line.indexOf(name, from)
    if (at === -1) return -1
    const end = at + name.length
    const before = at > 0 ? line[at - 1] : ''
    const after = end < line.length ? line[end] : ''
    if (!(before && BEFORE_BLOCKED.test(before)) && !(after && AFTER_BLOCKED.test(after))) return end
    from = at + 1
  }
}

/** The versions the design names for `name`, on the lines that mention it as a whole token. */
export function declaredAt(designText, format, name) {
  if (typeof designText !== 'string' || typeof name !== 'string' || name === '') return []
  const out = []
  for (const line of designText.split('\n')) {
    const end = matchEnd(line, format, name)
    if (end === -1) continue
    out.push(...versionsAfter(line.slice(end)))
  }
  return out
}

const bare = v => String(v).replace(/^[v=]+/, '')

/** Whether two version strings are equal once a leading v and leading = signs are dropped. */
export function sameVersion(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  return bare(a) === bare(b)
}
