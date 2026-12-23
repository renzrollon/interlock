// The test gate watch (keep-the-test-gate-out-of-reach, design §1-§4).
//
// `guard-tests` denies an Edit or Write to a test file in `remediation` and
// `fix-tests`, and sees nothing else: a shell write, a window in which the stage
// marker was not published, an inter-wave fix attempt, a profile rewritten under
// the run. The run compares both itself and says what it found, in banners only:
//
// - `recordProfile` records, at `run start`, a digest of the test profile, each
//   check command, working directory and single-file form the run reads, and the
//   name of each variable of an `env` with a digest of its value;
// - `checkProfile` compares the profile with that record at every check;
// - `openGuarded` snapshots the existing test files when a guarded stage opens;
// - `closeGuarded` compares them at the next `run` subcommand.
//
// Each of the four returns banner strings and never throws: a failure inside it
// becomes a `TEST GATE NOT COMPARED:` banner. Nothing is halted or restored, and
// no step's action changes. Every file the watch reads (the profile, the
// snapshot, each test file) goes through `readBounded`, which never blocks on a
// FIFO and reads at most a published number of bytes. A test file is read only
// when its directory resolves inside the root, and one the watch could not read
// is named when the stage opens (D28, D29). This module does not
// import the run program; the caller passes the label a banner names its check
// or round by (D19).

