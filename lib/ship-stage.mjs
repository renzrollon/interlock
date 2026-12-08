// The stage marker — the one channel from a ship run to the stateless
// `PreToolUse` guards that fire in a different process.
//
// A hook cannot ask the workflow "what stage are we in". It shares no memory
// with `workflows/ship.js`, it is spawned per tool call, and env vars do not
// survive across the separate subagent processes the workflow spawns. The only
// thing that reliably spans the run process and the hook process is the
// filesystem. So the run PUBLISHES its stage to a file, and the guard READS it.
//
// Three properties are load-bearing, and they mirror lib/doctor.mjs's own:
//
//   1. NEVER THROWS. A guard whose own crash blocks a tool call is worse than
//      no guard. Every function here collapses a failure to a value: a write
//      error returns a warning object, an absent or malformed marker reads back
//      as `{ stage: 'unknown' }`. The caller decides; this module never throws
//      the decision away as an exception.
//
//   2. AN UNKNOWN IS NOT A STAGE. A marker that is absent, unparseable, carries
//      a stage outside the known set, or is stale resolves to `stage: 'unknown'`
//      — never to the nearest known stage. The edit guards fail OPEN on unknown
//      (see the stage-guard spec): treating a marker we could not trust as a
//      real stage is exactly the false-positive that would brick ordinary TDD
//      the moment the plugin is installed.
//
//   3. STALENESS NARROWS, IT DOES NOT CLOSE. A run that is killed before it can
//      clear its marker leaves the file behind. Two signals catch that orphan:
//      `pid` (is the run's process still alive?) and `index` (is this marker's
//      write count the current run's, or one an abandoned run left?). Neither is
//      trusted alone — pids recycle, and an index has no meaning without a
//      caller that knows the current run's count — but together they narrow the
//      window in which a leftover `remediation` marker could spuriously block an
//      edit in a later session. They do not close it, and the guards' fail-open
//      default is what makes that residual window safe rather than harmful.
//
// WHO WRITES IT. Not a driver. `lib/prompts/stage.mjs` renders the publish
// fragment from THIS module's own `stagePath`, `MARKER_FIELDS` and `STAGES`, and
// the agent performing each step writes the file as it enters the stage — so the
// path and JSON shape have exactly one definition, here, and no driver carries a
// second copy of them. `test/spine/ship-stage-drift.test.mjs` asserts that: it
// fails if any driver declares a marker literal at all.
//
// WHO CLEARS IT. `runClose` in `lib/run.mjs`, on every terminal path — the
// program routes a halt through `run close --halt` and both drivers' `stop()`
// call it, so the clean close and the halt clear the same way. A clear that
// fails is spoken as a degradation, never as an exit code: the marker is a guard
// input, not a gate.

import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, sep } from 'node:path'

/** The stages a run publishes. A marker holding anything else reads as unknown. */
export const STAGES = Object.freeze(['implement', 'verify', 'review', 'remediation', 'fix-tests', 'commit'])

/** The fields a marker carries. The workflow's duplicated literal must match. */
export const MARKER_FIELDS = Object.freeze(['stage', 'change', 'index', 'pid'])

/** Root of the per-run state tree the doctor already probes for writability. */
export const SHIP_DIR = join('.claude', 'ship')

/** The marker filename under `<SHIP_DIR>/<change>/`. */
export const MARKER_FILE = 'stage.json'

/** The reading returned whenever no trustworthy stage can be established. */
export const UNKNOWN = Object.freeze({ stage: 'unknown' })

/**
 * The marker path for a change: `.claude/ship/<change>/stage.json`, rooted at
 * `root` (default cwd). The only derivation of it: `lib/prompts/stage.mjs`
 * renders the agent's publish fragment from this function, and the drift test
 * fails if a driver ever declares the path as a literal of its own.
 */
export function stagePath(change, root = '.') {
  return join(root, SHIP_DIR, String(change), MARKER_FILE)
}

