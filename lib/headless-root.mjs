// What a headless run reads and holds in its root (spec: headless-run): the lock,
// the run that is open there, the tree and the files a build obeys, the test
// profile, git's identity, and what OpenSpec says of the change.
//
// Every decision over what these return is `lib/headless.mjs`'s. This module reads
// files, asks git and OpenSpec, and writes one file, the lock. It is apart from
// the runner because `interlock run start` honours the same lock, and apart from
// the decisions because those do no I/O.
//
// See run-headless-from-intent-to-commit design.md (D11, D15, D26, D27, D33-D37, D43).

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { hostname } from 'node:os'
import { dirname, join, relative, sep } from 'node:path'
import { runIsOver } from './close-unstarted.mjs'
import {
  CONFIG_FILE,
  isBareConfig,
  LOCK_FILE,
  lockRefusal,
  METRICS_DIR,
  OBEYED_DIRS,
  OBEYED_FILES,
  openRunRefusal,
  PROFILE_FILE,
  profileRefusal
} from './headless.mjs'
import { readGateFile } from './gate-reading.mjs'
import { OPENSPEC_PROVISION, resolveOpenSpec, runOpenSpec } from './openspec-cli.mjs'
import { locateInput, resolveStateHome } from './state-home.mjs'

const RUN_FILE = '.claude/ship/run.json'
const OPENSPEC_TIMEOUT_MS = 60_000
/** Lines of `openspec validate` a stop prints. */
const OPENSPEC_LINES = 8
/** Directories no agent definition or skill text is read from, and that can be very large. */
const NOT_WALKED = new Set(['node_modules', '.git'])
/**
 * What a host loads from the directories a build obeys, and what a hook or a skill can
 * run. Anything else git ignores there is a log, a cache or a state file that a tool
 * writes beside itself, and one that git lists is compared like any other path.
 */
const LOADED = /\.(?:md|[cm]?[jt]s|py|rb|pl|php|lua|sh|bash|zsh|fish|ps1|bat|cmd)$/i
const canRun = path => LOADED.test(path) || (statSync(path, { throwIfNoEntry: false })?.mode & 0o111) !== 0

const sha256 = data => createHash('sha256').update(data).digest('hex')
const posix = path => path.split(sep).join('/')
const codeOf = err => (err && (err.code || err.message)) || String(err)
const firstLine = err => String((err && err.stderr) || (err && err.message) || err).trim().split('\n')[0]

function parsed(text) {
  try {
    return JSON.parse(text)
  } catch {
    return null
  }
}

// --- the tree ----------------------------------------------------------------

/** The hash of a listed path's content; null for one that is gone or has none. */
function hashOf(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false })
  if (stat?.isSymbolicLink()) return sha256(`link:${readlinkSync(path)}`)
  return stat?.isFile() ? sha256(readFileSync(path)) : null
}

/** Every file under `dir`, links followed one time each; none when it is not there. */
function filesUnder(dir, seen = new Set()) {
  const stat = statSync(dir, { throwIfNoEntry: false })
  if (!stat?.isDirectory()) return []
  const real = realpathSync(dir)
  if (seen.has(real)) return []
  seen.add(real)
  const out = []
  for (const name of readdirSync(dir).sort()) {
    if (NOT_WALKED.has(name)) continue
    const path = join(dir, name)
    const at = statSync(path, { throwIfNoEntry: false })
    if (at?.isDirectory()) out.push(...filesUnder(path, seen))
    else if (at?.isFile()) out.push(path)
  }
  return out
}

/**
 * `HEAD`, the branch and every path git reports, each with its content's hash
 * (D15), and three things git does not report: an edit to a path marked
 * `skip-worktree` or `assume-unchanged`, what the build's lanes load where git
 * ignores it, and the test profile of the main checkout when a linked worktree
 * has none of its own.
 *
 * @returns {{entries: Record<string, {status: string, hash: string|null, bare?: boolean}>,
 *   head: string|null, branch: string|null, error: string|null}}
 */
