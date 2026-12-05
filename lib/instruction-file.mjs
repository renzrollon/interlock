// The workflow block a project's instruction file may carry (change
// `offer-a-workflow-block-for-agents-md`, specs `instruction-file/target` and
// `instruction-file/workflow-block`, design §2 to §10).
//
// Everything that decides about or touches the instruction file lives here: the
// block text and its two markers; pure text functions (marker pairs outside fenced
// code, a block's state, adding, replacing and taking out a block, `@` imports);
// the pure target rule over the three candidates; the reads (lstat, inside the root
// through `lib/repo-file.mjs`, a strict UTF-8 decode); the one write (a temporary
// file beside the real path, the original's mode, a re-read, a rename and a sweep);
// and the three entry functions the `interlock agents-md` verbs call.
//
// The entry functions never throw. Each returns one object holding root, target,
// reach, state, found, written, errors, version and lines (design §8). Each takes
// the file operations (`ops`) and the block text (`text`) as optional arguments, so
// a test can make one rename fail, change a file between the read and the rename,
// and offer a text over the bound.
//
// One writer at a time is assumed, as `lib/depends.mjs` declares; the re-read
// before the rename narrows the window and does not close it.

import {
  chmodSync,
  lstatSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync
} from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, relative, resolve } from 'node:path'
import { LIMITS } from './limits.mjs'
import { locateRepoFile, within, writeRepoFile } from './repo-file.mjs'
import { AGENTS_MD_MIN_HOST_VERSION } from './host/claude-env.mjs'

// ---------------------------------------------------------------------------
// The block
// ---------------------------------------------------------------------------

export const BEGIN_MARKER = '<!-- BEGIN interlock:workflow -->'
export const END_MARKER = '<!-- END interlock:workflow -->'

/**
 * The whole block, BEGIN line to END line, joined by a bare line feed, with no
 * final line break (design §5). It holds no digit, no emphasis word, no fence and
 * no test command; tests pin it by token and by absence, not by sentence.
 */
export const BLOCK_TEXT = [
  BEGIN_MARKER,
  '## Spec-driven changes',
  '',
  'This repository keeps its specs in OpenSpec and builds planned changes with Interlock.',
  '',
  "- Living specs are in `openspec/specs/`. A change in progress is a folder in `openspec/changes/`. Before you edit code that a change in progress covers, read that change's `proposal.md`, `design.md` and `tasks.md`.",
  '- The `openspec` CLI creates and archives change folders. Do not create, rename or move them by hand.',
  '- To plan a change in Claude Code with the Interlock plugin, run `/interlock:spec`. It writes the change and stops for review. `/interlock:ship` builds a reviewed change. Without the plugin, use the `openspec` CLI.',
  '- If your instructions hand you one task from a `tasks.md`, they come first. Do that task as they say.',
  END_MARKER
].join('\n')

/** The candidates, in candidate order: the two Claude files, then the shared file. */
export const CANDIDATES = Object.freeze(['CLAUDE.md', '.claude/CLAUDE.md', 'AGENTS.md'])
const SHARED = 'AGENTS.md'
const LOCAL = 'CLAUDE.local.md'
const isClaudeName = rel => rel === 'CLAUDE.md' || rel === '.claude/CLAUDE.md'

const TEMP_PREFIX = '.interlock-agents-md-'
const TEMP_SUFFIX = '.tmp'
const WRITE = 'interlock agents-md write'
const REMOVE = 'interlock agents-md remove'

// ---------------------------------------------------------------------------
// One line of display text
// ---------------------------------------------------------------------------

const DISPLAY_BOUND = 200
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g
/** One line of text: control characters and backticks removed, runs of space folded (lib/depends.mjs `clean`). */
const clean = text => String(text ?? '').replace(CONTROL, ' ').replace(/`/g, '').replace(/\s+/g, ' ').trim()
const cut = text => (text.length > DISPLAY_BOUND ? `${text.slice(0, DISPLAY_BOUND - 1).trimEnd()}…` : text)
/** A path or name a repository supplies, made safe to print on one line. */
const show = text => cut(clean(text))
const codeOf = err => (err && typeof err.code === 'string' ? err.code : 'an error')

// ---------------------------------------------------------------------------
// Pure text functions
// ---------------------------------------------------------------------------

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})/
const FENCE_CLOSE = /^ {0,3}(`{3,}|~{3,})[ \t]*$/
const dropCr = line => (line.endsWith('\r') ? line.slice(0, -1) : line)
const trimSpaces = line => line.replace(/^[ \t]+|[ \t]+$/g, '')