import { createHash } from 'node:crypto'
import {
  closeSync,
  constants as FS,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { LIMITS } from './limits.mjs'
import { within } from './repo-file.mjs'
import { ENV_SECTIONS, isEnvName } from './test-env.mjs'
import { isTestPath, testRootsFromProfile } from './test-paths.mjs'

export const TEST_GATE_BANNER_PREFIXES = Object.freeze([
  'TEST PROFILE CHANGED:',
  'TESTS CHANGED IN A GUARDED STAGE:',
  'TEST GATE NOT COMPARED:'
])

const [PROFILE_CHANGED, TESTS_CHANGED, NOT_COMPARED] = TEST_GATE_BANNER_PREFIXES

/** The six sections the verification planner reads (`lib/verify.mjs`). */
const PROFILE_SECTIONS = ['build', 'coverage', 'e2e', 'lint', 'typecheck', 'unit']
const SNAPSHOT_SCHEMA = 'interlock.test-gate/1'
const SNAPSHOT_REL = join('.claude', 'ship', 'test-gate.json')
/**
 * Where `closeGuarded` moves the snapshot before it reads it (D21): the
 * snapshot path is free at once, and a subcommand that throws before it
 * persists the manifest leaves this copy for its retry, which still has
 * `pending` set. `openGuarded` removes it before it writes the next snapshot.
 */
const COMPARED_REL = join('.claude', 'ship', 'test-gate.compared.json')
/** The `spoken` entry of a record defaulted for a run an earlier release started (D18). */
const ABSENT = 'absent'
/** The `spoken` entry once a guarded stage said no test file is identified for the run (D22). */
const UNIDENTIFIED = 'unidentified'
/** The `spoken` prefix of a count of listed test paths that are not regular files (D23). */
const NOT_REGULAR = 'not-regular:'

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const reasonOf = err => oneLine((err && err.message) || err || 'unknown error')
const codeOrReason = err => (err && typeof err.code === 'string' ? err.code : reasonOf(err))

/**
 * Text an agent in the tree may have written, on one line: control characters
 * and line breaks become a space, as `lib/run-judge.mjs` prints a test name.
 */
function oneLine(text) {
  return String(text == null ? '' : text)
    .replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ')
    .trim()
}

/** One line, cut at the published name length with the cut marked. */
function cut(text) {
  const line = oneLine(text)
  const cap = LIMITS.haltFailingNameChars
  return line.length > cap ? `${line.slice(0, cap - 1).trimEnd()}…` : line
}

function labelText(label) {
  try {
    return oneLine(label) || 'unlabelled'
  } catch {
    return 'unlabelled'
  }
}

function snapshotPath(root) {
  return typeof root === 'string' && root ? join(root, SNAPSHOT_REL) : null
}

function comparedPath(root) {
  return typeof root === 'string' && root ? join(root, COMPARED_REL) : null
}

/** Remove `path` if it is there; the error is returned, never thrown. */
function removeFile(path) {
  try {
    if (path) rmSync(path, { force: true })
    return null
  } catch (err) {
    return err || new Error('unknown error')
  }
}

/**
 * Write `text` to a new file at `path`. `O_EXCL` with `O_CREAT` fails on
 * anything already at the path, a symbolic link included, and never follows
 * one, so a link planted at a temporary path cannot redirect or truncate
 * another file (since-1.24.0 review M3). Throws, as `writeFileSync` does.
 */
function writeNewFile(path, text) {
  const fd = openSync(path, FS.O_WRONLY | FS.O_CREAT | FS.O_EXCL | (FS.O_NOFOLLOW ?? 0), 0o644)
  try {
    writeFileSync(fd, text)
  } finally {
    closeSync(fd)
  }
}

/**
 * Whether a file's directory resolves inside `root`, one `realpath` per
 * directory. The final name is opened with `O_NOFOLLOW`, but a symbolic link
 * on a parent directory is followed by every call that takes a path, so a
 * listed `test/sub/a.test.mjs` whose `test/sub` was swapped for a link out of
 * the root would otherwise be read there (since-1.24.0 review M2). Returns a
 * function of an absolute file path: `null` when inside, `'outside'` when the
 * directory resolves outside, or the error code when it does not resolve.
 */
function directoryInside(root) {
  let realTop = null
  try {
    realTop = realpathSync(root)
  } catch {
    realTop = null
  }
  const seen = new Map()
  return abs => {
    const dir = dirname(abs)
    if (!seen.has(dir)) {
      let answer
      if (realTop === null) answer = 'the run root does not resolve'
      else {
        try {
          answer = within(realTop, realpathSync(dir)) ? null : 'outside'
        } catch (err) {
          answer = codeOrReason(err)
        }
      }
      seen.set(dir, answer)
    }
    return seen.get(dir)
  }
}

/**
 * The bytes of `abs` when it is a regular file of at most `maxBytes` bytes, as
 * `{ bytes }`. Otherwise `{ bytes: null, code, why }`: `code` is the open's
 * error code (`ENOENT` for no file) or null, and `why` says it on one line.
 *
 * The agent in a guarded stage is the party being watched, and it can swap a
 * file the watch reads for a FIFO, a device or a symlink. So the file is
 * opened without blocking on a FIFO and, unless `follow` is set, without
 * following a symlink, and it is checked on the open descriptor before
 * anything is read. A plain `readFileSync` would block forever on a FIFO, read
 * `/dev/zero` without end, or hash a file outside the root through a link. At
 * most the size the descriptor reports is read, so a file that grows while it
 * is read cannot extend the read. `bound` names the published limit in `why`.
 */
function readBounded(abs, maxBytes, { follow = false, bound = null } = {}) {
  const refuse = (code, why) => ({ bytes: null, code, why })
  let fd
  try {
    const flags = FS.O_RDONLY | (follow ? 0 : FS.O_NOFOLLOW ?? 0) | (FS.O_NONBLOCK ?? 0)
    fd = openSync(abs, flags)
  } catch (err) {
    const code = err && typeof err.code === 'string' ? err.code : null
    return refuse(code, code === 'ELOOP' ? 'it is a symbolic link' : code || reasonOf(err))
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile()) return refuse(null, 'it is not a regular file')
    if (!(stat.size <= maxBytes)) {
      return refuse(null, `${stat.size} bytes, over the published bound${bound ? ` (${bound} ${maxBytes})` : ''}`)
    }
    const buf = Buffer.alloc(stat.size)
    let got = 0
    while (got < stat.size) {
      const n = readSync(fd, buf, got, stat.size - got, null)
      if (n === 0) break
      got += n
    }
    return { bytes: buf.subarray(0, got), code: null, why: null }
  } catch (err) {
    return refuse(err && typeof err.code === 'string' ? err.code : null, reasonOf(err))
  } finally {
    try {
      closeSync(fd)
    } catch {
      // the descriptor is the lesser problem; what was read is already decided
    }
  }
}