export function readTree(root) {
  const git = (cwd, args) =>
    execFileSync('git', ['--no-optional-locks', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 256 * 1024 * 1024
    })
  let asked = 'git status'
  try {
    // Git names paths from the top of the checkout; the excused directories are
    // named from this root, so the two are brought together here.
    const here = realpathSync(root)
    let top = here
    while (!existsSync(join(top, '.git')) && dirname(top) !== top) top = dirname(top)
    const headers = git(here, ['status', '--porcelain=v2', '--branch', '--untracked-files=no'])
    const header = name => new RegExp(`^# branch\\.${name} (.*)$`, 'm').exec(headers)?.[1] ?? null
    const entries = {}
    const named = path => posix(relative(here, path))
    const keep = (path, hash) => {
      const key = named(path)
      entries[key] = { status: entries[key]?.status ?? '', hash }
    }
    const listed = git(here, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--no-renames'])
    for (const row of listed.split('\0').filter(Boolean)) {
      const path = join(top, row.slice(3))
      entries[named(path)] = { status: row.slice(0, 2), hash: hashOf(path) }
    }
    // `S` is skip-worktree and a small letter is assume-unchanged. A sparse
    // checkout marks every file it leaves out, and those have no content.
    asked = 'git ls-files'
    for (const row of git(top, ['ls-files', '-v', '-z']).split('\0')) {
      if (!/^(?:S|[a-z]) /.test(row)) continue
      const path = join(top, row.slice(2))
      const hash = hashOf(path)
      if (hash !== null) keep(path, hash)
    }
    asked = 'the files a build obeys'
    // Followed through a link: the lanes load the content, wherever it is.
    const obeyed = path => {
      if (statSync(path, { throwIfNoEntry: false })?.isFile()) keep(path, sha256(readFileSync(path)))
    }
    // A lane loads these from every directory between its own and the top.
    for (let dir = here; ; dir = dirname(dir)) {
      for (const file of OBEYED_FILES) obeyed(join(dir, file))
      for (const under of OBEYED_DIRS) for (const file of filesUnder(join(dir, under)).filter(canRun)) obeyed(file)
      if (dir === top || dirname(dir) === dir) break
    }
    const profile = locateProfile(here)
    if (profile.source === 'state-home') obeyed(profile.path)

    const config = entries[CONFIG_FILE]
    if (config?.status === '??') config.bare = isBareConfig(readFileSync(join(here, CONFIG_FILE), 'utf8'))
    return { entries, head: header('oid'), branch: header('head'), error: null }
  } catch (err) {
    return { entries: {}, head: null, branch: null, error: `${asked} failed: ${firstLine(err)}` }
  }
}

/** The names in a directory; one that does not exist is empty, any other failure throws. */
function listing(root, dir, keep = () => true) {
  try {
    return readdirSync(join(root, dir), { withFileTypes: true }).filter(keep).map(entry => entry.name)
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw new Error(`${dir} cannot be read (${codeOf(err)})`)
  }
}

/** The change directories, the metrics files and the tree, or `tree.error` saying what could not be read. */
export function readState(root) {
  try {
    const changes = listing(root, 'openspec/changes', entry => entry.isDirectory())
    const metrics = listing(root, METRICS_DIR)
    return { changes, metrics, tree: readTree(root) }
  } catch (err) {
    return { changes: [], metrics: [], tree: { entries: {}, head: null, branch: null, error: err.message } }
  }
}

/** Every file of a change directory, relative to it. */
export const changePaths = (root, change) => {
  const dir = join(root, 'openspec', 'changes', change)
  return filesUnder(dir).map(path => posix(relative(dir, path)))
}

// --- what is known before the session -------------------------------------------

/** The test profile `run start` would use: the root's, then the main checkout's of a linked worktree. */
function locateProfile(root) {
  return locateInput(root, resolveStateHome(root).home, PROFILE_FILE)
}

/**
 * Why a headless run in this root could not end in a commit, or null. Each of
 * these is known before the session, so none is left to be found after it is paid
 * for: a usable test profile, an OpenSpec that runs, and, for a run that commits,
 * an author and a committer.
 */
export function rootRefusal(root, { commits, env = process.env }) {
  const { path } = locateProfile(root)
  let text = null
  let error = null
  if (path !== null) {
    try {
      text = readFileSync(path, 'utf8')
    } catch (err) {
      error = codeOf(err)
    }
  }
  const profile = profileRefusal({ path, text, error })
  if (profile) return profile

  const openspec = runOpenSpec(['--version'], { cwd: root, env, timeout: OPENSPEC_TIMEOUT_MS })
  if (!openspec.ran || openspec.status !== 0) {
    const why = openspec.reason ?? firstLine(openspec)
    const { source, bin } = resolveOpenSpec({ env })
    // Provisioning beside one that is found first would change nothing.
    const remedy =
      source === 'none'
        ? `run ${OPENSPEC_PROVISION}, or put your own on PATH`
        : `repair ${bin}, or ${source === 'path' ? 'take it off PATH' : 'delete it'} and run ${OPENSPEC_PROVISION}`
    return `openspec does not run here (${why}), and no change can be written or checked without it: ${remedy}`
  }

  if (!commits) return null
  for (const name of ['GIT_AUTHOR_IDENT', 'GIT_COMMITTER_IDENT']) {
    try {
      execFileSync('git', ['var', name], { cwd: root, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (err) {
      const lines = String(err?.stderr || '').split('\n').map(line => line.trim())
      const why = lines.find(line => /^(?:fatal|error):/.test(line)) || firstLine(err)
      return `git has no identity to commit with (git var ${name}: ${why}): set user.name and user.email, or pass --no-commit`
    }
  }
  return null
}

/** Where this environment's OpenSpec is provisioned, or null when there is nowhere. */
export const openspecDataDir = env => resolveOpenSpec({ env }).dataDir

/**
 * The ship run that is open in this root, or null when there is none. A manifest
 * that cannot be read is not "no run".
 *
 * @returns {{change: string|null, runId: string|null, startedAt: string|null, unread: string|null}|null}
 */
export function readOpenRun(root) {
  const none = { change: null, runId: null, startedAt: null }
  let text
  try {
    text = readFileSync(join(root, RUN_FILE), 'utf8')
  } catch (err) {
    return err.code === 'ENOENT' ? null : { ...none, unread: codeOf(err) }
  }
  const manifest = parsed(text)
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return { ...none, unread: 'it is not a run manifest' }
  if (runIsOver(manifest)) return null
  const str = value => (typeof value === 'string' && value ? value : null)
  return { change: str(manifest.change), runId: str(manifest.runId), startedAt: str(manifest.startedAt), unread: null }
}

// --- the lock --------------------------------------------------------------------

/** Whether a process id is one of this machine's: true, false, or null for no usable id. */
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    // Another user's process answers EPERM: it is there.
    return err.code !== 'ESRCH'
  }
}

/**
 * What tells a process from a later one that was given its id: when it started, in the
 * system's own words. Null where the system does not say.
 */
export function birthOf(pid) {
  try {
    // The 22nd field, counted from behind the name, which can hold a space or a bracket.
    return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').pop().split(' ')[19] ?? null
  } catch {
    // Not Linux, or no such process.
  }
  try {
    const env = { ...process.env, LC_ALL: 'C', TZ: 'UTC' }
    return execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim() || null
  } catch {
    return null
  }
}

/**
 * Whether a process the lock names is there: `there` is true, false, or null when this
 * machine cannot tell. An id counts on its own machine and in its own container only,
 * and there a later process can have it. `sure` says that the start was compared too.
 */
function whereabouts({ pid, birth, host }) {
  const here = host === null || host === hostname()
  const found = alive(pid)
  const now = found && birth ? birthOf(pid) : null
  if (now === null) return { there: here ? found : null, sure: false }
  return now === birth ? { there: true, sure: true } : { there: here ? false : null, sure: here }
}

/** What the lock names, and whether each of its processes is there; null when there is no lock. */
function readLock(root) {
  let text
  try {
    text = readFileSync(join(root, LOCK_FILE), 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    text = ''
  }
  const held = parsed(text)
  const { pid = null, startedAt = null, host = null, birth = null, sessionPid = null, sessionBirth = null } =
    held && typeof held === 'object' ? held : {}
  const runner = whereabouts({ pid, birth, host })
  return {
    pid,
    startedAt,
    host: host === hostname() ? null : host,
    alive: runner.there,
    sure: runner.sure,
    sessionPid,
    sessionAlive: whereabouts({ pid: sessionPid, birth: sessionBirth, host }).there
  }
}

/**
 * Take the lock with an exclusive write (D27), or say why not. A run that is open
 * in the root refuses it too: `run start` would replace that run's manifest.
 *
 * @returns {string|null} the refusal, or null when the lock is this process's
 */
export function takeLock(root) {
  const path = join(root, LOCK_FILE)
  try {
    mkdirSync(dirname(path), { recursive: true })
    const holder = { pid: process.pid, startedAt: new Date().toISOString(), host: hostname(), birth: birthOf(process.pid) }
    writeFileSync(path, `${JSON.stringify(holder)}\n`, { flag: 'wx' })
  } catch (err) {
    if (err.code !== 'EEXIST' || !existsSync(path)) {
      return `${dirname(LOCK_FILE)} cannot be written (${codeOf(err)}), so ${LOCK_FILE} was not taken`
    }
    return lockRefusal(readLock(root) ?? {})
  }
  const open = readOpenRun(root)
  if (!open) return null
  dropLock(root)
  return openRunRefusal(open)
}

const ownLock = root => {
  try {
    const held = parsed(readFileSync(join(root, LOCK_FILE), 'utf8'))
    return held?.pid === process.pid ? held : null
  } catch {
    return null
  }
}

/** Add the spec session that has started to this process's lock. A lock that is gone or another's is left. */
export function noteInLock(root, { sessionPid, sessionId }) {
  const held = ownLock(root)
  if (!held) return
  const session = { sessionPid, sessionBirth: birthOf(sessionPid), sessionId }
  writeFileSync(join(root, LOCK_FILE), `${JSON.stringify({ ...held, ...session })}\n`)
}

/** Remove the lock when it is this process's own. */
export function dropLock(root) {
  if (ownLock(root)) rmSync(join(root, LOCK_FILE), { force: true })
}

/**
 * Why another ship run cannot start in this root, or null: a headless run is at
 * work in it. Only one whose runner is there counts. A lock its runner left stops
 * the next headless run and no ship, because an orphaned session writes a change
 * and starts nothing.
 */
export function headlessAtWork(root) {
  const held = readLock(root)
  if (!held || held.alive !== true || held.pid === process.pid) return null
  return (
    `a headless run is at work in this checkout (pid ${held.pid}, started ${held.startedAt ?? 'not known'}, ${LOCK_FILE}), ` +
    'and a second run would replace its state: wait for it to end, or run this one in a git worktree of its own' +
    (held.sure ? '' : `. When pid ${held.pid} is no interlock-run, that run was killed: delete the file`)
  )
}

// --- after the session -------------------------------------------------------------

/**
 * What `openspec validate <change>` answers: `{ok: true}`, `{ok: false, lines}`
 * with what it printed, or `{ok: false, reason}` when it could not be run.
 */
export function validateChange(root, change, { env = process.env } = {}) {
  // By type, because a living capability can have the change's name.
  const answer = runOpenSpec(['validate', change, '--type', 'change'], { cwd: root, env, timeout: OPENSPEC_TIMEOUT_MS })
  if (!answer.ran) return { ok: false, reason: answer.reason }
  if (answer.status === 0) return { ok: true }
  const lines = `${answer.stdout}\n${answer.stderr}`.split('\n').map(line => line.trim()).filter(Boolean)
  const errors = lines.filter(line => /\[ERROR\]|^error/i.test(line))
  return { ok: false, lines: (errors.length ? errors : lines).slice(0, OPENSPEC_LINES) }
}

/**
 * Who read the change at the gate that left this findings file, as `interlock
 * gate` recorded it, or null. The record is in the root's metrics directory, or in
 * the main checkout's for a linked worktree.
 */
function reviewerOf(root, change, findings) {
  const prefix = `review-${change}-`
  for (const home of new Set([root, resolveStateHome(root).home])) {
    let names = []
    try {
      names = readdirSync(join(home, METRICS_DIR)).filter(name => name.startsWith(prefix) && name.endsWith('.json'))
    } catch {
      // No record there: the banner says that no reader is recorded.
    }
    for (const name of names.sort().reverse()) {
      let record = null
      try {
        record = parsed(readFileSync(join(home, METRICS_DIR, name), 'utf8'))
      } catch {
        // The next record may still name the file.
      }
      if (record?.findings === findings) return typeof record.reviewer === 'string' ? record.reviewer : null
    }
  }
  return null
}

/** What this run's gate found and who read the change: `{file, gate, reviewer}` for `reviewBanner`. */
export const readReview = (root, change, file) => ({ file, gate: readGateFile(root, file), reviewer: reviewerOf(root, change, file) })