/**
 * Walk the lines of `text`, telling each one outside a fenced code block to
 * `visit(line, number)`. Returns the open fence at the end, `{ line }`, or null.
 * A line of three or more backticks or tildes opens a fence that a line of the
 * same character, at least as long, closes.
 */
function walkOutsideFences(text, visit) {
  const lines = text.split('\n')
  // A final line feed ends the last line; it does not start one.
  if (lines.length && lines[lines.length - 1] === '') lines.pop()
  let fence = null
  for (let i = 0; i < lines.length; i++) {
    const line = dropCr(lines[i])
    if (fence) {
      const close = FENCE_CLOSE.exec(line)
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len) fence = null
      continue
    }
    const open = FENCE_OPEN.exec(line)
    if (open && !(open[1][0] === '`' && line.slice(open[0].length).includes('`'))) {
      fence = { ch: open[1][0], len: open[1].length, line: i + 1 }
      continue
    }
    visit(line, i + 1)
  }
  return fence ? { line: fence.line } : null
}

/** The marker lines outside fenced code, in file order, and the fence still open at the end. */
function scanMarkers(text) {
  const markers = []
  const open = walkOutsideFences(text, (line, n) => {
    const bare = trimSpaces(line)
    if (bare === BEGIN_MARKER) markers.push({ kind: 'begin', line: n })
    else if (bare === END_MARKER) markers.push({ kind: 'end', line: n })
  })
  return { markers, open }
}

const interiorOf = blockText => blockText.split('\n').slice(1, -1).map(dropCr)

/**
 * The block state of `text` against `blockText`: `absent`, `current`, `differs`,
 * `broken` or `open-fence`, with the 1-based line numbers design §7 names.
 * @returns {{ state: string, lines: number[] }}
 */
export function blockState(text, blockText = BLOCK_TEXT) {
  const { markers, open } = scanMarkers(String(text ?? ''))
  if (markers.length === 0) return open ? { state: 'open-fence', lines: [open.line] } : { state: 'absent', lines: [] }
  if (markers.length === 2 && markers[0].kind === 'begin' && markers[1].kind === 'end') {
    const [b, e] = [markers[0].line, markers[1].line]
    const inside = String(text).split('\n').slice(b, e - 1).map(dropCr)
    const want = interiorOf(blockText)
    const same = inside.length === want.length && inside.every((line, i) => line === want[i])
    return { state: same ? 'current' : 'differs', lines: [b, e] }
  }
  return { state: 'broken', lines: markers.map(m => m.line) }
}

/** The file's line-break style: that of its first line break, LF when it has none. */
function eolOf(text) {
  const at = text.indexOf('\n')
  return at > 0 && text[at - 1] === '\r' ? '\r\n' : '\n'
}

/**
 * `text` with the block added at the end (one line break first if the last line
 * has none, then exactly one empty line, then the block and one line break; an
 * empty text gets the block alone), or replaced in place when `text` holds one.
 */
export function addBlock(text, blockText = BLOCK_TEXT) {
  const src = String(text ?? '')
  const eol = eolOf(src)
  const st = blockState(src, blockText)
  const blockLines = blockText.split('\n').map(dropCr)
  if (st.state === 'current' || st.state === 'differs') {
    const lines = src.split('\n')
    const [b, e] = st.lines
    const lastFollowed = e - 1 < lines.length - 1
    const segment = blockLines.map((line, i) =>
      eol === '\r\n' && (i < blockLines.length - 1 || lastFollowed) ? `${line}\r` : line
    )
    lines.splice(b - 1, e - b + 1, ...segment)
    return lines.join('\n')
  }
  const block = blockLines.join(eol)
  if (src === '') return `${block}${eol}`
  const ended = src.endsWith('\n') ? src : `${src}${eol}`
  return `${ended}${eol}${block}${eol}`
}

/** `text` without the markers, the lines between them and the one empty line directly before BEGIN. */
export function takeOutBlock(text) {
  const src = String(text ?? '')
  const st = blockState(src)
  if (st.state !== 'current' && st.state !== 'differs') return src
  const lines = src.split('\n')
  const [b, e] = st.lines
  let from = b - 1
  if (from > 0 && dropCr(lines[from - 1]) === '') from -= 1
  const endUnterminated = e - 1 === lines.length - 1
  lines.splice(from, e - from)
  if (endUnterminated) return lines.length ? `${lines.join('\n')}\n` : ''
  return lines.join('\n')
}