/** The profile as the watch reads it: through a link, as the run reads it, and bounded (D20). */
function readProfileBytes(path) {
  return readBounded(path, LIMITS.maxTestProfileBytes, { follow: true, bound: 'maxTestProfileBytes' })
}

function notCompared(stage, label, reason) {
  return `${NOT_COMPARED} ${labelText(stage)} (${labelText(label)}): ${reason}`
}

/**
 * The record a run an earlier release started gets, set by whichever of the
 * functions meets the absent field first, with the one banner that says so.
 */
function defaulted(manifest, label) {
  if (isObject(manifest.testGate)) return []
  manifest.testGate = { profile: null, spoken: [ABSENT], pending: null }
  return [notCompared('test profile', label, 'the run was started by a release that recorded no profile digest')]
}

function gateOf(manifest) {
  const gate = manifest.testGate
  if (!Array.isArray(gate.spoken)) gate.spoken = []
  if (!Object.prototype.hasOwnProperty.call(gate, 'pending')) gate.pending = null
  return gate
}

// --- pure ----------------------------------------------------------------

/**
 * The `{ key, text }` list of the check commands, working directories and
 * single-file forms the run reads from a profile, sorted by key. A non-string is
 * left out.
 */
export function profileCommands(profile) {
  if (!isObject(profile)) return []
  const out = []
  for (const section of PROFILE_SECTIONS) {
    const value = profile[section]
    if (!isObject(value)) continue
    for (const field of ['command', 'cwd', 'single_file']) {
      if (typeof value[field] === 'string') out.push({ key: `${section}.${field}`, text: value[field] })
    }
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
}

/**
 * The `{ section, name, sha256 }` list of the variables each `env` of a profile
 * holds: they decide what a check runs, so a change to one is a change to the gate.
 * A value is kept as its digest only. An `env` that is not a map is one entry with
 * a null name.
 */
export function profileEnv(profile) {
  if (!isObject(profile)) return []
  const out = []
  const digest = value => sha256(JSON.stringify(value) ?? '')
  for (const section of ENV_SECTIONS) {
    const env = isObject(profile[section]) ? profile[section].env ?? null : null
    if (env === null) continue
    if (!isObject(env)) out.push({ section, name: null, sha256: digest(env) })
    else for (const [name, value] of Object.entries(env)) out.push({ section, name, sha256: digest(value) })
  }
  return out
}

/**
 * The paths of `before` whose file is gone from `now` (removed) or whose digest
 * differs, a null on one side alone included (changed). A path only `now` holds
 * is an added test and raises nothing. Both lists are sorted.
 */
export function diffSnapshots(before, now) {
  const changed = []
  const removed = []
  const current = new Map()
  for (const entry of Array.isArray(now) ? now : []) {
    if (isObject(entry) && typeof entry.path === 'string') current.set(entry.path, entry.sha256 ?? null)
  }
  for (const entry of Array.isArray(before) ? before : []) {
    if (!isObject(entry) || typeof entry.path !== 'string') continue
    if (!current.has(entry.path)) removed.push(entry.path)
    else if (current.get(entry.path) !== (entry.sha256 ?? null)) changed.push(entry.path)
  }
  return { changed: changed.sort(), removed: removed.sort() }
}

// --- the profile record (§2) ---------------------------------------------

/**
 * At `run start`: set `manifest.testGate` from the profile at
 * `manifest.testProfilePath`, and remove a snapshot file an earlier run left
 * (D14). No path, or no file, records `profile: null`. A file that exists and
 * cannot be read records `profile: null` with the reason as `unread` (D24); a
 * file that reads and does not parse records its digest with no commands and
 * roots. A leftover that cannot be removed is said with its own cause, and the
 * profile is recorded all the same (D25).
 */
export function recordProfile(root, manifest) {
  const banners = []
  try {
    for (const left of [snapshotPath(root), comparedPath(root)]) {
      const err = removeFile(left)
      if (err) {
        banners.push(
          notCompared('test files', 'run start', `the snapshot file an earlier run left could not be removed (${reasonOf(err)})`)
        )
      }
    }
    if (!isObject(manifest)) return banners
    let profile = null
    let unread = null
    const path = manifest.testProfilePath
    if (typeof path === 'string' && path) {
      const read = readProfileBytes(path)
      if (read.bytes) {
        let parsed = null
        try {
          parsed = JSON.parse(read.bytes.toString('utf8'))
        } catch {
          parsed = null
        }
        const usable = isObject(parsed)
        profile = {
          path,
          sha256: sha256(read.bytes),
          commands: usable ? profileCommands(parsed) : [],
          env: usable ? profileEnv(parsed) : [],
          roots: usable ? testRootsFromProfile(parsed).roots : []
        }
      } else if (read.code !== 'ENOENT') unread = oneLine(read.why)
    }
    manifest.testGate = { profile, spoken: [], pending: null, ...(unread ? { unread } : {}) }
    return banners
  } catch (err) {
    banners.push(notCompared('test profile', 'run start', `the profile could not be recorded (${reasonOf(err)})`))
    return banners
  }
}

/** What changed between the recorded commands and the profile as it parses now. */
function commandChanges(recorded, parsed) {
  const before = new Map((Array.isArray(recorded.commands) ? recorded.commands : []).filter(isObject).map(c => [c.key, c.text]))
  // A record an earlier release made holds no single-file form: absent there is not a change.
  const kept = c => Array.isArray(recorded.env) || !c.key.endsWith('.single_file')
  const after = new Map(profileCommands(parsed).filter(kept).map(c => [c.key, c.text]))
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort()
  const side = (map, key) => (map.has(key) ? `"${cut(map.get(key))}"` : '(absent)')
  return keys
    .filter(key => before.get(key) !== after.get(key))
    .map(key => `${oneLine(key)} was ${side(before, key)}, now ${side(after, key)}`)
}

/**
 * The variables of each `env` that were added, removed or given another value since the
 * record, by name. Never a value, and never a name that is no variable name, because a
 * pasted `KEY=value` is one.
 */
function envChanges(recorded, parsed) {
  if (!Array.isArray(recorded.env)) return []
  const now = profileEnv(parsed)
  const out = []
  for (const section of ENV_SECTIONS) {
    const of = list => new Map(list.filter(e => isObject(e) && e.section === section).map(e => [e.name, e.sha256]))
    const before = of(recorded.env)
    const after = of(now)
    const changed = [...new Set([...before.keys(), ...after.keys()])].filter(name => before.get(name) !== after.get(name))
    if (!changed.length) continue
    const word = name => (!before.has(name) ? ' (added)' : !after.has(name) ? ' (removed)' : '')
    const names = changed.filter(name => name !== null && isEnvName(name)).sort()
    const other = changed.filter(name => name !== null && !isEnvName(name)).length
    const cap = LIMITS.haltFailingTests
    const rest = names.length - cap
    const parts = [
      ...names.slice(0, cap).map(name => `${cut(name)}${word(name)}`),
      ...(rest > 0 ? [`and ${rest} more`] : []),
      ...(other ? [`and ${other} ${other === 1 ? 'name that is not a variable name' : 'names that are not variable names'}`] : []),
      ...(changed.includes(null) ? ['it is or was not a map of names to values'] : [])
    ]
    out.push(`${section}.env changed: ${parts.join(', ')}`)
  }
  return out
}

/**
 * At every check, planned or judged: compare the profile with the record. One
 * state of the file (a digest, `removed` or `unreadable`) is raised one time.
 */
export function checkProfile(root, manifest, label) {
  try {
    if (!isObject(manifest)) return []
    const absent = defaulted(manifest, label)
    if (absent.length) return absent
    const gate = gateOf(manifest)
    const recorded = gate.profile
    if (!isObject(recorded) || typeof recorded.path !== 'string') return []

    const read = readProfileBytes(recorded.path)
    const bytes = read.bytes
    const state = bytes ? sha256(bytes) : read.code === 'ENOENT' ? 'removed' : 'unreadable'
    if (state === recorded.sha256 || gate.spoken.includes(state)) return []
    gate.spoken.push(state)

    let detail
    if (state === 'removed') detail = 'the file was removed'
    else if (state === 'unreadable') detail = `the file could not be read (${oneLine(read.why)})`
    else {
      let parsed = null
      try {
        parsed = JSON.parse(bytes.toString('utf8'))
      } catch {
        parsed = null
      }
      if (!isObject(parsed)) detail = 'the file no longer parses'
      else {
        const changes = [...commandChanges(recorded, parsed), ...envChanges(recorded, parsed)]
        detail = changes.length ? changes.join('; ') : 'no recorded command changed; other fields did'
      }
    }
    return [
      `${PROFILE_CHANGED} ${labelText(label)}: ${oneLine(recorded.path)} — ${detail} — the run goes on with the profile as it reads now`
    ]
  } catch (err) {
    return [notCompared('test profile', label, `the profile could not be compared (${reasonOf(err)})`)]
  }
}

// --- the snapshot (§3) ---------------------------------------------------

const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)

