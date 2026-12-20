// The run evidence record: the content of each path a ship run changed and the run's final
// verdict, committed beside its change so the statement survives a rebase and a clone is all a
// check needs (spec: ship/run-evidence, review/pipeline-evidence; design sections 2 to 4 of
// carry-run-evidence-to-the-merge).
//
//   untrackedAtStart  what was untracked when the run began: the person's files, which the
//                     record leaves out because it is committed and they are not.
//   writeRunEvidence  writes `openspec/changes/<change>/evidence/<runId>.json` once, after the
//                     last step that writes files. It never throws: a refusal is a reason.
//   placePaths        pure: which record decides each changed path, and what it says.
//   checkEvidence     the one reader of records. It reads git objects and nothing on disk.
//
// `verified` claims one thing: the content at the head is the content a record lists. It does not
// claim a suite passed, that the merge base was verified, or that a run wrote the record.

import { execFileSync } from 'node:child_process'
import { lstatSync, mkdirSync, readFileSync, readlinkSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { LIMITS } from './limits.mjs'
import { isSafeId } from './run-log.mjs'
import { redProofEvent } from './run-red-proof.mjs'
import { isChangeName } from './ship-stage.mjs'
import { cliVersion } from './version.mjs'

export const RUN_EVIDENCE_SCHEMA = 'interlock.run-evidence/1'
export const EVIDENCE_CHECK_SCHEMA = 'interlock.evidence-check/1'
/** The banner a run pushes when it could not write a record. */
export const RUN_EVIDENCE_BANNER_PREFIX = 'RUN EVIDENCE NOT WRITTEN:'

const RECORD_PATH = /^openspec\/changes\/(?:archive\/(\d{4}-\d{2}-\d{2})-([^/]+)|([^/]+))\/evidence\/([^/]+)\.json$/

/** The change and run a record's path names, or null when the path is not a record's. */
function recordOf(path) {
  const m = RECORD_PATH.exec(path)
  if (!m) return null
  const change = m[2] ?? m[3]
  if (m[3] === 'archive') return null
  return { change, runId: m[4] }
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const firstLine = e =>
  String(e?.stderr || e?.message || e || 'unknown error')
    .trim()
    .split('\n')
    .find(l => l.trim()) || 'unknown error'

/** git's stdout, throwing on failure. */
function defaultGitText(root, args, { input } = {}) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    input,
    maxBuffer: 256 * 1024 * 1024,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
  })
}

const nulSplit = text => String(text).split('\0').filter(Boolean)

// --- writing -----------------------------------------------------------------------------

function pick(value, keys) {
  if (!isObject(value)) return null
  return Object.fromEntries(keys.map(k => [k, value[k] ?? null]))
}

function readVerdict(workDir, runId) {
  let parsed
  try {
    parsed = JSON.parse(readFileSync(join(workDir, 'verify-final.json'), 'utf8'))
  } catch {
    return null
  }
  return isObject(parsed) && typeof runId === 'string' && parsed.runId === runId ? parsed : null
}

/** `{ status, path }` per entry, both sides of a rename, as the run's own observed-path reader takes them. */
function statusEntries(gitText, top) {
  const fields = nulSplit(gitText(top, ['status', '--porcelain', '-z', '--untracked-files=all']))
  const entries = []
  for (let i = 0; i < fields.length; i += 1) {
    const field = fields[i]
    if (field.length < 4) continue
    const status = field.slice(0, 2)
    entries.push({ status, path: field.slice(3) })
    if (/[RC]/.test(status) && fields[i + 1]) {
      entries.push({ status, path: fields[i + 1] })
      i += 1
    }
  }
  return entries
}

const topOf = (gitText, root) => gitText(root, ['rev-parse', '--show-toplevel']).trim() || root

// --- what is the person's and not the run's --------------------------------------------------

/** The run's own work files. A repository that does not ignore them still never commits them. */
const isRunState = path => path.startsWith('.claude/ship/')

// Short on purpose: `test/spine/package.test.mjs` lets no shipped file spell a tool's own key file.
const SECRET_NAME = /^(?:\.env(?:\..+)?|.+\.(?:pem|key|p12|pfx)|id_(?:rsa|dsa|ecdsa|ed25519))$/i
const ENV_TEMPLATE = /^\.env\.(?:example|sample|template|dist|defaults?)$/i