/**
 * `line` with each code span replaced by one space. A run of N backticks opens a
 * span that the next run of exactly N backticks closes; a run with no such closer
 * stays as it is (CommonMark). One pass over the line: a backreference regex here
 * backtracks quadratically on a long run of backticks with no closer.
 */
function stripCodeSpans(line) {
  const runs = []
  for (let i = 0; i < line.length; ) {
    if (line[i] !== '`') {
      i++
      continue
    }
    let j = i
    while (j < line.length && line[j] === '`') j++
    runs.push({ start: i, len: j - i })
    i = j
  }
  if (runs.length < 2) return line
  // For each run, the index of the next run of the same length, or -1.
  const next = new Array(runs.length).fill(-1)
  const laterOfLen = new Map()
  for (let k = runs.length - 1; k >= 0; k--) {
    next[k] = laterOfLen.get(runs[k].len) ?? -1
    laterOfLen.set(runs[k].len, k)
  }
  let out = ''
  let at = 0
  for (let k = 0; k < runs.length; ) {
    const close = next[k]
    if (close === -1) {
      k++
      continue
    }
    out += `${line.slice(at, runs[k].start)} `
    at = runs[close].start + runs[close].len
    k = close + 1
  }
  return out + line.slice(at)
}

const TRAILING_PUNCTUATION = new Set(['.', ',', ';', ':', '!', '?', ')', ']'])

/** `token` without the sentence punctuation at its end, by a loop: an end-anchored regex is quadratic on a long run of it. */
function trimTrailingPunctuation(token) {
  let end = token.length
  while (end > 0 && TRAILING_PUNCTUATION.has(token[end - 1])) end--
  return token.slice(0, end)
}