/**
 * The listed paths that are test files under the recorded roots, in three
 * sets. `kept`: a regular file now, in a directory that resolves inside the
 * root. `notRegular`: how many are not a regular file (a symlink, a directory,
 * a submodule) or are reached through a directory that resolves outside the
 * root (D23, D29). `unread`: each `{ path, why }` whose file could not be
 * looked at for any cause but no file there, such as `EACCES` on a parent
 * directory (D28). A listed path with no file behind it (`ENOENT`) is in none:
 * there is nothing to watch.
 */
function testFilesListed(root, listing, roots) {
  const seen = new Set()
  const kept = []
  const unread = []
  let notRegular = 0
  const inside = directoryInside(root)
  for (const raw of listing.split('\0')) {
    const rel = raw.replace(/\\/g, '/')
    if (!rel || seen.has(rel)) continue
    seen.add(rel)
    const abs = join(root, rel)
    if (!isTestPath(abs, roots, root)) continue
    let stat
    try {
      stat = lstatSync(abs)
    } catch (err) {
      if (!err || err.code !== 'ENOENT') unread.push({ path: rel, why: codeOrReason(err) })
      continue
    }
    if (!stat.isFile()) {
      notRegular += 1
      continue
    }
    const where = inside(abs)
    if (where === 'outside') notRegular += 1
    else if (where !== null) unread.push({ path: rel, why: where })
    else kept.push({ path: rel, size: stat.size })
  }
  return { kept: kept.sort(byPath), notRegular, unread: unread.sort(byPath) }
}