/** A file name that by custom holds a secret. A committed template of one (`.env.example`) is not. */
const isSecretName = path => {
  const name = path.slice(path.lastIndexOf('/') + 1)
  return SECRET_NAME.test(name) && !ENV_TEMPLATE.test(name)
}

/** Untracked paths that are neither the run's work files nor the change's own directory, sorted. */
const listUntracked = (gitText, root, change) =>
  statusEntries(gitText, topOf(gitText, root))
    .filter(e => e.status === '??' && !isRunState(e.path) && !e.path.startsWith(`openspec/changes/${change}/`))
    .map(e => e.path)
    .sort()

/**
 * The files untracked when a run starts, for the run manifest: `{ paths, reason }`, `paths` null
 * with the reason when they cannot be known. Never throws.
 *
 * - The change's own directory is left out of the list: its artifacts are often still uncommitted
 *   when a ship starts, and the run's commit takes them.
 * - A run that follows one of the same change that made no commit keeps that run's list. What the
 *   earlier run created is untracked now, and it is the run's work, not the person's. A run that did
 *   not halt and whose start commit is no longer the head had its work committed by the person, so
 *   its list is not kept.
 * - Only what the earlier run saw is its work. The earlier manifest's `untrackedSeen` is the list at
 *   that run's last step and at its close; a file untracked now and in neither list appeared after
 *   the run stopped, so it is the person's and joins the list. When `untrackedSeen` is there and is
 *   not a list, what the run saw is not known and nothing of its list is kept. A manifest with no
 *   such key (none that `run start` writes) keeps the earlier list as it is.
 */
export function untrackedAtStart(root, manifest, prior, deps) {
  const { change, startSha } = manifest
  const follows =
    isObject(prior) && prior.change === change && prior.commit?.ok !== true &&
    (prior.halted || prior.startSha === startSha) && Array.isArray(prior.untracked?.paths)
  if (follows && prior.untrackedSeen === undefined) return { paths: prior.untracked.paths, reason: null }
  try {
    const gitText = deps?.gitText ?? defaultGitText
    let paths = listUntracked(gitText, root, change)
    if (follows && Array.isArray(prior.untrackedSeen)) {
      const seen = new Set(prior.untrackedSeen)
      paths = [...new Set([...prior.untracked.paths, ...paths.filter(p => !seen.has(p))])].sort()
    }
    if (paths.length > LIMITS.maxEvidencePaths) {
      return { paths: null, reason: `${paths.length} is over the bound of ${LIMITS.maxEvidencePaths}` }
    }
    return { paths, reason: null }
  } catch (e) {
    return { paths: null, reason: `git could not list them: ${firstLine(e)}` }
  }
}

/**
 * The files untracked now, for the manifest's `untrackedSeen`: what a later run of the same change
 * may take as this run's work. Null when they cannot be known or are over the bound. Never throws.
 */
export function untrackedSeen(root, manifest, deps) {
  try {
    const paths = listUntracked(deps?.gitText ?? defaultGitText, root, manifest?.change)
    return paths.length > LIMITS.maxEvidencePaths ? null : paths
  } catch {
    return null
  }
}

/**
 * Note on the manifest what is untracked at this step (`untrackedSeen`), for a later run of the
 * same change. `run start`, every step and the close call it. Only a run that listed its start is
 * noted, so a manifest of another shape is left as it was.
 */
export function noteSeen(root, manifest, deps) {
  if (isObject(manifest) && Array.isArray(manifest.untracked?.paths)) manifest.untrackedSeen = untrackedSeen(root, manifest, deps)
}

/** The paths a task reported it changed, and the compound-notes table: the run's work wherever it began. */
function namedByRun(state, manifest) {
  const reported = isObject(state?.reportedPaths) ? Object.values(state.reportedPaths).flat() : []
  return new Set([...reported, manifest.notesPath].filter(p => typeof p === 'string').map(p => p.replace(/^(?:\.\/)+/, '')))
}

/**
 * The paths the record must not list, with a count of each kind for the note. Only a path the start
 * commit does not hold can be one: a tracked file's name and content are in git already.
 */
