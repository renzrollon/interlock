// The pure reader behind the `diff.tests` merge signal (change flag-weakened-tests-at-merge,
// design §3). Text goes in and facts come out: this module imports nothing, reads no file and
// runs no command. The gather in lib/merge-evidence.mjs hands it one unified diff of the
// judged test paths (PINNED_DIFF plus -M), and the reader in lib/merge-confidence.mjs judges
// the facts it returns.

// --- the marker table (design §3, D5) ----------------------------------------------------------
//
// Each form is tied to a test call. A bare `skip:` is not a marker: `spendClose({ skip: [2] })`
// in e55ed29 is the false positive it would produce.

const TEST_CALLS = '(?:it|test|describe|suite|context|specify|bench)'
const MEMBER_CHAIN = '(?:\\.[A-Za-z_$][\\w$]*)*'
const NOT_AFTER_NAME = '(?<![\\w$.])'

const JS_FORMS = Object.freeze([
  // it.skip( · describe.only( · test.describe.skip( · test.fixme( · it.todo(
  {
    pattern: new RegExp(`${NOT_AFTER_NAME}${TEST_CALLS}${MEMBER_CHAIN}\\.(skip|todo|only|fixme)\\s*\\(`, 'g'),
    name: m => `.${m[1]}(`
  },
  // xit( · xdescribe( · xtest( · xcontext( · xspecify(
  {
    pattern: new RegExp(`${NOT_AFTER_NAME}(xit|xdescribe|xtest|xcontext|xspecify)\\s*\\(`, 'g'),
    name: m => `${m[1]}(`
  },
  // t.skip( · t.todo(
  {
    pattern: new RegExp(`${NOT_AFTER_NAME}t\\.(skip|todo)\\s*\\(`, 'g'),
    name: m => `t.${m[1]}(`
  },
  // test('…', { skip: … }, …): an option key on a line that opens a test call
  {
    pattern: new RegExp(`${NOT_AFTER_NAME}${TEST_CALLS}${MEMBER_CHAIN}\\s*\\(.*?[{,]\\s*(skip|todo|only)\\s*:`, 'g'),
    name: m => `${m[1]}:`
  }
])