/**
 * The digest of `abs` and the bytes read for it, when it is a regular file of
 * at most `maxBytes` bytes, read by `readBounded` without following a link.
 * Otherwise `{ sha256: null, bytes: 0, why }`, and the file is not read. A null
 * digest differs from any digest the snapshot recorded, so a test file swapped
 * for a FIFO, a device or a symlink reads as changed.
 */
function digestOf(abs, maxBytes) {
  const { bytes, why } = readBounded(abs, maxBytes)
  return bytes ? { sha256: sha256(bytes), bytes: bytes.length, why: null } : { sha256: null, bytes: 0, why: oneLine(why) }
}

/**
 * Digests each path under one shared byte budget: a file past what is left is
 * not read. Returns `{ sha256, why }` for a path, `why` set when it was not read.
 */
function digestsWithin(budget) {
  let left = budget
  return abs => {
    const { sha256: digest, bytes, why } = digestOf(abs, left)
    left -= bytes
    return { sha256: digest, why }
  }
}

/** `<path> (<why>)` for each of the first named entries, and the count of the rest. */
function namedWithCause(entries) {
  const cap = LIMITS.watchedTestPathsNamed
  const named = entries.slice(0, cap).map(e => `${oneLine(e.path)} (${oneLine(e.why) || 'unknown cause'})`)
  const rest = entries.length - named.length
  return named.join(', ') + (rest > 0 ? `, and ${rest} more` : '')
}