function leaveOut(entries, before, named) {
  const paths = new Set()
  let untracked = 0
  let secret = 0
  for (const { status, path } of entries) {
    if (paths.has(path) || !(status === '??' || status.includes('A'))) continue
    if (isSecretName(path)) secret += 1
    else if (before.has(path) && !named.has(path)) untracked += 1
    else if (!(status === '??' && isRunState(path))) continue
    paths.add(path)
  }
  const parts = []
  if (untracked) parts.push(`${untracked} file(s) untracked before the run`)
  if (secret) parts.push(`${secret} new file(s) with a secret's name`)
  return { paths, note: parts.length ? `run evidence leaves out ${parts.join(' and ')}` : null }
}

function blobsOf(gitText, top, paths) {
  const blobs = new Map()
  const regular = []
  for (const path of paths) {
    let stat
    try {
      stat = lstatSync(join(top, path))
    } catch {
      blobs.set(path, null)
      continue
    }
    if (stat.isSymbolicLink()) {
      // `--stdin-paths` follows the link, so its target text is hashed instead.
      const target = readlinkSync(join(top, path))
      blobs.set(path, gitText(top, ['hash-object', '--stdin'], { input: target }).trim())
    } else if (stat.isFile() && !path.includes('\n')) {
      regular.push(path)
    } else if (stat.isFile()) {
      blobs.set(path, gitText(top, ['hash-object', '--', path]).trim())
    } else {
      blobs.set(path, null)
    }
  }
  if (regular.length) {
    const out = gitText(top, ['hash-object', '--stdin-paths'], { input: `${regular.join('\n')}\n` })
      .split('\n')
      .filter(Boolean)
    if (out.length !== regular.length) throw new Error('git hash-object answered for a different number of files')
    regular.forEach((path, i) => blobs.set(path, out[i]))
  }
  return blobs
}

/**
 * Write the run's evidence record. Never throws.
 * -> { written, path, reason, note }  (`path` is repository-relative, null when nothing was written;
 * `note` counts what the record leaves out, null when that is nothing)
 *
 * The record is committed, so it lists what the run's commit can hold. A file the person had
 * untracked before the run, and an untracked file with a secret's name, are left out: naming one
 * would publish its path and a digest of its content. When what was untracked at the start is not
 * known, nothing is written.
 */