const PY_FORMS = Object.freeze([
  { pattern: /@pytest\.mark\.(skipif|skip|xfail)\b/g, name: m => `@pytest.mark.${m[1]}` },
  { pattern: /(?<![\w.])pytest\.(skip|xfail)\s*\(/g, name: m => `pytest.${m[1]}(` },
  { pattern: /@unittest\.(skipIf|skipUnless|skip|expectedFailure)\b/g, name: m => `@unittest.${m[1]}` },
  { pattern: /(?<![\w.])self\.skipTest\s*\(/g, name: () => 'self.skipTest(' }
])

/**
 * The skip and focus forms by table, each with the file extensions it covers. The runners are the
 * ones this repository names: node:test, vitest, jest, mocha, playwright and cypress for `js`;
 * pytest and unittest for `py`. An extension no table holds reads no marker.
 */
export const MARKER_TABLE = Object.freeze({
  js: Object.freeze({
    extensions: Object.freeze(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts']),
    forms: JS_FORMS
  }),
  py: Object.freeze({
    extensions: Object.freeze(['.py']),
    forms: PY_FORMS
  })
})

/** The marker table key for a path's extension: `'js'`, `'py'` or `null`. */
export function markerTableOf(path) {
  const ext = extensionOf(path)
  if (!ext) return null
  for (const [key, table] of Object.entries(MARKER_TABLE)) {
    if (table.extensions.includes(ext)) return key
  }
  return null
}

/** The lower-cased extension of a path's last segment, with its dot, or `''`. */
export function extensionOf(path) {
  const name = String(path || '').slice(String(path || '').lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : ''
}

/** The markers one line holds under one table (`'js'`, `'py'`), each named once, in form order. */
export function markersIn(line, table) {
  const entry = typeof table === 'string' ? MARKER_TABLE[table] : null
  if (!entry || typeof line !== 'string') return []
  const found = []
  for (const form of entry.forms) {
    form.pattern.lastIndex = 0
    for (const m of line.matchAll(form.pattern)) {
      const name = form.name(m)
      if (!found.includes(name)) found.push(name)
    }
  }
  return found
}

// --- fixture paths (design §3, D3, D32) --------------------------------------------------------

const FIXTURE_SEGMENTS = new Set(['fixtures', '__mocks__', '__snapshots__'])

/**
 * True for a fixture, mock or recorded snapshot: a `fixtures`, `__mocks__` or `__snapshots__`
 * directory segment, or a `.snap` or `.snapshot` extension. Such a file is counted, never judged.
 */
export function isFixturePath(path) {
  const segments = String(path || '').split('/')
  const name = segments[segments.length - 1]
  if (segments.slice(0, -1).some(s => FIXTURE_SEGMENTS.has(s))) return true
  return /\.(snap|snapshot)$/.test(name)
}

// --- the unified diff (design §3, D20, D21, D33) -----------------------------------------------

const C_ESCAPES = { a: 7, b: 8, t: 9, n: 10, v: 11, f: 12, r: 13, '"': 34, '\\': 92 }

/**
 * Read one C-quoted string from the start of `text` (git quotes control characters, `"` and `\`
 * even with core.quotePath=false). Returns `{ value, rest }`, or null when it is not one.
 */
function readQuoted(text) {
  if (!text.startsWith('"')) return null
  const bytes = []
  const encoder = new TextEncoder()
  let i = 1
  while (i < text.length) {
    const ch = text[i]
    if (ch === '"') {
      return { value: new TextDecoder().decode(new Uint8Array(bytes)), rest: text.slice(i + 1) }
    }
    if (ch === '\\') {
      const next = text[i + 1]
      if (next === undefined) return null
      if (/[0-7]/.test(next)) {
        const octal = text.slice(i + 1, i + 4)
        if (!/^[0-7]{3}$/.test(octal)) return null
        bytes.push(parseInt(octal, 8))
        i += 4
        continue
      }
      if (!(next in C_ESCAPES)) return null
      bytes.push(C_ESCAPES[next])
      i += 2
      continue
    }
    const cp = text.codePointAt(i)
    const s = String.fromCodePoint(cp)
    bytes.push(...encoder.encode(s))
    i += s.length
  }
  return null
}

/** A whole header value: C-quoted read whole, else taken as it stands. */
function unquoteWhole(text) {
  if (text.startsWith('"')) {
    const q = readQuoted(text)
    return q && q.rest === '' ? q.value : null
  }
  return text
}

/** A `---` / `+++` side: `/dev/null` is no side; git's trailing tab is dropped; the prefix is cut. */
function readSide(text, prefix) {
  let value = text.endsWith('\t') ? text.slice(0, -1) : text
  if (value === '/dev/null') return { none: true }
  value = unquoteWhole(value)
  if (value === null || !value.startsWith(prefix)) return null
  return { path: value.slice(prefix.length) }
}

/** The `diff --git` line split symmetrically: `a/X b/X` with both halves equal, quoted or not. */
function symmetricSplit(rest) {
  if (rest.startsWith('"')) {
    const a = readQuoted(rest)
    if (!a || !a.rest.startsWith(' ')) return null
    const b = unquoteWhole(a.rest.slice(1))
    if (b === null || !a.value.startsWith('a/') || !b.startsWith('b/')) return null
    return a.value.slice(2) === b.slice(2) ? a.value.slice(2) : null
  }
  const n = (rest.length - 5) / 2
  if (!Number.isInteger(n) || n < 1 || !rest.startsWith('a/')) return null
  const left = rest.slice(2, 2 + n)
  if (rest.slice(2 + n, 5 + n) !== ' b/' || rest.slice(5 + n) !== left) return null
  return left
}

/** A best guess at a header no form could read, so the reader can still name the file. */
function guessPath(rest) {
  const at = rest.lastIndexOf(' b/')
  if (rest.startsWith('a/') && at > 0) return rest.slice(at + 3)
  return rest
}

function cut(line, lineChars) {
  return Number.isInteger(lineChars) && lineChars > 0 && line.length > lineChars ? `${line.slice(0, lineChars)}…` : line
}

// Header lines naming the two sides of a move.
const RENAME_FROM = /^rename from /
const RENAME_TO = /^rename to /

/** Split the diff into sections, one per `diff --git` header. */
function sectionsOf(text) {
  const lines = String(text || '').split('\n')
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  const sections = []
  let current = null
  for (const line of lines) {
    if (line.startsWith('diff --git ')) {
      current = { header: line.slice('diff --git '.length), lines: [] }
      sections.push(current)
    } else if (current) {
      current.lines.push(line)
    }
  }
  return sections
}

/**
 * Parse a unified diff of test paths (PINNED_DIFF plus -M) into facts per file.
 *
 * @param {string} text the diff
 * @param {{ maxListed: number, lineChars: number }} bounds the removed-lines listing bound, shared
 *   across files in diff (path) order, and the width each listed line is cut at
 * @returns {{ files: object[], listed: number, unlisted: number }} every count stays whole; only
 *   the listed line texts are bounded
 */
export function parseTestDiff(text, { maxListed = 0, lineChars = 0 } = {}) {
  const files = []
  let listed = 0
  let unlisted = 0
  for (const section of sectionsOf(text)) {
    let state = 'modified'
    let binary = false
    let renameFrom = null
    let renameTo = null
    let minus = null
    let plus = null
    let inHunk = false
    const addedLines = []
    const removedAll = []
    for (const line of section.lines) {
      if (!inHunk) {
        if (line.startsWith('@@')) { inHunk = true; continue }
        if (line.startsWith('new file mode')) state = 'added'
        else if (line.startsWith('deleted file mode')) state = 'deleted'
        else if (RENAME_FROM.test(line)) renameFrom = unquoteWhole(line.replace(RENAME_FROM, ''))
        else if (RENAME_TO.test(line)) renameTo = unquoteWhole(line.replace(RENAME_TO, ''))
        else if (line.startsWith('--- ')) minus = readSide(line.slice(4), 'a/')
        else if (line.startsWith('+++ ')) plus = readSide(line.slice(4), 'b/')
        else if (line.startsWith('Binary files ') || line === 'GIT binary patch') binary = true
        continue
      }
      if (line.startsWith('@@')) continue
      if (line.startsWith('+')) addedLines.push(line.slice(1))
      else if (line.startsWith('-')) removedAll.push(line.slice(1))
    }

    let path = null
    let from = null
    let unread = null
    if (renameFrom !== null && renameTo !== null) {
      state = 'renamed'
      from = renameFrom
      path = renameTo
    } else if (minus && plus && (minus.path || plus.path)) {
      if (minus.none) path = plus.path
      else if (plus.none) path = minus.path
      else path = plus.path
    } else {
      path = symmetricSplit(section.header)
    }
    if (path === null || path === undefined) {
      path = guessPath(section.header)
      unread = 'its diff header names no path that rename lines, ---/+++ lines or a symmetric diff --git line yield'
    }

    if (binary) {
      addedLines.length = 0
      removedAll.length = 0
    }
    const removedLines = []
    for (const line of removedAll) {
      if (listed < maxListed) {
        removedLines.push(cut(line, lineChars))
        listed += 1
      } else {
        unlisted += 1
      }
    }
    const markerTable = markerTableOf(path)
    const markers = []
    if (state !== 'added' && !unread) {
      for (const line of addedLines) {
        for (const marker of markersIn(line, markerTable)) markers.push({ marker, text: cut(line, lineChars) })
      }
    }
    files.push({
      path,
      from,
      state,
      binary,
      added: addedLines.length,
      removed: removedAll.length,
      removedLines,
      markers,
      ext: markerTable,
      markerTable,
      unread
    })
  }
  return { files, listed, unlisted }
}