/**
 * When a guarded stage opens (`fix-tests`, `remediation`, `inter-wave fix`):
 * close a snapshot still pending, then record a digest of each existing test
 * file, tied to the run and to this step. Called after the step is built, so
 * `manifest.stageIndex` is the one the step publishes.
 */
export function openGuarded(ctx, manifest, stage, label) {
  const banners = []
  try {
    if (!isObject(manifest)) return [notCompared(stage, label, 'the run manifest could not be read')]
    banners.push(...defaulted(manifest, label))
    const gate = gateOf(manifest)
    if (isObject(gate.pending)) banners.push(...closeGuarded(ctx, manifest))

    if (!isObject(gate.profile)) {
      // A fact of the whole run, so it is said at the first guarded stage alone (D22).
      if (gate.spoken.includes(UNIDENTIFIED)) return banners
      gate.spoken.push(UNIDENTIFIED)
      const why = gate.spoken.includes(ABSENT)
        ? 'no test file is identified for a run an earlier release started'
        : typeof gate.unread === 'string' && gate.unread
          ? `the test profile could not be read at run start (${oneLine(gate.unread)}), so no test file is identified`
          : 'the run has no test profile, so no test file is identified'
      banners.push(notCompared(stage, label, `${why} in this or a later guarded stage`))
      return banners
    }
    const root = isObject(ctx) && typeof ctx.root === 'string' && ctx.root ? ctx.root : null
    if (!root) {
      banners.push(notCompared(stage, label, 'the test files could not be listed (the run root is unknown)'))
      return banners
    }
    const gitText = isObject(ctx.deps) ? ctx.deps.gitText : undefined
    let listing
    try {
      if (typeof gitText !== 'function') throw new Error('no git reader was given')
      listing = gitText(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])
      if (typeof listing !== 'string') throw new Error('the listing was not text')
    } catch (err) {
      banners.push(notCompared(stage, label, `the test files could not be listed (${reasonOf(err)})`))
      return banners
    }

    const roots = Array.isArray(gate.profile.roots) ? gate.profile.roots.filter(r => typeof r === 'string') : []
    const { kept, notRegular, unread } = testFilesListed(root, listing, roots)
    const count = kept.length + unread.length
    const bytes = kept.reduce((sum, f) => sum + f.size, 0)
    const over = []
    if (count > LIMITS.maxWatchedTestFiles) over.push(`maxWatchedTestFiles ${LIMITS.maxWatchedTestFiles}`)
    if (bytes > LIMITS.maxWatchedTestBytes) over.push(`maxWatchedTestBytes ${LIMITS.maxWatchedTestBytes}`)
    if (over.length) {
      banners.push(
        notCompared(stage, label, `${count} test files, ${bytes} bytes, is over the published bound (${over.join(', ')})`)
      )
      return banners
    }

    const stageIndex = Number.isInteger(manifest.stageIndex) ? manifest.stageIndex : null
    const pending = { stage: labelText(stage), label: labelText(label), stageIndex }
    const digest = digestsWithin(LIMITS.maxWatchedTestBytes)
    // A file that was not read is kept with a null digest, so its removal, or a
    // content the next stage can read, is still reported; that it was not read
    // is said below, so a null that compares equal later was named (D28).
    const notRead = [...unread]
    const files = kept.map(f => {
      const { sha256: digested, why } = digest(join(root, f.path))
      if (digested === null) notRead.push({ path: f.path, why })
      return { path: f.path, sha256: digested }
    })
    for (const u of unread) files.push({ path: u.path, sha256: null })
    files.sort(byPath)
    notRead.sort(byPath)
    const snapshot = {
      schema: SNAPSHOT_SCHEMA,
      runId: manifest.runId ?? null,
      ...pending,
      takenAt: new Date().toISOString(),
      files
    }
    const text = JSON.stringify(snapshot) + '\n'
    const size = Buffer.byteLength(text)
    if (size > LIMITS.maxTestGateSnapshotBytes) {
      banners.push(
        notCompared(stage, label, `the snapshot would be ${size} bytes, over the published bound (maxTestGateSnapshotBytes ${LIMITS.maxTestGateSnapshotBytes})`)
      )
      return banners
    }
    const path = snapshotPath(root)
    const tmp = `${path}.${process.pid}.tmp`
    // An earlier stage's compared copy is no retry's any more: this stage's
    // snapshot is the one a retry reads (D21).
    removeFile(comparedPath(root))
    try {
      mkdirSync(dirname(path), { recursive: true })
      // A leftover at this process's temporary path is removed (a link itself,
      // never its target), and the write then makes a new file or fails (D30).
      removeFile(tmp)
      writeNewFile(tmp, text)
      renameSync(tmp, path)
    } catch (err) {
      removeFile(tmp)
      banners.push(notCompared(stage, label, `the snapshot could not be written (${reasonOf(err)})`))
      return banners
    }
    gate.pending = pending
    if (notRegular > 0 && !gate.spoken.includes(`${NOT_REGULAR}${notRegular}`)) {
      gate.spoken.push(`${NOT_REGULAR}${notRegular}`)
      banners.push(
        notCompared(
          stage,
          label,
          `${notRegular} listed test path(s) are not regular files inside the root (a link, a directory, or a file reached through a link out of the root) and are not watched in this or a later guarded stage`
        )
      )
    }
    // Said at each stage it holds for: a file unreadable now may read at the next.
    if (notRead.length) {
      banners.push(
        notCompared(
          stage,
          label,
          `${notRead.length} listed test file(s) could not be read, so their contents are not compared in this stage: ${namedWithCause(notRead)}`
        )
      )
    }
    return banners
  } catch (err) {
    banners.push(notCompared(stage, label, `the test files could not be snapshotted (${reasonOf(err)})`))
    return banners
  }
}