export function writeRunEvidence({ root, manifest, state, workDir, deps } = {}) {
  const refuse = reason => ({ written: false, path: null, reason, note: null })
  try {
    const gitText = deps?.gitText ?? defaultGitText
    const m = isObject(manifest) ? manifest : {}
    const startSha = typeof m.startSha === 'string' && /^[0-9a-f]{40}$/.test(m.startSha) ? m.startSha : null
    if (!startSha) return refuse('the start commit of this run is not known')
    // Both name a path below; the manifest is a file anyone can edit.
    if (!isChangeName(m.change)) return refuse('the change on the manifest is not one directory name')
    if (!isSafeId(m.runId)) return refuse('the run id on the manifest is not one file name')

    const verdict = readVerdict(workDir, m.runId)
    if (!verdict) return refuse("this run's final verdict could not be read back")

    if (!Array.isArray(m.untracked?.paths)) {
      const why = m.untracked?.reason
      return refuse(`the files untracked before this run are not known${why ? `: ${why}` : ''}`)
    }

    let top
    let paths
    let note
    try {
      top = topOf(gitText, root)
      const status = statusEntries(gitText, top)
      const diff = nulSplit(gitText(top, ['diff', '--name-only', '-z', '--no-renames', startSha]))
      const left = leaveOut(status, new Set(m.untracked.paths), namedByRun(state, m))
      note = left.note
      paths = [...new Set([...status.map(e => e.path), ...diff])].filter(p => !recordOf(p) && !left.paths.has(p)).sort()
    } catch (e) {
      return refuse(`git could not list the changed paths: ${firstLine(e)}`)
    }
    if (paths.length > LIMITS.maxEvidencePaths) {
      return refuse(`${paths.length} changed paths is over the bound of ${LIMITS.maxEvidencePaths}`)
    }

    let blobs
    try {
      blobs = blobsOf(gitText, top, paths)
    } catch (e) {
      return refuse(`git could not hash the changed paths: ${firstLine(e)}`)
    }

    const proof = state?.redProof
    const record = {
      schema: RUN_EVIDENCE_SCHEMA,
      runId: m.runId,
      change: m.change,
      base: startSha,
      writtenAt: new Date().toISOString(),
      cliVersion: cliVersion() ?? 'unknown',
      review: m.flags?.review === true,
      strict: m.flags?.strict === true,
      verify: {
        unit: pick(verdict.unit, ['status', 'exitCode', 'counts']),
        typecheck: pick(verdict.typecheck, ['ran', 'exitCode', 'passed']),
        lint: pick(verdict.lint, ['ran', 'exitCode', 'passed']),
        build: pick(verdict.build, ['ran', 'exitCode', 'passed']),
        e2e: pick(verdict.e2e, ['status', 'passed'])
      },
      redProof: isObject(proof) && Array.isArray(proof.files) ? redProofEvent(proof).counts : null,
      paths: paths.map(path => ({ path, blob: blobs.get(path) ?? null }))
    }

    const rel = `openspec/changes/${m.change}/evidence/${m.runId}.json`
    const file = join(top, rel)
    const tmp = `${file}.${process.pid}.tmp`
    try {
      mkdirSync(join(top, 'openspec/changes', m.change, 'evidence'), { recursive: true })
      writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`)
      renameSync(tmp, file)
    } catch (e) {
      try {
        rmSync(tmp, { force: true })
      } catch {
        // nothing to clean
      }
      return refuse(`could not write ${rel}: ${firstLine(e)}`)
    }
    return { written: true, path: rel, reason: null, note }
  } catch (e) {
    return refuse(`the evidence record could not be written: ${firstLine(e)}`)
  }
}

// --- placing paths -----------------------------------------------------------------------

/** A git object id: SHA-1, or SHA-256 in a repository that uses it. */
const isBlobId = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value)

const timeOf = record => Date.parse(record?.writtenAt)

/** Newest first; equal times by the greater run id, so git's listing order never matters. */
function newestFirst(a, b) {
  const dt = timeOf(b) - timeOf(a)
  if (dt !== 0 && !Number.isNaN(dt)) return dt
  return String(b.runId) < String(a.runId) ? -1 : String(b.runId) > String(a.runId) ? 1 : 0
}

/**
 * Which record decides each diff path, and what it says.
 * `headBlobs` is a plain object: path -> blob id at the head (absent when the path is gone).
 */
export function placePaths(records, diffPaths, headBlobs) {
  const ordered = [...(Array.isArray(records) ? records : [])].sort(newestFirst)
  const heads = isObject(headBlobs) ? headBlobs : {}
  const counts = { verified: 0, changedSince: 0, unrecorded: 0 }
  const paths = []
  for (const path of diffPaths) {
    let state = 'unrecorded'
    let runId = null
    for (const record of ordered) {
      const entry = (Array.isArray(record.paths) ? record.paths : []).find(p => p?.path === path)
      if (!entry) continue
      runId = record.runId
      const head = Object.hasOwn(heads, path) ? heads[path] : null
      // A record says a path is gone with an explicit null. An entry with no blob says nothing.
      const recorded = isObject(entry) && Object.hasOwn(entry, 'blob') ? entry.blob : undefined
      state = (recorded === null && head === null) || (isBlobId(recorded) && recorded === head) ? 'verified' : 'changed since'
      break
    }
    if (state === 'verified') counts.verified += 1
    else if (state === 'changed since') counts.changedSince += 1
    else counts.unrecorded += 1
    paths.push({ path, state, runId })
  }
  return { counts, paths }
}

// --- checking ----------------------------------------------------------------------------

function wellFormed(text, named) {
  let parsed
  try {
    parsed = JSON.parse(text)
  } catch {
    return { reason: 'not JSON' }
  }
  if (!isObject(parsed)) return { reason: 'not a JSON object' }
  if (parsed.schema !== RUN_EVIDENCE_SCHEMA) return { reason: `schema is not ${RUN_EVIDENCE_SCHEMA}` }
  if (typeof parsed.writtenAt !== 'string' || Number.isNaN(Date.parse(parsed.writtenAt))) {
    return { reason: 'writtenAt is missing or not a time' }
  }
  if (parsed.change !== named.change) return { reason: 'change is not the one its path names' }
  if (parsed.runId !== named.runId) return { reason: 'runId is not the one its path names' }
  if (!Array.isArray(parsed.paths)) return { reason: 'paths is not a list' }
  const seen = new Set()
  for (const [i, entry] of parsed.paths.entries()) {
    if (!isObject(entry) || typeof entry.path !== 'string' || !entry.path) return { reason: `paths[${i}] names no path` }
    if (!Object.hasOwn(entry, 'blob') || !(entry.blob === null || isBlobId(entry.blob))) {
      return { reason: `paths[${i}] has no blob id and no null` }
    }
    if (seen.has(entry.path)) return { reason: `paths[${i}] lists a path a second time` }
    seen.add(entry.path)
  }
  return { record: parsed }
}

/** Whether a path is a run's evidence record: a file the harness wrote, not work a task did. */
export const isEvidenceRecordPath = path => typeof path === 'string' && recordOf(path) !== null

const keyOf = named => `${named.change}\0${named.runId}`

/**
 * The records a diff brings and what they say of the diff's paths. Reads git objects alone.
 * -> the object `interlock evidence check --json` prints.
 */
export function checkEvidence({ root, base, head, gitText } = {}) {
  const git = gitText ?? defaultGitText
  const failed = (reason, extra = {}) => ({
    schema: EVIDENCE_CHECK_SCHEMA,
    base: base ?? null,
    mergeBase: null,
    head: head ?? null,
    checked: false,
    reason,
    counts: null,
    notVerified: [],
    runs: [],
    unreadable: [],
    ...extra
  })
  let mergeBase
  let headSha
  try {
    headSha = git(root, ['rev-parse', '--verify', `${head}^{commit}`]).trim()
    mergeBase = git(root, ['merge-base', base, headSha]).trim()
    if (!mergeBase) throw new Error('no merge base')

    const raw = nulSplit(git(root, ['diff', '--raw', '-z', '--no-renames', '--no-abbrev', mergeBase, headSha]))
    const headBlobs = {}
    const diffPaths = []
    const brought = []
    for (let i = 0; i + 1 < raw.length; i += 2) {
      const meta = raw[i].split(/\s+/)
      const path = raw[i + 1]
      const status = (meta[4] || '')[0]
      if (recordOf(path)) {
        if (status !== 'D') brought.push(path)
        continue
      }
      diffPaths.push(path)
      if (status !== 'D') headBlobs[path] = meta[3]
    }

    const underChanges = treeOf(git, root, headSha)
    const atBase = new Set(
      nulSplit(git(root, ['ls-tree', '-r', '-z', '--name-only', mergeBase, '--', 'openspec/changes']))
        .map(recordOf)
        .filter(Boolean)
        .map(keyOf)
    )

    const records = []
    const unreadable = []
    for (const path of [...new Set(brought)].sort()) {
      const named = recordOf(path)
      if (atBase.has(keyOf(named))) continue
      const { sha, size } = underChanges.get(path) ?? {}
      if (!sha) continue
      if (!(size <= LIMITS.maxEvidenceRecordBytes)) {
        unreadable.push({ file: path, reason: `${size} bytes is over the bound of ${LIMITS.maxEvidenceRecordBytes}` })
        continue
      }
      const parsed = wellFormed(git(root, ['cat-file', 'blob', sha]), named)
      if (parsed.record) records.push(parsed.record)
      else unreadable.push({ file: path, reason: parsed.reason })
    }

    const placed = placePaths(records, diffPaths, headBlobs)
    return {
      schema: EVIDENCE_CHECK_SCHEMA,
      base: base ?? null,
      mergeBase,
      head: headSha,
      checked: true,
      reason: null,
      counts: placed.counts,
      notVerified: placed.paths.filter(p => p.state !== 'verified'),
      runs: [...records].sort(newestFirst).map(r => ({
        runId: r.runId,
        change: r.change,
        unit: r.verify?.unit?.status ?? null,
        e2e: r.verify?.e2e?.status ?? null
      })),
      unreadable
    }
  } catch (e) {
    return failed(firstLine(e), { mergeBase: mergeBase ?? null, head: headSha ?? head ?? null })
  }
}

/** path -> `{ sha, size }` for every file under openspec/changes at a commit. */
function treeOf(git, root, commit) {
  const map = new Map()
  for (const entry of nulSplit(git(root, ['ls-tree', '-r', '-z', '-l', commit, '--', 'openspec/changes']))) {
    const tab = entry.indexOf('\t')
    if (tab < 0) continue
    const [, , sha, size] = entry.slice(0, tab).split(/ +/)
    map.set(entry.slice(tab + 1), { sha, size: Number(size) })
  }
  return map
}
