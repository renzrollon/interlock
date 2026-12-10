// The test gate watch (keep-the-test-gate-out-of-reach, design §1-§4).
//
// `guard-tests` denies an Edit or Write to a test file in `remediation` and
// `fix-tests`, and sees nothing else: a shell write, a window in which the stage
// marker was not published, an inter-wave fix attempt, a profile rewritten under
// the run. The run compares both itself and says what it found, in banners only:
//
// - `recordProfile` records, at `run start`, a digest of the test profile and
//   each check command and working directory the verification planner reads;
// - `checkProfile` compares the profile with that record at every check;
// - `openGuarded` snapshots the existing test files when a guarded stage opens;
// - `closeGuarded` compares them at the next `run` subcommand.
//
// Each of the four returns banner strings and never throws: a failure inside it
// becomes a `TEST GATE NOT COMPARED:` banner. Nothing is halted or restored, and
// no step's action changes. This module does not import the run program; the
// caller passes the label a banner names its check or round by (D19).

import { createHash } from 'node:crypto'
import {
  closeSync,
  constants as FS,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readSync,
  renameSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { dirname, join } from 'node:path'
import { LIMITS } from './limits.mjs'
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
/** The `spoken` entry of a record defaulted for a run an earlier release started (D18). */
const ABSENT = 'absent'

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
const reasonOf = err => oneLine((err && err.message) || err || 'unknown error')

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
 * The `{ key, text }` list of the check commands and working directories the
 * planner reads from a profile, sorted by key. A non-string is left out.
 */
export function profileCommands(profile) {
  if (!isObject(profile)) return []
  const out = []
  for (const section of PROFILE_SECTIONS) {
    const value = profile[section]
    if (!isObject(value)) continue
    for (const field of ['command', 'cwd']) {
      if (typeof value[field] === 'string') out.push({ key: `${section}.${field}`, text: value[field] })
    }
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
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
 * (D14). No path, or a file that cannot be read, records `profile: null`; a file
 * that reads and does not parse records its digest with no commands and roots.
 */
export function recordProfile(root, manifest) {
  try {
    const left = snapshotPath(root)
    if (left) rmSync(left, { force: true })
    if (!isObject(manifest)) return []
    let profile = null
    const path = manifest.testProfilePath
    if (typeof path === 'string' && path) {
      let bytes = null
      try {
        bytes = readFileSync(path)
      } catch {
        bytes = null
      }
      if (bytes) {
        let parsed = null
        try {
          parsed = JSON.parse(bytes.toString('utf8'))
        } catch {
          parsed = null
        }
        const usable = isObject(parsed)
        profile = {
          path,
          sha256: sha256(bytes),
          commands: usable ? profileCommands(parsed) : [],
          roots: usable ? testRootsFromProfile(parsed).roots : []
        }
      }
    }
    manifest.testGate = { profile, spoken: [], pending: null }
    return []
  } catch (err) {
    return [notCompared('test profile', 'run start', `the profile could not be recorded (${reasonOf(err)})`)]
  }
}

/** What changed between the recorded commands and the profile as it parses now. */
function commandChanges(recorded, parsed) {
  const before = new Map((Array.isArray(recorded) ? recorded : []).filter(isObject).map(c => [c.key, c.text]))
  const after = new Map(profileCommands(parsed).map(c => [c.key, c.text]))
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort()
  const side = (map, key) => (map.has(key) ? `"${cut(map.get(key))}"` : '(absent)')
  return keys
    .filter(key => before.get(key) !== after.get(key))
    .map(key => `${oneLine(key)} was ${side(before, key)}, now ${side(after, key)}`)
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

    let bytes = null
    let state
    try {
      bytes = readFileSync(recorded.path)
      state = sha256(bytes)
    } catch (err) {
      state = err && err.code === 'ENOENT' ? 'removed' : 'unreadable'
    }
    if (state === recorded.sha256 || gate.spoken.includes(state)) return []
    gate.spoken.push(state)

    let detail
    if (state === 'removed') detail = 'the file was removed'
    else if (state === 'unreadable') detail = 'the file could not be read'
    else {
      let parsed = null
      try {
        parsed = JSON.parse(bytes.toString('utf8'))
      } catch {
        parsed = null
      }
      if (!isObject(parsed)) detail = 'the file no longer parses'
      else {
        const changes = commandChanges(recorded.commands, parsed)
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

/** Each listed path that is a test file under the recorded roots and a regular file now. */
function testFilesListed(root, listing, roots) {
  const seen = new Set()
  const kept = []
  for (const raw of listing.split('\0')) {
    const rel = raw.replace(/\\/g, '/')
    if (!rel || seen.has(rel)) continue
    seen.add(rel)
    const abs = join(root, rel)
    if (!isTestPath(abs, roots, root)) continue
    let stat
    try {
      stat = lstatSync(abs)
    } catch {
      continue
    }
    if (stat.isFile()) kept.push({ path: rel, size: stat.size })
  }
  return kept.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

/**
 * The digest of `abs` and the bytes read for it, when it is a regular file of
 * at most `maxBytes` bytes. Otherwise `{ sha256: null, bytes: 0 }`, and the
 * file is not read.
 *
 * The agent in a guarded stage is the party being watched, and it can swap a
 * snapshotted test file for a FIFO, a device or a symlink. So the file is
 * opened without following a symlink and without blocking on a FIFO, and it is
 * checked on the open descriptor before anything is read. A plain
 * `readFileSync` would block forever on a FIFO, read `/dev/zero` without end,
 * or hash a file outside the root through a link. At most the size the
 * descriptor reports is read, so a file that grows while it is read cannot
 * extend the read. A null digest differs from any digest the snapshot
 * recorded, so a file replaced this way reads as changed.
 */
function digestOf(abs, maxBytes) {
  const none = { sha256: null, bytes: 0 }
  let fd
  try {
    fd = openSync(abs, FS.O_RDONLY | (FS.O_NOFOLLOW ?? 0) | (FS.O_NONBLOCK ?? 0))
  } catch {
    return none
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || !(stat.size <= maxBytes)) return none
    const buf = Buffer.alloc(stat.size)
    let got = 0
    while (got < stat.size) {
      const n = readSync(fd, buf, got, stat.size - got, null)
      if (n === 0) break
      got += n
    }
    return { sha256: sha256(buf.subarray(0, got)), bytes: got }
  } catch {
    return none
  } finally {
    try {
      closeSync(fd)
    } catch {
      // the descriptor is the lesser problem; the digest is already decided
    }
  }
}

/** Digests each path under one shared byte budget: a file past what is left is not read. */
function digestsWithin(budget) {
  let left = budget
  return abs => {
    const { sha256: digest, bytes } = digestOf(abs, left)
    left -= bytes
    return digest
  }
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
      const why = gate.spoken.includes(ABSENT)
        ? 'no test file is identified for a run an earlier release started'
        : 'the run has no test profile, so no test file is identified'
      banners.push(notCompared(stage, label, why))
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
    const kept = testFilesListed(root, listing, roots)
    const bytes = kept.reduce((sum, f) => sum + f.size, 0)
    const over = []
    if (kept.length > LIMITS.maxWatchedTestFiles) over.push(`maxWatchedTestFiles ${LIMITS.maxWatchedTestFiles}`)
    if (bytes > LIMITS.maxWatchedTestBytes) over.push(`maxWatchedTestBytes ${LIMITS.maxWatchedTestBytes}`)
    if (over.length) {
      banners.push(
        notCompared(stage, label, `${kept.length} test files, ${bytes} bytes, is over the published bound (${over.join(', ')})`)
      )
      return banners
    }

    const stageIndex = Number.isInteger(manifest.stageIndex) ? manifest.stageIndex : null
    const pending = { stage: labelText(stage), label: labelText(label), stageIndex }
    const digest = digestsWithin(LIMITS.maxWatchedTestBytes)
    const snapshot = {
      schema: SNAPSHOT_SCHEMA,
      runId: manifest.runId ?? null,
      ...pending,
      takenAt: new Date().toISOString(),
      files: kept.map(f => ({ path: f.path, sha256: digest(join(root, f.path)) }))
    }
    const path = snapshotPath(root)
    const tmp = `${path}.${process.pid}.tmp`
    try {
      mkdirSync(dirname(path), { recursive: true })
      writeFileSync(tmp, JSON.stringify(snapshot) + '\n')
      renameSync(tmp, path)
    } catch (err) {
      try {
        rmSync(tmp, { force: true })
      } catch {
        // the temporary file is the lesser problem; the banner says the write failed
      }
      banners.push(notCompared(stage, label, `the snapshot could not be written (${reasonOf(err)})`))
      return banners
    }
    gate.pending = pending
    return banners
  } catch (err) {
    banners.push(notCompared(stage, label, `the test files could not be snapshotted (${reasonOf(err)})`))
    return banners
  }
}

// --- the comparison (§4) -------------------------------------------------

function readSnapshot(path) {
  let text
  try {
    text = readFileSync(path, 'utf8')
  } catch (err) {
    return { why: err && err.code === 'ENOENT' ? 'absent' : 'unreadable' }
  }
  try {
    const value = JSON.parse(text)
    return isObject(value) && Array.isArray(value.files) ? { value } : { why: 'unreadable' }
  } catch {
    return { why: 'unreadable' }
  }
}

/**
 * At the next `run` subcommand after a guarded step, and at a close: read each
 * test file of the pending snapshot again and name the changed and removed
 * ones. Needs no listing, so it works on a host with no git. The snapshot file
 * is removed and `pending` cleared whatever was found: one stage is compared one
 * time. Returns an empty list when nothing is pending.
 */
export function closeGuarded(ctx, manifest) {
  if (!isObject(manifest) || !isObject(manifest.testGate) || !isObject(manifest.testGate.pending)) return []
  const pending = manifest.testGate.pending
  const { stage, label } = pending
  const root = isObject(ctx) && typeof ctx.root === 'string' && ctx.root ? ctx.root : null
  const path = snapshotPath(root)
  try {
    if (!path) return [notCompared(stage, label, 'the snapshot is unreadable (the run root is unknown)')]
    const { value: snap, why } = readSnapshot(path)
    if (!snap) return [notCompared(stage, label, `the snapshot is ${why}`)]
    const mine =
      snap.runId === (manifest.runId ?? null) &&
      snap.stage === stage &&
      snap.label === label &&
      snap.stageIndex === pending.stageIndex
    if (!mine) return [notCompared(stage, label, "the snapshot is not this step's")]

    const before = snap.files.filter(f => isObject(f) && typeof f.path === 'string')
    // The same bound the snapshot was taken under: the files read again share
    // one byte budget, and an entry that is no longer a regular file is changed
    // and is not read.
    const digest = digestsWithin(LIMITS.maxWatchedTestBytes)
    const now = []
    for (const entry of before) {
      const abs = join(root, entry.path)
      let stat = null
      try {
        stat = lstatSync(abs)
      } catch (err) {
        if (err && err.code === 'ENOENT') continue
      }
      now.push({ path: entry.path, sha256: stat && stat.isFile() ? digest(abs) : null })
    }
    const { changed, removed } = diffSnapshots(before, now)
    if (!changed.length && !removed.length) return []

    const cap = LIMITS.watchedTestPathsNamed
    const namedChanged = changed.slice(0, cap)
    const namedRemoved = removed.slice(0, Math.max(0, cap - namedChanged.length))
    const rest = changed.length + removed.length - namedChanged.length - namedRemoved.length
    const parts = []
    if (namedChanged.length) parts.push(`changed ${namedChanged.map(oneLine).join(', ')}`)
    if (namedRemoved.length) parts.push(`removed ${namedRemoved.map(oneLine).join(', ')}`)
    if (rest > 0) parts.push(`and ${rest} more`)
    return [`${TESTS_CHANGED} ${labelText(stage)} (${labelText(label)}): ${parts.join('; ')} — nothing was restored`]
  } catch (err) {
    return [notCompared(stage, label, `the test files could not be compared (${reasonOf(err)})`)]
  } finally {
    manifest.testGate.pending = null
    try {
      if (path) rmSync(path, { force: true })
    } catch {
      // a snapshot that cannot be removed is refused next time by its runId tie
    }
  }
}