// --- the comparison (§4) -------------------------------------------------

/** The snapshot at `path`, read bounded and without following a link (M18), or why not. */
function readSnapshot(path) {
  const read = readBounded(path, LIMITS.maxTestGateSnapshotBytes, { bound: 'maxTestGateSnapshotBytes' })
  if (!read.bytes) return { why: read.code === 'ENOENT' ? 'absent' : `unreadable (${oneLine(read.why)})` }
  try {
    const value = JSON.parse(read.bytes.toString('utf8'))
    return isObject(value) && Array.isArray(value.files) ? { value } : { why: 'unreadable (it is not a snapshot)' }
  } catch {
    return { why: 'unreadable (it does not parse)' }
  }
}

/**
 * At the next `run` subcommand after a guarded step, and at a close: read each
 * test file of the pending snapshot again and name the changed and removed
 * ones. Needs no listing, so it works on a host with no git. `pending` is
 * cleared whatever was found, so one stage is compared one time. Returns an
 * empty list when nothing is pending.
 *
 * The snapshot is moved to the compared path before it is read, not removed
 * (D21). The subcommand persists the manifest after this returns; if it throws
 * first, the manifest on disk still has `pending` set, and its retry reads the
 * moved copy and reports the same paths instead of "the snapshot is absent".
 * Where the move fails the snapshot is read in place and removed, as before.
 */