/** The paths of `@` imports outside fenced code and outside code spans, as written, in order. Linear in the text's length. */
export function findImports(text) {
  const found = []
  walkOutsideFences(String(text ?? ''), line => {
    const bare = stripCodeSpans(line)
    for (const m of bare.matchAll(/(?:^|\s)@([^\s`]+)/g)) {
      const path = trimTrailingPunctuation(m[1])
      if (path) found.push(path)
    }
  })
  return found
}

// ---------------------------------------------------------------------------
// The target rule (pure)
// ---------------------------------------------------------------------------

/**
 * Which file the block belongs in (design §3), over a description of the existing
 * candidates, grouped by real path: `[{ name, members, importsShared }]` in
 * candidate order. Returns `{ target, reach, create, unpointed }`: `target` is a
 * group or null, and `create` is true when no candidate exists.
 */
export function decideTarget(groups) {
  const shared = groups.find(g => g.members.includes(SHARED)) ?? null
  const claude = groups.filter(g => g !== shared && g.members.some(isClaudeName))
  if (shared) {
    if (claude.length === 0 || groups.some(g => g.importsShared)) return { target: shared, reach: 'shared', create: false, unpointed: false }
    return { target: claude[0], reach: 'claude-only', create: false, unpointed: true }
  }
  if (claude.length) return { target: claude[0], reach: 'claude-only', create: false, unpointed: false }
  return { target: null, reach: 'shared', create: true, unpointed: false }
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

const FS = { chmodSync, lstatSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync }
const opsOf = overrides => ({ ...FS, ...(overrides && typeof overrides === 'object' ? overrides : {}) })

const BOM = [0xef, 0xbb, 0xbf]
const hasBom = buf => buf.length >= 3 && buf[0] === BOM[0] && buf[1] === BOM[1] && buf[2] === BOM[2]

/** A strict UTF-8 decode with the byte-order mark set aside, or null when the bytes do not decode. */
function decode(buf) {
  const bom = hasBom(buf)
  try {
    const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bom ? buf.subarray(3) : buf)
    return { text, bom }
  } catch {
    return null
  }
}

const encode = (text, bom) => {
  const body = Buffer.from(text, 'utf8')
  return bom ? Buffer.concat([Buffer.from(BOM), body]) : body
}

function pointsAt(abs, ops) {
  try {
    return ops.realpathSync(abs)
  } catch {
    try {
      return resolve(dirname(abs), ops.readlinkSync(abs))
    } catch {
      return abs
    }
  }
}

/** One candidate as found on disk, or null when nothing is at its name. */
function readCandidate(realRoot, rel, blockText, ops) {
  const abs = join(realRoot, rel)
  try {
    ops.lstatSync(abs)
  } catch (err) {
    if (err && (err.code === 'ENOENT' || err.code === 'ENOTDIR')) return null
    return { rel, abs, real: abs, state: 'unreadable', code: codeOf(err) }
  }
  const at = locateRepoFile(realRoot, rel)
  if (!at.ok) {
    // `lstat` found a name that does not resolve: a dangling link, never absent.
    if (at.absent) return { rel, abs, real: abs, state: 'unreadable', code: 'ENOENT' }
    if (/outside/.test(at.reason)) return { rel, abs, real: pointsAt(abs, ops), state: 'outside-root' }
    const m = /\(([^)]+)\)/.exec(at.reason)
    return { rel, abs, real: abs, state: 'unreadable', code: m ? m[1] : 'unresolvable' }
  }
  let buf
  try {
    buf = ops.readFileSync(at.real)
  } catch (err) {
    return { rel, abs, real: at.real, state: 'unreadable', code: codeOf(err) }
  }
  const bytes = Buffer.isBuffer(buf) ? buf : Buffer.from(String(buf), 'utf8')
  const decoded = decode(bytes)
  if (!decoded) return { rel, abs, real: at.real, state: 'unreadable', code: 'not-utf8' }
  let mode = null
  try {
    mode = ops.statSync(at.real).mode & 0o7777
  } catch {
    // no mode read: the temporary file keeps the one writeRepoFile gave it
  }
  const st = blockState(decoded.text, blockText)
  return { rel, abs, real: at.real, state: st.state, markerLines: st.lines, text: decoded.text, bom: decoded.bom, bytes, mode }
}

const exists = (abs, ops) => {
  try {
    ops.lstatSync(abs)
    return true
  } catch {
    return false
  }
}

const isDir = (abs, ops) => {
  try {
    return ops.statSync(abs).isDirectory()
  } catch {
    return false
  }
}

const isFile = (abs, ops) => {
  try {
    return ops.statSync(abs).isFile()
  } catch {
    return false
  }
}

const realOr = (abs, ops) => {
  try {
    return ops.realpathSync(abs)
  } catch {
    return abs
  }
}

/**
 * The nearest Claude file in a directory above the root, or null. Claude Code
 * reads `AGENTS.md` only when no `CLAUDE.md`, `.claude/CLAUDE.md` or
 * `CLAUDE.local.md` is in the working directory or any directory above it; the
 * user's own `~/.claude/CLAUDE.md` does not count (code.claude.com/docs/en/memory,
 * "When Claude Code reads AGENTS.md", fetched 2026-12-05). `homes` holds every
 * directory that may be the user's home.
 */
function claudeFileAbove(realRoot, homes, ops) {
  const userFiles = new Set(
    homes.filter(h => typeof h === 'string' && h).map(h => join(realOr(resolve(h), ops), '.claude', 'CLAUDE.md'))
  )
  let dir = realRoot
  for (;;) {
    const up = dirname(dir)
    if (up === dir) return null
    dir = up
    for (const rel of ['CLAUDE.md', '.claude/CLAUDE.md', LOCAL]) {
      const abs = join(dir, rel)
      if (!userFiles.has(abs) && isFile(abs, ops)) return abs
    }
  }
}

/** Every existing candidate, grouped by real path, and what the target rule says of them. */
function survey(root, blockText, ops, homes) {
  let realRoot
  try {
    realRoot = ops.realpathSync(resolve(String(root ?? '.')))
  } catch (err) {
    return { realRoot: null, rootError: { code: 'unreadable', path: null, message: `the root ${show(root)} cannot be read (${codeOf(err)})` } }
  }
  const groups = []
  for (const rel of CANDIDATES) {
    const c = readCandidate(realRoot, rel, blockText, ops)
    if (!c) continue
    const same = groups.find(g => g.real === c.real)
    if (same) {
      same.members.push(rel)
      if (rel === SHARED) same.name = SHARED
      continue
    }
    groups.push({ ...c, name: rel, members: [rel] })
  }
  const sharedAbs = join(realRoot, SHARED)
  const sharedGroup = groups.find(g => g.members.includes(SHARED))
  for (const g of groups) {
    g.realRel = within(realRoot, g.real) ? relative(realRoot, g.real) || '.' : g.real
    g.importsShared =
      typeof g.text === 'string' &&
      g.members.filter(isClaudeName).some(m =>
        findImports(g.text).some(p => {
          const to = resolve(dirname(join(realRoot, m)), p)
          return to === sharedAbs || (sharedGroup !== undefined && to === sharedGroup.real)
        })
      )
  }
  const projectRoot = exists(join(realRoot, '.git'), ops) || isDir(join(realRoot, 'openspec'), ops)
  const localFile = exists(join(realRoot, LOCAL), ops)
  const claudeAbove = claudeFileAbove(realRoot, homes, ops)
  return { realRoot, groups, projectRoot, localFile, claudeAbove }
}

// ---------------------------------------------------------------------------
// The one write
// ---------------------------------------------------------------------------

function sweep(dir, ops) {
  try {
    for (const name of ops.readdirSync(dir)) {
      if (name.startsWith(TEMP_PREFIX) && name.endsWith(TEMP_SUFFIX)) {
        try {
          ops.rmSync(join(dir, name), { force: true })
        } catch {
          // left for the next write or remove
        }
      }
    }
  } catch {
    // a directory that cannot be listed: a leftover stays for the next write
  }
}

/**
 * Replace (or create) the file at `realAbs` with `data`: a temporary file beside
 * it written by `writeRepoFile`, the original's mode applied to it, the real path
 * read again and compared with `original.bytes`, a rename, then a sweep of this
 * verb's temporary files beside it. On any failure the temporary file is removed.
 * @returns {{ ok: true } | { ok: false, code: string, reason: string }}
 */
function replaceFile(realRoot, realAbs, data, original, ops) {
  const dir = dirname(realAbs)
  const tmp = join(dir, `${TEMP_PREFIX}${process.pid}-${Math.random().toString(16).slice(2, 10)}${TEMP_SUFFIX}`)
  const discard = () => {
    try {
      if (locateRepoFile(realRoot, tmp).ok) ops.rmSync(tmp, { force: true })
    } catch {
      // nothing more to do; the next write sweeps it
    }
  }
  const wrote = writeRepoFile(realRoot, relative(realRoot, tmp), data)
  if (!wrote.ok) {
    discard()
    return { ok: false, code: 'write-failed', reason: wrote.reason }
  }
  if (original) {
    try {
      if (original.mode !== null) ops.chmodSync(tmp, original.mode)
    } catch (err) {
      discard()
      return { ok: false, code: 'write-failed', reason: `its mode could not be kept (${codeOf(err)})` }
    }
    let now
    try {
      now = ops.readFileSync(realAbs)
    } catch (err) {
      discard()
      return err && err.code === 'ENOENT'
        ? { ok: false, code: 'changed-during-write', reason: 'it was removed while it was being written (ENOENT)' }
        : { ok: false, code: 'write-failed', reason: `it could not be read again (${codeOf(err)})` }
    }
    const nowBytes = Buffer.isBuffer(now) ? now : Buffer.from(String(now), 'utf8')
    if (!nowBytes.equals(original.bytes)) {
      discard()
      return { ok: false, code: 'changed-during-write', reason: 'it changed after it was read; nothing was renamed' }
    }
  } else if (exists(realAbs, ops)) {
    discard()
    return { ok: false, code: 'changed-during-write', reason: 'it appeared after the project was read; nothing was renamed' }
  }
  try {
    ops.renameSync(tmp, realAbs)
  } catch (err) {
    discard()
    return { ok: false, code: 'write-failed', reason: `the rename failed (${codeOf(err)})` }
  }
  sweep(dir, ops)
  return { ok: true }
}

// ---------------------------------------------------------------------------
// The entry functions
// ---------------------------------------------------------------------------

const versionOf = v => (typeof v === 'string' && v.trim() ? v.trim() : 'unknown')
const blockTextOf = t => (typeof t === 'string' && t ? t.replace(/\r\n/g, '\n') : BLOCK_TEXT)
const holds = g => g.state === 'current' || g.state === 'differs'

function result({ root = null, target = null, reach = null, state = null, found = [], written = [], errors = [], version, lines }) {
  return { root, target, reach, state, found, written, errors, version, lines: lines.map(l => l.replace(/[\r\n]+/g, ' ')) }
}

const foundOf = groups => groups.map(g => ({ path: g.name, real: g.realRel, state: g.state }))

/** The refusals no verb writes past: unreadable and outside-root candidates. */
function unreadableErrors(groups) {
  const errors = []
  const lines = []
  for (const g of groups) {
    if (g.state === 'unreadable') {
      errors.push({ code: 'unreadable', path: g.name, message: `${show(g.name)} cannot be read (${g.code})` })
      lines.push(`INSTRUCTION FILE NOT READ: ${show(g.name)} (${g.code}); nothing is written while it cannot be read`)
    } else if (g.state === 'outside-root') {
      errors.push({ code: 'outside-root', path: g.name, message: `${show(g.name)} is a link to ${show(g.real)}, outside the project root` })
      lines.push(`INSTRUCTION FILE OUTSIDE ROOT: ${show(g.name)} is a link to ${show(g.real)}, outside the project root; nothing is written`)
    }
  }
  return { errors, lines }
}

function brokenErrors(groups) {
  const errors = []
  const lines = []
  for (const g of groups) {
    if (g.state !== 'broken') continue
    const at = g.markerLines.join(', ')
    errors.push({ code: 'broken', path: g.name, message: `${show(g.name)} holds markers that do not pair, at lines ${at}` })
    lines.push(`WORKFLOW BLOCK BROKEN: ${show(g.name)}, markers at lines ${at}; nothing is written until one BEGIN and one END remain`)
  }
  return { errors, lines }
}

/** The INSTRUCTION FILE line and the lines that say who reads the target (design §3, §8, §9). */
function headerLines(s, decision, verb) {
  const root = show(s.realRoot)
  const lines = []
  const { target, reach } = decision
  if (target) {
    const alias = target.members.filter(m => m !== target.name)
    const same = alias.length ? `; ${alias.map(show).join(' and ')} is the same file` : ''
    lines.push(`INSTRUCTION FILE: ${show(target.name)} (reach ${reach}${same}) in ${root}`)
  } else if (verb === 'write' && s.projectRoot) {
    lines.push(`INSTRUCTION FILE: ${SHARED} (reach ${reach}, created) in ${root}`)
  } else {
    lines.push(`INSTRUCTION FILE: none in ${root}; a write would create ${SHARED} (reach ${reach})`)
    if (verb === 'check') {
      lines.push('  A CLAUDE.md or .claude/CLAUDE.md created first would be the target instead.')
      if (!s.projectRoot) {
        lines.push(`  A write would be refused here: ${root} holds neither .git nor openspec/; pass --root with the project root.`)
      }
    }
  }
  if (reach === 'claude-only') {
    lines.push(`  An agent that reads only ${SHARED} will not see the block.`)
  }
  if (decision.unpointed) {
    const line = `@${relative(dirname(join(s.realRoot, target.name)), join(s.realRoot, SHARED))}`
    lines.push(
      `  ${SHARED} is not imported: no import of ${SHARED} was found in ${show(target.name)}. Add the line ${line} to ${show(target.name)} and ${SHARED} becomes the target.`
    )
  }
  const claudeExists = s.groups.some(g => g.members.some(isClaudeName))
  if (reach === 'shared' && !claudeExists) {
    lines.push(
      `  Claude Code reads ${SHARED} by itself from version ${AGENTS_MD_MIN_HOST_VERSION}; an older Claude Code without this plugin, such as a teammate's, does not.`
    )
    if (s.localFile) lines.push(`  ${LOCAL} is in the root, so Claude Code does not read ${SHARED} in this clone.`)
    if (s.claudeAbove) {
      lines.push(
        `  ${show(s.claudeAbove)} is in a directory above the root, so Claude Code reads it instead of ${SHARED} here. A root CLAUDE.md holding the line @${SHARED} makes Claude Code read ${SHARED} too.`
      )
    }
  }
  return lines
}

/** The lines and object for a survey whose target could not be decided. */
function undecided(s, version, refusal) {
  return result({
    root: s.realRoot,
    found: foundOf(s.groups),
    errors: refusal.errors,
    version,
    lines: [`INSTRUCTION FILE: undecided in ${show(s.realRoot)}; a candidate below could not be used`, ...refusal.lines]
  })
}

/**
 * The directories that may be the user's home: `HOME`, `USERPROFILE` and what the
 * system reports. Windows sets no `HOME`, so `HOME` alone left the user's own
 * `~/.claude/CLAUDE.md` named as a file above the root there. All are kept: they
 * can differ, and the file under any of them is taken as the user's own.
 */
function userHomes(env = process.env) {
  const homes = []
  for (const key of ['HOME', 'USERPROFILE']) {
    if (typeof env[key] === 'string' && env[key]) homes.push(env[key])
  }
  try {
    const reported = homedir()
    if (reported) homes.push(reported)
  } catch {
    // the system names no home: only the environment's are known
  }
  return homes
}

function prepare(root, options) {
  const ops = opsOf(options && options.ops)
  const version = versionOf(options && options.version)
  const blockText = blockTextOf(options && options.text)
  const homes = options && typeof options.home === 'string' ? [options.home] : userHomes()
  const s = survey(root, blockText, ops, homes)
  return { ops, version, blockText, s }
}

const rootFailure = (s, version) => result({ errors: [s.rootError], version, lines: [`INSTRUCTION FILE NOT READ: ${s.rootError.message}`] })

function guard(run, code, version) {
  try {
    return run()
  } catch (err) {
    const message = `the instruction files could not be handled (${codeOf(err)})`
    return result({ errors: [{ code, path: null, message }], version: versionOf(version), lines: [`INSTRUCTION FILE NOT READ: ${message}`] })
  }
}

/** `interlock agents-md check`: the target, its state, a block elsewhere, and every refusal. Writes nothing. */
export function checkInstructionFile(root, options = {}) {
  return guard(() => check(root, options), 'unreadable', options && options.version)
}

function check(root, options) {
  const { version, s } = prepare(root, options)
  if (!s.realRoot) return rootFailure(s, version)
  const stop = unreadableErrors(s.groups)
  if (stop.errors.length) return undecided(s, version, stop)
  const decision = decideTarget(s.groups)
  const { target, reach } = decision
  const lines = headerLines(s, decision, 'check')
  const errors = []
  const state = target ? target.state : 'absent'
  const where = target ? show(target.name) : SHARED
  if (state === 'absent') {
    lines.push(
      target
        ? `WORKFLOW BLOCK: absent from ${where}; ${WRITE} adds it`
        : `WORKFLOW BLOCK: absent, no instruction file holds it; ${WRITE} creates ${SHARED} with it`
    )
  } else if (state === 'current') {
    lines.push(`WORKFLOW BLOCK: current in ${where}`)
  } else if (state === 'differs') {
    lines.push(
      `WORKFLOW BLOCK: differs in ${where} from the text of interlock ${show(version)}; a hand edit, an older CLI or a newer CLI wrote it; ${WRITE} replaces it with this CLI's text`
    )
  } else if (state === 'open-fence') {
    const message = `${where} ends inside a code fence opened at line ${target.markerLines[0]}; a block appended there would be code`
    errors.push({ code: 'open-fence', path: target.name, message })
    lines.push(`WORKFLOW BLOCK: open-fence: ${message}; close the fence first`)
  }
  for (const g of s.groups) {
    if (g !== target && holds(g)) {
      lines.push(`WORKFLOW BLOCK ELSEWHERE: ${show(g.name)} holds a block (${g.state}); ${WRITE} moves it to ${where}`)
    }
  }
  const broken = brokenErrors(s.groups)
  return result({
    root: s.realRoot,
    target: target ? target.name : SHARED,
    reach,
    state,
    found: foundOf(s.groups),
    errors: [...broken.errors, ...errors],
    version,
    lines: [...lines, ...broken.lines]
  })
}

/** `interlock agents-md write`: put the block in the target, then take it out of any other file. */
export function writeInstructionFile(root, options = {}) {
  return guard(() => write(root, options), 'write-failed', options && options.version)
}

function write(root, options) {
  const { ops, version, blockText, s } = prepare(root, options)
  if (!s.realRoot) return rootFailure(s, version)
  const stop = unreadableErrors(s.groups)
  if (stop.errors.length) return undecided(s, version, stop)
  const decision = decideTarget(s.groups)
  const { target, reach } = decision
  const base = {
    root: s.realRoot,
    target: target ? target.name : SHARED,
    reach,
    state: target ? target.state : 'absent',
    found: foundOf(s.groups),
    version
  }
  const header = headerLines(s, decision, 'write')
  const refuse = (errors, extra) => result({ ...base, errors, lines: [...header, ...extra] })

  const broken = brokenErrors(s.groups)
  if (broken.errors.length) return refuse(broken.errors, broken.lines)

  const count = blockText.split('\n').length
  const bound = LIMITS.maxWorkflowBlockLines
  if (count > bound) {
    const message = `the block text has ${count} lines, over the bound of ${bound} lines (interlock limits)`
    return refuse([{ code: 'over-bound', path: null, message }], [`WORKFLOW BLOCK NOT WRITTEN: ${message}`])
  }
  if (!target && !s.projectRoot) {
    const message = `${show(s.realRoot)} holds neither .git nor openspec/, so no ${SHARED} is created there; run it from the project root or pass --root <dir>`
    return refuse([{ code: 'not-a-project-root', path: null, message }], [`WORKFLOW BLOCK NOT WRITTEN: ${message}`])
  }
  if (target && target.state === 'open-fence') {
    const message = `${show(target.name)} ends inside a code fence opened at line ${target.markerLines[0]}; a block appended there would be code`
    return refuse([{ code: 'open-fence', path: target.name, message }], [`WORKFLOW BLOCK NOT WRITTEN: ${message}; close the fence first`])
  }

  const others = s.groups.filter(g => g !== target && holds(g))
  if (target && target.state === 'current' && others.length === 0) {
    return result({ ...base, errors: [], lines: [...header, `WORKFLOW BLOCK: current in ${show(target.name)}; nothing was written`] })
  }

  const written = []
  const errors = []
  const lines = [...header]
  const targetName = target ? target.name : SHARED
  let state = base.state
  if (!target || target.state !== 'current') {
    const next = target ? addBlock(target.text, blockText) : addBlock('', blockText)
    const realAbs = target ? target.real : join(s.realRoot, SHARED)
    const original = target ? { bytes: target.bytes, mode: target.mode } : null
    const done = replaceFile(s.realRoot, realAbs, encode(next, target ? target.bom : false), original, ops)
    if (!done.ok) {
      const message = `${show(targetName)}: ${done.reason}`
      return result({ ...base, errors: [{ code: done.code, path: targetName, message }], lines: [...lines, `WORKFLOW BLOCK NOT WRITTEN: ${message}`] })
    }
    written.push(targetName)
    state = 'current'
  }
  const movedOut = []
  for (const g of others) {
    const done = replaceFile(s.realRoot, g.real, encode(takeOutBlock(g.text), g.bom), { bytes: g.bytes, mode: g.mode }, ops)
    if (done.ok) {
      written.push(g.name)
      movedOut.push(g.name)
    } else {
      const message = `${show(g.name)} still holds a block: ${done.reason}`
      errors.push({ code: done.code, path: g.name, message })
      lines.push(`WORKFLOW BLOCK NOT WRITTEN: ${message}; the next ${WRITE} finishes the move`)
    }
  }
  const wrote = written.includes(targetName) ? show(targetName) : `${show(targetName)} was already current`
  const out = movedOut.length ? `; the block was taken out of ${movedOut.map(show).join(', ')}` : ''
  if (written.length) lines.splice(header.length, 0, `WORKFLOW BLOCK WRITTEN: ${wrote}${out}`)
  return result({ ...base, state, written, errors, lines })
}

/** `interlock agents-md remove`: take the block out of every candidate that holds one. */
export function removeInstructionFile(root, options = {}) {
  return guard(() => remove(root, options), 'write-failed', options && options.version)
}

function remove(root, options) {
  const { ops, version, s } = prepare(root, options)
  if (!s.realRoot) return rootFailure(s, version)
  const stop = unreadableErrors(s.groups)
  if (stop.errors.length) return undecided(s, version, stop)
  const decision = decideTarget(s.groups)
  const { target, reach } = decision
  const header = headerLines(s, decision, 'remove')
  const base = {
    root: s.realRoot,
    target: target ? target.name : SHARED,
    reach,
    state: target ? target.state : 'absent',
    found: foundOf(s.groups),
    version
  }
  const broken = brokenErrors(s.groups)
  if (broken.errors.length) return result({ ...base, errors: broken.errors, lines: [...header, ...broken.lines] })

  const holders = s.groups.filter(holds)
  if (holders.length === 0) {
    return result({ ...base, errors: [], lines: [...header, 'WORKFLOW BLOCK: no block in any instruction file; nothing to remove'] })
  }
  const written = []
  const errors = []
  const removed = []
  const failed = []
  let state = base.state
  for (const g of holders) {
    const next = takeOutBlock(g.text)
    const done = replaceFile(s.realRoot, g.real, encode(next, g.bom), { bytes: g.bytes, mode: g.mode }, ops)
    if (done.ok) {
      written.push(g.name)
      removed.push(next === '' ? `${show(g.name)} (now empty, kept)` : show(g.name))
      if (g === target) state = 'absent'
    } else {
      const message = `${show(g.name)} still holds a block: ${done.reason}`
      errors.push({ code: done.code, path: g.name, message })
      failed.push(`WORKFLOW BLOCK NOT WRITTEN: ${message}; the next ${REMOVE} finishes`)
    }
  }
  const lines = [...header]
  if (removed.length) lines.push(`WORKFLOW BLOCK REMOVED: ${removed.join(', ')}`)
  return result({ ...base, state, written, errors, lines: [...lines, ...failed] })
}