/** Is `pid` a live process? A probe, not a gate — any error resolves to a boolean. */
function processAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    // Signal 0 performs the permission/existence check without delivering a
    // signal. ESRCH means no such process; EPERM means it exists but is not
    // ours, which for a liveness question still counts as alive.
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err && err.code === 'EPERM'
  }
}

/**
 * Publish `stage` for `change`. Reads any existing marker to advance `index`
 * monotonically, then writes `{ stage, change, index, pid }`. Records `pid` as
 * this process's id — in a ship run the writer is a step agent whose parent is
 * the run session, so the recorded pid is alive for the run and dead once the
 * session ends, which is the signal a later session uses to reject an orphan.
 *
 * Never throws. On any filesystem error returns `{ ok: false, warning }` so the
 * run can record a non-fatal note and continue — the marker is a guard input,
 * not a gate the run itself depends on.
 *
 * @returns {{ ok: true, marker: object } | { ok: false, warning: string }}
 */
export function writeStage(change, stage, opts = {}) {
  const root = opts.root || '.'
  const pid = Number.isInteger(opts.pid) ? opts.pid : process.pid
  const path = stagePath(change, root)
  let index = 1
  try {
    const prior = readMarkerFile(path)
    if (prior && Number.isInteger(prior.index) && prior.index > 0) index = prior.index + 1
  } catch {
    // A prior marker we cannot read is not a reason to refuse to write a new
    // one — start the counter fresh rather than throw.
    index = 1
  }
  const marker = { stage, change, index, pid }
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, JSON.stringify(marker) + '\n')
    return { ok: true, marker }
  } catch (err) {
    return { ok: false, warning: `stage marker unwritable at ${path}: ${(err && err.message) || String(err)}` }
  }
}

/** Read and parse one marker file. Returns null on absence or malformed JSON. */
function readMarkerFile(path) {
  let raw
  try {
    raw = readFileSync(path, 'utf8')
  } catch {
    return null
  }
  try {
    const value = JSON.parse(raw)
    return value && typeof value === 'object' ? value : MALFORMED
  } catch {
    return MALFORMED
  }
}

// A marker file that exists but does not parse to an object. Still an unknown
// stage, but said: hooks/stage-guard asks the guard to record it was unreadable.
const MALFORMED = Object.freeze({ malformed: true })

/**
 * Read the current ship stage, for a guard that knows only the filesystem.
 *
 * With no change name (the hook's situation) it scans `.claude/ship/*` for
 * markers and returns the freshest live one. A marker is LIVE when its `pid` is
 * still a running process; a marker whose process is gone is treated as an
 * orphan and ignored. Among live markers the highest `index` wins — that is the
 * most recent transition. When a caller knows the current run's write count it
 * passes `minIndex`, and any marker whose `index` is below it is rejected as a
 * leftover from an earlier run.
 *
 * Returns `{ stage: 'unknown' }` when nothing trustworthy is found: no marker,
 * malformed marker, unrecognized stage value, dead pid, or stale index. Never
 * throws — a scan that blows up is an unknown stage, not an exception.
 *
 * @param {object} [opts]
 * @param {string} [opts.root]         project root (default cwd)
 * @param {string} [opts.change]       read only this change's marker
 * @param {number} [opts.minIndex]     reject markers whose index is below this
 * @param {(pid:number)=>boolean} [opts.isAlive]  liveness probe (injected in tests)
 * `path` is the repo-relative POSIX path of the marker file it read, built from
 * `SHIP_DIR`, the directory entry name and `MARKER_FILE` — never re-derived from
 * the marker's own `change` field, so a hand-written marker without one (or one
 * stored under another directory) still names the file that is really on disk.
 *
 * @returns {{ stage: string, change?: string, index?: number, pid?: number, path?: string, reason?: string }}
 */