export function closeGuarded(ctx, manifest) {
  if (!isObject(manifest) || !isObject(manifest.testGate) || !isObject(manifest.testGate.pending)) return []
  const pending = manifest.testGate.pending
  const { stage, label } = pending
  const root = isObject(ctx) && typeof ctx.root === 'string' && ctx.root ? ctx.root : null
  const path = snapshotPath(root)
  let from = comparedPath(root)
  try {
    if (!path) return [notCompared(stage, label, 'the snapshot is unreadable (the run root is unknown)')]
    try {
      renameSync(path, from)
    } catch (err) {
      // No snapshot: a retry's moved copy, if there is one, is read instead.
      if (!err || err.code !== 'ENOENT') from = path
    }
    const { value: snap, why } = readSnapshot(from)
    if (!snap) return [notCompared(stage, label, `the snapshot is ${why}`)]
    const mine =
      snap.runId === (manifest.runId ?? null) &&
      snap.stage === stage &&
      snap.label === label &&
      snap.stageIndex === pending.stageIndex
    if (!mine) return [notCompared(stage, label, "the snapshot is not this step's")]

    // A path the snapshot holds that lands outside the root, or on the root
    // itself, was never written by `openGuarded`: it is not read, not reported
    // as removed, and counted (D31).
    const top = resolve(root)
    let refused = 0
    const before = []
    for (const f of snap.files) {
      if (!isObject(f) || typeof f.path !== 'string') continue
      const abs = resolve(top, f.path)
      if (abs === top || !within(top, abs)) refused += 1
      else before.push({ path: f.path, sha256: f.sha256 ?? null, abs })
    }
    const banners = []
    if (refused > 0) {
      banners.push(notCompared(stage, label, `${refused} snapshot path(s) outside the run root were not read`))
    }
    // The same bound the snapshot was taken under: the files read again share
    // one byte budget, and an entry that is no longer a regular file inside the
    // root is changed and is not read.
    const digest = digestsWithin(LIMITS.maxWatchedTestBytes)
    const inside = directoryInside(root)
    const now = []
    for (const entry of before) {
      let stat = null
      try {
        stat = lstatSync(entry.abs)
      } catch (err) {
        if (err && err.code === 'ENOENT') continue
      }
      const readable = stat && stat.isFile() && inside(entry.abs) === null
      now.push({ path: entry.path, sha256: readable ? digest(entry.abs).sha256 : null })
    }
    const { changed, removed } = diffSnapshots(before, now)
    if (!changed.length && !removed.length) return banners

    const cap = LIMITS.watchedTestPathsNamed
    const namedChanged = changed.slice(0, cap)
    const namedRemoved = removed.slice(0, Math.max(0, cap - namedChanged.length))
    const rest = changed.length + removed.length - namedChanged.length - namedRemoved.length
    const parts = []
    if (namedChanged.length) parts.push(`changed ${namedChanged.map(oneLine).join(', ')}`)
    if (namedRemoved.length) parts.push(`removed ${namedRemoved.map(oneLine).join(', ')}`)
    if (rest > 0) parts.push(`and ${rest} more`)
    banners.push(`${TESTS_CHANGED} ${labelText(stage)} (${labelText(label)}): ${parts.join('; ')} — nothing was restored`)
    return banners
  } catch (err) {
    return [notCompared(stage, label, `the test files could not be compared (${reasonOf(err)})`)]
  } finally {
    manifest.testGate.pending = null
    // Read in place: removed now. A snapshot that cannot be removed is refused
    // next time by its tie to the run and the step.
    if (path && from === path) removeFile(path)
  }
}