export function readStage(opts = {}) {
  const root = opts.root || '.'
  const isAlive = typeof opts.isAlive === 'function' ? opts.isAlive : processAlive
  const minIndex = Number.isInteger(opts.minIndex) ? opts.minIndex : null

  let paths
  try {
    if (opts.change) {
      paths = [{ name: String(opts.change), file: stagePath(opts.change, root) }]
    } else {
      const base = join(root, SHIP_DIR)
      if (!existsSync(base)) return { ...UNKNOWN }
      paths = readdirSync(base, { withFileTypes: true })
        .filter(e => e.isDirectory())
        .map(e => ({ name: e.name, file: join(base, e.name, MARKER_FILE) }))
    }
  } catch {
    return { ...UNKNOWN }
  }

  let best = null
  let unreadable = null
  for (const { name, file } of paths) {
    const found = readMarkerFile(file)
    if (!found) continue
    const path = join(SHIP_DIR, name, MARKER_FILE).split(sep).join('/')
    if (found === MALFORMED) {
      if (!unreadable) unreadable = path
      continue
    }
    const marker = { ...found, path }
    if (!STAGES.includes(marker.stage)) continue // unrecognized stage → not a match
    if (!Number.isInteger(marker.index) || marker.index <= 0) continue
    if (minIndex !== null && marker.index < minIndex) continue // stale: behind the current run
    if (!isAlive(marker.pid)) continue // orphaned: the run that wrote it is gone
    if (!best || marker.index > best.index) best = marker
  }

  if (!best) {
    return unreadable
      ? { ...UNKNOWN, path: unreadable, reason: `stage marker ${unreadable} is unreadable (not a JSON object)` }
      : { ...UNKNOWN }
  }
  return { stage: best.stage, change: best.change, index: best.index, pid: best.pid, path: best.path }
}

/**
 * The recovery a stopped run still owes: the marker file it left and the one
 * command that clears it. Pure — the guard that names the way out builds its
 * text from this, so no caller carries a literal marker path or close command
 * of its own. `markerPath` is the path `readStage` returned, normalised to `/`.
 *
 * @param {string} markerPath
 * @returns {{ markerPath: string, command: string }}
 */
// One directory name: no separator, no `..`, nothing a shell or a path reads twice.
const SAFE_CHANGE = /^[A-Za-z0-9._-]+$/

/** Whether `name` is one directory name under openspec/changes, and not the archive. */
export function isChangeName(name) {
  return typeof name === 'string' && SAFE_CHANGE.test(name) && name !== '.' && name !== '..' && name !== 'archive'
}

/**
 * Whether `path` is a marker path a denial may quote: `.claude/ship/<name>/stage.json`
 * with `<name>` one plain directory name. `readStage` builds the path from the
 * directory entry as it is on disk, and a name carrying a newline or free text
 * would print as a line of its own in the reason the model reads.
 */
export function isPlainMarkerPath(path) {
  const m = typeof path === 'string' ? /^\.claude\/ship\/([^/]+)\/stage\.json$/.exec(path) : null
  return Boolean(m) && isChangeName(m[1])
}

export function owedClose(markerPath) {
  return {
    markerPath: String(markerPath).split('\\').join('/'),
    command: 'interlock run close --halt "<reason>"'
  }
}

/**
 * Remove a change's marker. Called on every terminal path of a run so no stage
 * leaks into the next session. Never throws — an already-absent marker is
 * success, and a marker we cannot delete becomes a warning, not a crash.
 *
 * @returns {{ ok: true } | { ok: false, warning: string }}
 */
export function clearStage(change, opts = {}) {
  const path = stagePath(change, opts.root || '.')
  try {
    rmSync(path, { force: true })
    return { ok: true }
  } catch (err) {
    return { ok: false, warning: `stage marker not cleared at ${path}: ${(err && err.message) || String(err)}` }
  }
}

// Kept for callers that want to know a marker exists without interpreting it.
export function markerExists(change, root = '.') {
  try {
    return statSync(stagePath(change, root)).isFile()
  } catch {
    return false
  }
}
