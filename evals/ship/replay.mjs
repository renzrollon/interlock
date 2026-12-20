#!/usr/bin/env node
// The replay script (change build-eval-cases-from-what-already-shipped, design sections 1 to 3, 6, 8, 11,
// 12, 13 and 16).
//
//   build [--all | --change <name>... | --fix <commit>...] [--rebuild] [--out <dir>] [--tmp-base <dir>]
//         [--timeout-ms <n>] [--keep] [--json]
//   check [--case <id>...] [--admit] [--out <dir>] [--tmp-base <dir>] [--timeout-ms <n>]
//   list [--later-fixes] [--json] [--out <dir>]
//   export --chronometer --out <dir> [--target <file>] [--cases <dir>]
//
// The repository is the git root of the working directory; the state home is resolved as every other
// command resolves it (`INTERLOCK_STATE_HOME` first). `build --out` defaults to `<root>/evals/ship/replay`,
// which holds `cases/`, `retired/` and `build.json`; `check`, `list` and `export` read the cases from there.
//
// This file is the interpreter. The rules are in `replay-case.mjs` (pure), the git reads and the trees in
// `replay-git.mjs`, and every git call and test command goes through the one process seam made below.
//
// Exit codes: `build` 0 when it ran, whatever it admitted; 1 on a usage error, a refused `--fix` or a file
// that could not be written. `check` 0 when every manifest holds. `list` 0. `export` 0 when written, 1 on a
// refusal. A usage error is 1 on every form.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { REPORT_CAPS } from '../../lib/limits.mjs'
import { enumerateTrajectories } from '../../lib/report.mjs'
import { landingFigures, laterFixCommits, readHistory } from '../../lib/report-landing.mjs'
import { readRunLog } from '../../lib/run-log.mjs'
import { resolveStateHome } from '../../lib/state-home.mjs'
import {
  BUILD_SCHEMA,
  CHRONOMETER_COMMIT,
  EXPORT_SCHEMA,
  MAX_ID_LENGTH,
  OUTCOMES,
  SCHEMA,
  allowedOf,
  briefBodyOf,
  briefOf,
  chooseCommit,
  chronometerTask,
  contractOf,
  excludeReason,
  heldOutOf,
  hiddenOutside,
  judgeAdmission,
  mergeSummary,
  mixOf,
  revisionOf,
  splitPaths,
  tallyOutcomes,
  targetProblems,
  testBlockOf,
  validateManifest
} from './replay-case.mjs'
import { execSeam } from './graders.mjs'
import { noGitPointers, packageHolds } from './replay-boundary.mjs'
import { commitFacts, exportTree, fileAt, runHeldBack, taskListHistory } from './replay-git.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const PACKAGE_ROOT = resolve(HERE, '..', '..')
const DECLARATION = join(HERE, 'replay', 'chronometer', 'target.json')
const PROFILE_PATH = '.claude/testing/profile.json'
const DEFAULT_TIMEOUT_MS = 600_000

const isString = v => typeof v === 'string' && v.length > 0
const sha256Of = bytes => createHash('sha256').update(bytes).digest('hex')
const errorText = err => String(err && err.message ? err.message : err).split('\n')[0]

const out = line => process.stdout.write(`${line}\n`)
const err = line => process.stderr.write(`${line}\n`)

class Usage extends Error {}

// --- the process seam -------------------------------------------------------------------
//
// Every git read, export and test run of this script goes through `execSeam` of `graders.mjs`, the seam the
// graders use.

/** The shape `readHistory` and `resolveStateHome` want: stdout as a string, a throw on failure. */
function throwingExec(file, args, { cwd, maxBuffer } = {}) {
  return execFileSync(file, args, {
    cwd,
    // As `execSeam` does: this read is of `cwd`'s repository, whatever git variable the shell exported.
    env: { ...process.env, ...noGitPointers() },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
    timeout: 60_000,
    ...(Number.isFinite(maxBuffer) && maxBuffer > 0 ? { maxBuffer } : {})
  })
}

// --- arguments --------------------------------------------------------------------------

const FORMS = {
  build: { flags: ['all', 'rebuild', 'keep', 'json'], values: ['out', 'tmp-base', 'timeout-ms'], repeat: ['change', 'fix'] },
  check: { flags: ['admit', 'json'], values: ['out', 'tmp-base', 'timeout-ms'], repeat: ['case'] },
  list: { flags: ['later-fixes', 'json'], values: ['out'], repeat: [] },
  export: { flags: ['chronometer'], values: ['out', 'target', 'cases'], repeat: [] }
}

function parseArgs(form, argv) {
  const spec = FORMS[form]
  const flags = {}
  const rest = []
  let lastRepeat = null
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (!arg.startsWith('--')) {
      if (lastRepeat) flags[lastRepeat].push(arg)
      else rest.push(arg)
      continue
    }
    const eq = arg.indexOf('=')
    const name = arg.slice(2, eq === -1 ? undefined : eq)
    const inline = eq === -1 ? null : arg.slice(eq + 1)
    lastRepeat = null
    if (spec.flags.includes(name)) {
      if (inline !== null) throw new Usage(`--${name} takes no value`)
      flags[name] = true
    } else if (spec.values.includes(name)) {
      const value = inline ?? argv[++i]
      if (!isString(value) || (inline === null && value.startsWith('--'))) throw new Usage(`--${name} needs a value`)
      flags[name] = value
    } else if (spec.repeat.includes(name)) {
      const value = inline ?? argv[++i]
      if (!isString(value) || (inline === null && value.startsWith('--'))) throw new Usage(`--${name} needs a value`)
      flags[name] = [...(flags[name] || []), value]
      lastRepeat = name
    } else {
      throw new Usage(`unknown flag --${name} for ${form}`)
    }
  }
  if (rest.length) throw new Usage(`unexpected argument ${rest[0]}`)
  return flags
}

function timeoutOf(flags) {
  if (flags['timeout-ms'] === undefined) return DEFAULT_TIMEOUT_MS
  const n = Number(flags['timeout-ms'])
  if (!Number.isInteger(n) || n <= 0) throw new Usage('--timeout-ms must be a positive whole number of milliseconds')
  return n
}

// --- context ----------------------------------------------------------------------------

function realOrSelf(path) {
  try {
    return realpathSync(path)
  } catch {
    return resolve(path)
  }
}

/** The path resolved through links; the part that does not exist yet is taken as written. */
function realResolve(path) {
  let head = resolve(path)
  const rest = []
  while (!existsSync(head)) {
    const up = dirname(head)
    if (up === head) break
    rest.unshift(head.slice(up.length).replace(/^[\\/]+/, ''))
    head = up
  }
  return rest.length ? join(realOrSelf(head), ...rest) : realOrSelf(head)
}

const within = (parent, child) => child === parent || child.startsWith(parent.endsWith(sep) ? parent : parent + sep)

function context(flags) {
  const exec = execSeam
  const cwd = process.cwd()
  const top = exec('git', ['-C', cwd, 'rev-parse', '--show-toplevel'])
  if (top.status !== 0 || top.error) throw new Usage(`${cwd} is not inside a git repository`)
  const root = realOrSelf(String(top.stdout).trim())
  const replayDir = flags.out ? resolve(cwd, flags.out) : join(root, 'evals', 'ship', 'replay')
  return { exec, cwd, root, replayDir, casesDir: join(replayDir, 'cases'), retiredDir: join(replayDir, 'retired'), summaryPath: join(replayDir, 'build.json') }
}

function readJsonFile(path) {
  return JSON.parse(readFileSync(path, 'utf8'))
}

function readCases(ctx, only = null) {
  if (!existsSync(ctx.casesDir)) return []
  const names = readdirSync(ctx.casesDir).filter(n => n.endsWith('.json')).sort()
  const wanted = only && only.length ? new Set(only) : null
  const cases = []
  for (const name of names) {
    const id = name.slice(0, -'.json'.length)
    if (wanted && !wanted.has(id)) continue
    const path = join(ctx.casesDir, name)
    try {
      cases.push({ id, path, manifest: readJsonFile(path) })
    } catch (e) {
      cases.push({ id, path, manifest: null, unreadable: errorText(e) })
    }
  }
  return cases
}

// --- the recorded runs and the history (design section 8) -------------------------------

function readRuns(home) {
  const listing = enumerateTrajectories(home, REPORT_CAPS.maxRunsScanned)
  const runs = []
  for (const runId of listing.runIds) {
    const read = readRunLog(home, runId)
    if (read.reason || !read.records.length) continue
    const records = read.records
    const firstTs = records.map(r => (typeof r.ts === 'string' ? r.ts : '')).filter(Boolean).sort()[0] || ''
    const start = records.find(r => r.type === 'run-start')
    const receipt = records.find(r => r.type === 'run-receipt')
    const change = (start && isString(start.change) && start.change) || (isString(records[0].change) && records[0].change) || null
    runs.push({
      runId,
      change,
      startedAt: firstTs || null,
      hasReceipt: Boolean(receipt),
      commit: receipt && typeof receipt.commit === 'string' && receipt.commit.trim() ? receipt.commit : null
    })
  }
  return runs
}

/** One history read, the way the report makes it: bounded one day before the earliest recorded start. */
function readHistoryFor(runs, root) {
  const withCommit = runs.filter(r => r.hasReceipt && r.commit !== null)
  if (!withCommit.length) return null
  const starts = withCommit.map(r => Date.parse(r.startedAt)).filter(Number.isFinite)
  return readHistory(throwingExec, root, {
    since: starts.length ? Math.floor(Math.min(...starts) / 1000) - 86_400 : null,
    maxCommits: REPORT_CAPS.maxHistoryCommitsRead,
    maxBytes: REPORT_CAPS.maxHistoryBytesRead
  })
}

function loadHistory(ctx) {
  const home = resolveStateHome(ctx.root, { env: process.env, exec: throwingExec }).home
  const runs = readRuns(home)
  const read = readHistoryFor(runs, ctx.root)
  return { home, runs, read, pairs: laterFixCommits(runs, read, { windowDays: REPORT_CAPS.laterFixWindowDays }) }
}

const FIX_SUBJECT = /^(?:fix|revert)(?:\([^)]*\))?!?:/
const isFixSubject = subject => FIX_SUBJECT.test(subject) || String(subject).startsWith('Revert "')

/** The run a fix is named for: the one that landed last, and the smaller run id when two landed together. */
function runOfFix(pairs, sha) {
  const hits = pairs.filter(p => p.fixes.includes(sha))
  hits.sort((a, b) => (a.landedAt === b.landedAt ? (a.runId < b.runId ? -1 : 1) : a.landedAt < b.landedAt ? 1 : -1))
  return hits[0] || null
}

/** Why a fix commit is not one the report counts, naming the cause. */
function whyNotCounted(history, sha) {
  const { runs, read } = history
  if (!read || !read.ok) return `the history could not be read: ${(read && read.reason) || 'no recorded run names a commit'}`
  const commit = read.commits.get(sha)
  if (!commit) return 'the history read does not hold this commit'
  if (commit.parents.length >= 2 || !isFixSubject(commit.subject)) return 'the commit is not a fix or revert commit (its subject is not typed fix: or revert:, or it is a merge)'
  const touched = new Set(commit.files.map(f => f.path))
  const resolveRun = raw => {
    const value = String(raw).trim().toLowerCase()
    if (read.commits.has(value)) return value
    const hits = [...read.commits.keys()].filter(k => k.startsWith(value))
    return hits.length === 1 ? hits[0] : null
  }
  const adders = runs.filter(run => {
    if (!run.hasReceipt || !run.commit) return false
    const id = resolveRun(run.commit)
    const added = id ? read.commits.get(id).files.filter(f => f.status === 'A').map(f => f.path) : []
    return added.some(p => touched.has(p))
  })
  if (!adders.length) return 'no recorded run added a file this commit changes'
  const placed = landingFigures(runs, read, { maxListed: REPORT_CAPS.maxPerRunLandingListed, windowDays: REPORT_CAPS.laterFixWindowDays }).placed
  const closed = adders.filter(a => placed.some(p => p.runId === a.runId && p.state === 'landed' && p.windowClosed === true))
  if (!closed.length) return `the observation window of ${adders.map(a => a.runId).join(', ')} is still open, or the run has not landed`
  return `the fix came after the observation window of ${closed.map(a => a.runId).join(', ')} closed, or before the run landed`
}

// --- reading a commit -------------------------------------------------------------------

const typeOfSubject = subject => {
  const m = /^([A-Za-z]+)(?:\([^)]*\))?!?:/.exec(String(subject || ''))
  return m ? m[1].toLowerCase() : 'untyped'
}

const lineCount = bytes => {
  const text = Buffer.from(bytes).toString('utf8')
  if (!text) return 0
  const n = text.split('\n').length
  return text.endsWith('\n') ? n - 1 : n
}

function changeNamesOf(paths) {
  const names = new Set()
  for (const { path } of paths) {
    const m = /^openspec\/changes\/(?:archive\/\d{4}-\d{2}-\d{2}-([^/]+)|([^/]+))\//.exec(path)
    if (!m) continue
    const name = m[1] || m[2]
    if (name !== 'archive') names.add(name)
  }
  return [...names]
}

function profileAt(ctx, commit) {
  const at = fileAt({ repo: ctx.root, commit, path: PROFILE_PATH, exec: ctx.exec })
  if (!at.ok) return null
  try {
    return JSON.parse(at.bytes.toString('utf8'))
  } catch {
    return null
  }
}

function currentProfile(ctx) {
  try {
    return readJsonFile(join(ctx.root, PROFILE_PATH))
  } catch {
    return null
  }
}

// --- measuring: the two trees and the held-back run (design section 6) -------------------

function placeFile(dir, rel, bytes) {
  const file = join(dir, rel)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, bytes)
}

/**
 * Admission: the base and every held-back file must read red; the same and every oracle file must pass.
 * Neither tree is a repository. Returns the judgement and each run, or `{ reason }` when a tree could not
 * be built.
 */
function measureTrees(ctx, { base, test, files, oracle, timeoutMs, tmpBase, keep }) {
  const tmp = mkdtempSync(join(tmpBase, 'interlock-replay-'))
  try {
    const trees = {}
    for (const [name, extra] of [['start', []], ['reference', oracle]]) {
      const dir = join(tmp, name)
      const tree = exportTree({ repo: ctx.root, commit: base, dest: dir, exec: ctx.exec })
      if (!tree.ok) return { couldNot: tree.reason }
      for (const f of [...files, ...extra]) placeFile(dir, f.path, f.bytes)
      trees[name] = dir
    }
    const testFiles = files.map(f => ({ path: f.path, role: f.role }))
    const start = runHeldBack({ tree: trees.start, test, files: testFiles, timeoutMs, exec: ctx.exec })
    const reference = runHeldBack({ tree: trees.reference, test, files: testFiles, timeoutMs, exec: ctx.exec })
    const verdict = judgeAdmission({
      start: start.map(r => ({ path: r.path, exit: r.exit })),
      reference: reference.map(r => ({ path: r.path, exit: r.exit }))
    })
    return { verdict, start, reference, kept: keep ? tmp : null }
  } catch (e) {
    return { couldNot: `the trees could not be built: ${errorText(e)}` }
  } finally {
    if (!keep) rmSync(tmp, { recursive: true, force: true })
  }
}

/** The file bytes at the shipped commit for a list of `{ path, ... }`; a failure is a reason. */
function readFiles(ctx, commit, list) {
  const read = []
  for (const f of list) {
    const at = fileAt({ repo: ctx.root, commit, path: f.path, exec: ctx.exec })
    if (!at.ok) return { reason: at.reason }
    read.push({ ...f, bytes: at.bytes, sha256: sha256Of(at.bytes) })
  }
  return { files: read }
}

// --- one change or one fix, start to outcome ----------------------------------------------

/**
 * Read, exclude and admit one case. Returns `{ outcome, reason, type, oracleLines, manifest?, detail? }`
 * with outcome `built`, `left out` or `not admitted`. It writes nothing.
 */
function assess(ctx, spec, { timeoutMs, tmpBase, keep }) {
  const { id, kind, change, fixes, choice } = spec
  const leftOut = (reason, extra = {}) => ({ outcome: 'left out', reason, type: null, oracleLines: null, ...extra })

  if (!isString(choice.commit)) {
    const reason = excludeReason({ id, kind, choice })
    const commits = Array.isArray(choice.commits) && choice.commits.length ? choice.commits.map(c => c.slice(0, 7)).join(', ') : null
    return leftOut(reason, { detail: choice.detail ?? commits })
  }

  const facts = commitFacts({ repo: ctx.root, commit: choice.commit, exec: ctx.exec })
  if (!facts.ok) return leftOut('history not readable', { detail: facts.reason })
  const type = typeOfSubject(facts.subject)
  const left = (reason, extra = {}) => ({ outcome: 'left out', reason, type, oracleLines: null, ...extra })

  const { heldBack, oracle } = splitPaths(facts.paths)
  const base = facts.parents.length === 1 ? facts.parents[0] : null
  let artifacts = null
  if (kind !== 'later-fix' && base) {
    const dir = `openspec/changes/${change}`
    const has = fileAt({ repo: ctx.root, commit: choice.commit, path: `${dir}/tasks.md`, exec: ctx.exec })
    if (has.ok) artifacts = dir
  }
  const testBlock = base ? testBlockOf({ base: profileAt(ctx, base), current: currentProfile(ctx) }) : { reason: 'no single-file test command' }
  const reason = excludeReason({
    id,
    kind,
    choice,
    readable: true,
    parents: facts.parents,
    changes: changeNamesOf(facts.paths),
    artifacts,
    heldBack,
    oracle,
    testBlock
  })
  if (reason) return left(reason)

  const heldRead = readFiles(ctx, choice.commit, heldBack)
  if (heldRead.reason) return left('history not readable', { detail: heldRead.reason })
  const oracleRead = readFiles(ctx, choice.commit, oracle)
  if (oracleRead.reason) return left('history not readable', { detail: oracleRead.reason })
  const oracleLines = oracleRead.files.filter(f => f.class === 'source').reduce((sum, f) => sum + lineCount(f.bytes), 0)
  const considered = { type, oracleLines }

  const measured = measureTrees(ctx, { base, test: testBlock, files: heldRead.files, oracle: oracleRead.files, timeoutMs, tmpBase, keep })
  if (measured.couldNot) return { outcome: 'not admitted', reason: 'could not run', ...considered, detail: measured.couldNot }
  const { verdict } = measured
  if (!verdict.admitted) {
    const why = [...measured.start, ...measured.reference].find(r => r.reason)
    return { outcome: 'not admitted', reason: verdict.reason, ...considered, detail: verdict.reason === 'could not run' && why ? why.reason : null }
  }

  const testsOf = new Map(measured.reference.map(r => [r.path, Number.isInteger(r.tests) ? r.tests : null]))
  const heldList = heldRead.files.map(f => ({
    path: f.path,
    sha256: f.sha256,
    status: f.status,
    role: f.role,
    tests: f.role === 'test' ? testsOf.get(f.path) ?? null : null
  }))
  const tested = heldList.filter(f => f.role === 'test')
  const sources = oracleRead.files.filter(f => f.class === 'source')
  const manifest = {
    schema: SCHEMA,
    id,
    revision: '0'.repeat(12),
    kind,
    change: change ?? null,
    fixes: kind === 'later-fix' ? fixes : null,
    base,
    commit: choice.commit,
    source: choice.source,
    artifacts,
    test: { command: testBlock.command, cwd: testBlock.cwd, singleFile: testBlock.singleFile, source: testBlock.source },
    heldBack: heldList,
    oracle: oracleRead.files.map(f => ({ path: f.path, sha256: f.sha256, class: f.class })),
    size: {
      oracleFiles: sources.length,
      oracleLines,
      heldBackFiles: heldList.length,
      heldBackTests: tested.every(f => Number.isInteger(f.tests)) ? tested.reduce((sum, f) => sum + f.tests, 0) : null
    },
    type,
    heldOut: heldOutOf(id),
    admitted: {
      at: new Date().toISOString(),
      node: process.version,
      base: verdict.base,
      reference: verdict.reference
    }
  }
  manifest.revision = revisionOf(manifest)
  return { outcome: 'built', reason: null, ...considered, manifest, detail: measured.kept ? `trees kept in ${measured.kept}` : null }
}

// --- writing --------------------------------------------------------------------------------

const manifestText = manifest => `${JSON.stringify(manifest, null, 2)}\n`

function writeAtomic(path, text) {
  mkdirSync(dirname(path), { recursive: true })
  const temporary = `${path}.tmp-${process.pid}`
  writeFileSync(temporary, text)
  renameSync(temporary, path)
}

/**
 * Keep an old manifest under `retired/`. The caller then replaces or removes the one in `cases/`, so a stop
 * between the two leaves both copies and never neither.
 */
function retire(ctx, id, bytes) {
  let revision
  try {
    const old = JSON.parse(bytes.toString('utf8'))
    revision = /^[0-9a-f]{12}$/.test(old.revision) ? old.revision : revisionOf(old)
  } catch {
    // A file that does not parse has no revision. Its bytes name it, so two of them do not share a name.
    revision = `unknown-${sha256Of(bytes).slice(0, 12)}`
  }
  writeAtomic(join(ctx.retiredDir, `${id}@${revision}.json`), bytes)
  return revision
}

// --- build ----------------------------------------------------------------------------------

function changesInRepository(ctx) {
  const names = new Set()
  const add = name => {
    if (/^[A-Za-z0-9._-]+$/.test(name) && name !== 'archive') names.add(name)
  }
  const tree = path => {
    const r = ctx.exec('git', ['-C', ctx.root, 'ls-tree', '--name-only', 'HEAD', `${path}/`])
    if (r.status !== 0) return []
    return String(r.stdout).split('\n').filter(Boolean).map(p => p.slice(p.lastIndexOf('/') + 1))
  }
  const disk = path => {
    try {
      return readdirSync(join(ctx.root, path))
    } catch {
      return []
    }
  }
  for (const n of [...tree('openspec/changes'), ...disk('openspec/changes')]) add(n)
  for (const n of [...tree('openspec/changes/archive'), ...disk('openspec/changes/archive')]) {
    const m = /^\d{4}-\d{2}-\d{2}-(.+)$/.exec(n)
    if (m) add(m[1])
  }
  return [...names].sort()
}

function resolveCommit(ctx, raw) {
  const r = ctx.exec('git', ['-C', ctx.root, 'rev-parse', '--verify', '-q', `${raw}^{commit}`])
  const text = String(r.stdout || '').trim()
  return r.status === 0 && /^[0-9a-f]{40}$/.test(text) ? text : null
}

/**
 * Is this clone a shallow one. Asked once. A git that cannot answer is read as a whole clone, as before.
 */
function isShallow(ctx) {
  if (ctx.shallow === undefined) {
    const r = ctx.exec('git', ['-C', ctx.root, 'rev-parse', '--is-shallow-repository'])
    ctx.shallow = r.status === 0 && !r.error && String(r.stdout).trim() === 'true'
  }
  return ctx.shallow
}

function specForChange(ctx, name, runs) {
  const receipts = [
    ...new Set(
      runs
        .filter(r => r.hasReceipt && r.commit && r.change === name)
        .map(r => resolveCommit(ctx, r.commit) || r.commit.trim())
    )
  ]
  const history = taskListHistory({ repo: ctx.root, change: name, exec: ctx.exec })
  let choice = chooseCommit({ receipts, commits: history.ok ? history.commits : [] })
  // A history nobody could read is not a history with no commit in it.
  if (!history.ok && !receipts.length) choice = { reason: 'history not readable', commits: [], detail: history.reason }
  // Nor is a history cut short. A shallow clone lists only the commits on this side of its cut, so a task
  // list with no shipped commit in it — or with several — may be one whose commit lies on the other side.
  // No receipt named the commit either, so nothing here shows the change did not ship.
  else if (history.ok && !receipts.length && !isString(choice.commit) && isShallow(ctx)) {
    choice = {
      reason: 'history not readable',
      commits: [],
      detail: `this clone is shallow, so the commit that shipped ${name} may lie before its cut (read: ${choice.reason}); fetch the whole history (git fetch --unshallow) and build again`
    }
  }
  return { id: name, kind: 'shipped-change', change: name, fixes: null, choice }
}

/**
 * The entry of a manifest a build leaves where it is. One that does not parse is still a manifest that exists,
 * so it stays and the output says so; it holds no case, so it is not counted in the admitted mix.
 */
function keptEntry(id, casePath, kept = null) {
  let m = null
  let note = kept
  try {
    m = readJsonFile(casePath)
  } catch (e) {
    note = [kept, `the manifest there is not readable JSON (${errorText(e)}): run check, or build it again with --rebuild`].filter(Boolean).join('; ')
  }
  return {
    id,
    outcome: 'already built',
    reason: null,
    type: m?.type ?? null,
    oracleLines: m?.size?.oracleLines ?? null,
    heldOut: m?.heldOut === true,
    manifest: m,
    ...(note ? { kept: note } : {})
  }
}

function consider(ctx, spec, flags, limits) {
  const casePath = join(ctx.casesDir, `${spec.id}.json`)
  const exists = existsSync(casePath)
  if (exists && !flags.rebuild) return keptEntry(spec.id, casePath)
  const result = assess(ctx, spec, limits)
  const entry = { id: spec.id, outcome: result.outcome, reason: result.reason, type: result.type, oracleLines: result.oracleLines, detail: result.detail ?? null }

  if (result.outcome === 'built') {
    if (exists) {
      const old = readFileSync(casePath)
      let oldRevision = null
      try {
        oldRevision = JSON.parse(old.toString('utf8')).revision
      } catch {
        // retire it below: it did not parse
      }
      if (oldRevision !== result.manifest.revision) retire(ctx, spec.id, old)
    }
    writeAtomic(casePath, manifestText(result.manifest))
    return { ...entry, heldOut: result.manifest.heldOut, manifest: result.manifest }
  }

  if (exists) {
    if (result.reason === 'could not run' || result.reason === 'history not readable') {
      return keptEntry(spec.id, casePath, `kept: the rebuild could not measure it (${result.reason}${result.detail ? `: ${String(result.detail).slice(0, 160)}` : ''})`)
    }
    retire(ctx, spec.id, readFileSync(casePath))
    unlinkSync(casePath)
    entry.retired = true
  }
  return entry
}

function describe(e) {
  const parts = [e.outcome]
  if (e.reason) parts.push(e.reason)
  let line = `  - ${e.id}: ${parts.join(', ')}`
  if (e.detail) line += ` (${e.detail})`
  if (e.retired) line += ' [the old manifest is under retired/]'
  if (e.kept) line += ` [${e.kept}]`
  return line
}

function typeCounts(items) {
  return Object.entries(items.types)
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))
    .map(([type, n]) => `${type} ${n}`)
    .join(', ')
}

function mixLine(label, m) {
  const s = m.sizes
  const size = x => (x === null ? 'none' : x)
  return `mix, ${label} (${m.count}): ${typeCounts(m) || 'none'}; oracle lines smallest ${size(s.smallest)}, middle ${size(s.middle)}, largest ${size(s.largest)}, unknown ${s.unknown}`
}

function cmdBuild(flags) {
  const modes = [flags.all, flags.change, flags.fix].filter(Boolean).length
  if (modes === 0) throw new Usage('build needs --all, --change <name> or --fix <commit>')
  if (modes > 1 && !(flags.change && flags.fix && !flags.all)) throw new Usage('build takes --all, or --change and --fix, not both with --all')
  const timeoutMs = timeoutOf(flags)
  const ctx = context(flags)
  const tmpBase = flags['tmp-base'] ? resolve(ctx.cwd, flags['tmp-base']) : tmpdir()
  const limits = { timeoutMs, tmpBase, keep: Boolean(flags.keep) }
  try {
    mkdirSync(tmpBase, { recursive: true })
  } catch (e) {
    err(`the scratch base ${tmpBase} could not be made: ${errorText(e)}`)
    return 1
  }

  // Read before anything is measured or written: a build replaces only the entries it considered, so a summary
  // it cannot read is one it would empty.
  let previous = null
  if (existsSync(ctx.summaryPath)) {
    try {
      previous = readJsonFile(ctx.summaryPath)
      if (!Array.isArray(previous?.entries)) throw new Error('it holds no entries list')
    } catch (e) {
      err(`${ctx.summaryPath} could not be read: ${errorText(e)}. Nothing was built: restore or remove the file first, because a build keeps the outcomes it did not consider`)
      return 1
    }
  }

  const history = loadHistory(ctx)
  // Said before anything is measured, and on stderr so --json stays one document.
  if (isShallow(ctx)) {
    err('this clone is shallow: a change whose shipped commit cannot be found in it is read as history not readable, never as not shipped, and a manifest already built for it is kept')
  }
  const specs = []
  if (flags.all || flags.change) {
    const names = flags.all ? changesInRepository(ctx) : flags.change
    for (const name of names) {
      if (!/^[A-Za-z0-9._-]+$/.test(name)) throw new Usage(`${name} is not a change name`)
      specs.push(specForChange(ctx, name, history.runs))
    }
  }
  // Every --fix is checked before anything is written.
  const refusals = []
  for (const raw of flags.fix || []) {
    const sha = resolveCommit(ctx, raw)
    if (!sha) {
      refusals.push(`${raw}: not a commit this repository holds`)
      continue
    }
    const pair = runOfFix(history.pairs, sha)
    if (!pair) {
      refusals.push(`${sha.slice(0, 7)}: not a fix the report counts: ${whyNotCounted(history, sha)}`)
      continue
    }
    const runCommit = resolveCommit(ctx, pair.commit) || pair.commit
    specs.push({
      id: `fix-${sha.slice(0, 12)}`,
      kind: 'later-fix',
      change: pair.change,
      fixes: { runId: pair.runId, change: pair.change, commit: runCommit },
      choice: { commit: sha, source: 'named' }
    })
  }
  if (refusals.length) {
    for (const line of refusals) err(line)
    return 1
  }

  const seen = new Set()
  const results = []
  for (const spec of specs) {
    if (seen.has(spec.id)) continue
    seen.add(spec.id)
    results.push(consider(ctx, spec, flags, limits))
  }

  const at = new Date().toISOString()
  const summary = mergeSummary(previous, results.map(({ id, outcome, reason, type, oracleLines }) => ({ id, outcome, reason, type, oracleLines })), { at })
  try {
    mkdirSync(ctx.replayDir, { recursive: true })
    writeAtomic(ctx.summaryPath, `${JSON.stringify(summary, null, 2)}\n`)
  } catch (e) {
    err(`build.json could not be written: ${errorText(e)}`)
    return 1
  }

  const tally = tallyOutcomes(results)
  const admitted = results.filter(r => r.manifest).map(r => ({ type: r.manifest.type ?? null, oracleLines: r.manifest.size?.oracleLines ?? null, heldOut: r.manifest.heldOut === true }))
  const mix = mixOf(results, admitted)

  if (flags.json) {
    out(JSON.stringify({ schema: BUILD_SCHEMA, at, considered: tally.considered, outcomes: tally.outcomes, reasons: tally.reasons, mix, entries: results.map(r => ({ id: r.id, outcome: r.outcome, reason: r.reason, type: r.type, oracleLines: r.oracleLines, detail: r.detail ?? r.kept ?? null })) }, null, 2))
    return 0
  }
  for (const r of results) out(describe(r))
  out(`changes considered: ${tally.considered}`)
  for (const outcome of OUTCOMES) {
    out(`${outcome}: ${tally.outcomes[outcome]}`)
    for (const [reason, n] of Object.entries(tally.reasons[outcome] || {})) out(`  ${reason}: ${n}`)
  }
  // A manifest the rebuild could not measure again is kept, and counted here so it is not read as measured.
  const keptUnmeasured = results.filter(r => typeof r.kept === 'string' && r.kept.startsWith('kept:'))
  if (keptUnmeasured.length) out(`kept, not measured again: ${keptUnmeasured.length} (${keptUnmeasured.map(r => r.id).join(', ')})`)
  out(mixLine('considered', mix.considered))
  out(mixLine('admitted', mix.admitted))
  out(`held out: ${mix.heldOut} of ${mix.admitted.count} admitted`)
  out(`build summary: ${ctx.summaryPath}`)
  return 0
}

// --- check ------------------------------------------------------------------------------------

function cmdCheck(flags) {
  const timeoutMs = timeoutOf(flags)
  const ctx = context(flags)
  const tmpBase = flags['tmp-base'] ? resolve(ctx.cwd, flags['tmp-base']) : tmpdir()
  const cases = readCases(ctx, flags.case)
  const problems = []
  for (const id of flags.case || []) if (!cases.some(c => c.id === id)) problems.push(`${id}: no such case under ${ctx.casesDir}`)

  let held = 0
  for (const c of cases) {
    if (!c.manifest) {
      problems.push(`${c.id}: not readable JSON (${c.unreadable})`)
      continue
    }
    const shape = validateManifest(c.manifest)
    // A revision that no longer matches the fields is a question of what was measured: the shape alone is
    // well formed, and `--admit` is the check that reads the commit and says which side is right.
    const edited = p => p.startsWith('revision: does not match')
    const own = shape.problems.filter(p => flags.admit || !edited(p))
    if (!flags.admit && shape.problems.some(edited)) out(`${c.id}: the revision does not match the manifest's own fields: run check --admit`)
    for (const p of own) problems.push(`${c.id}: ${p}`)
    if (own.length) continue
    if (flags.admit) {
      const before = problems.length
      problems.push(...admitAgain(ctx, c.manifest, { timeoutMs, tmpBase }).map(p => `${c.id}: ${p}`))
      if (problems.length === before) {
        out(`${c.id}: admitted again`)
        held += 1
      }
    } else held += 1
  }
  for (const p of problems) err(p)
  out(problems.length ? `check: ${problems.length} problem(s) over ${cases.length} manifest(s)` : `check: ${held} manifest(s) hold`)
  return problems.length ? 1 : 0
}

/** Measure a manifest again from its commit: the recorded hashes, then admission. Returns problems. */
function admitAgain(ctx, m, { timeoutMs, tmpBase }) {
  const problems = []
  const read = (list, label) => {
    const files = []
    for (const [i, f] of list.entries()) {
      const at = fileAt({ repo: ctx.root, commit: m.commit, path: f.path, exec: ctx.exec })
      if (!at.ok) {
        problems.push(`${label}[${i}] ${f.path}: ${at.reason}`)
        continue
      }
      if (sha256Of(at.bytes) !== f.sha256) problems.push(`${label}[${i}] ${f.path}: the content at the commit is not the hash recorded`)
      files.push({ ...f, bytes: at.bytes })
    }
    return files
  }
  const held = read(m.heldBack, 'heldBack')
  const oracle = read(m.oracle, 'oracle')
  if (problems.length) return problems
  const measured = measureTrees(ctx, { base: m.base, test: m.test, files: held, oracle, timeoutMs, tmpBase, keep: false })
  if (measured.couldNot) return [`could not run: ${measured.couldNot}`]
  if (!measured.verdict.admitted) return [`not admitted: ${measured.verdict.reason}`]
  return []
}

// --- list -------------------------------------------------------------------------------------

function cmdList(flags) {
  const ctx = context(flags)
  if (flags['later-fixes']) {
    const history = loadHistory(ctx)
    const byFix = new Map()
    for (const pair of history.pairs) {
      for (const sha of pair.fixes) {
        const list = byFix.get(sha) || []
        list.push(pair)
        byFix.set(sha, list)
      }
    }
    const fixes = [...byFix.entries()]
      .map(([sha, pairs]) => ({
        commit: sha,
        subject: history.read && history.read.ok && history.read.commits.get(sha) ? history.read.commits.get(sha).subject : null,
        runs: pairs.map(p => ({ runId: p.runId, change: p.change, landedAt: p.landedAt })).sort((a, b) => (a.runId < b.runId ? -1 : 1)),
        runOfCase: runOfFix(history.pairs, sha).runId
      }))
      .sort((a, b) => (a.commit < b.commit ? -1 : 1))
    if (flags.json) {
      out(JSON.stringify({ schema: 'interlock.replay-later-fixes/1', fixes }, null, 2))
      return 0
    }
    if (!fixes.length) out('no later fix is counted: no landed run has a closed window with a fix on a file it added')
    for (const f of fixes) {
      out(`${f.commit.slice(0, 7)} ${f.subject ?? ''}`.trimEnd())
      for (const r of f.runs) out(`  ${r.runId} ${r.change ?? '(unnamed)'} landed ${r.landedAt}${r.runId === f.runOfCase ? ' (the run a case names)' : ''}`)
    }
    return 0
  }
  const cases = readCases(ctx)
  const rows = cases.map(c => {
    const m = c.manifest || {}
    return {
      id: c.id,
      kind: m.kind ?? null,
      type: m.type ?? null,
      revision: m.revision ?? null,
      heldOut: m.heldOut === true,
      commit: m.commit ?? null,
      heldBackFiles: Array.isArray(m.heldBack) ? m.heldBack.length : null,
      oracleFiles: Array.isArray(m.oracle) ? m.oracle.length : null,
      readable: Boolean(c.manifest)
    }
  })
  if (flags.json) {
    out(JSON.stringify({ schema: 'interlock.replay-list/1', cases: rows }, null, 2))
    return 0
  }
  if (!rows.length) out(`no replay case is built under ${ctx.casesDir}`)
  for (const r of rows) {
    out(`${r.id}  ${r.kind ?? 'unreadable'}  ${r.type ?? ''}  ${r.heldOut ? 'held out' : 'visible'}  rev ${r.revision ?? 'none'}  held back ${r.heldBackFiles ?? '?'}  oracle ${r.oracleFiles ?? '?'}`.replace(/\s+$/, ''))
  }
  return 0
}

// --- export -----------------------------------------------------------------------------------

function directories(path) {
  try {
    return readdirSync(path).filter(n => {
      try {
        return statSync(join(path, n)).isDirectory()
      } catch {
        return false
      }
    })
  } catch {
    return []
  }
}

/** The refusals about `--out`, by real path. Returns a reason, or null. */
function outRefusal(ctx, target) {
  const real = realResolve(target)
  if (existsSync(target)) {
    let entries = null
    try {
      entries = statSync(target).isDirectory() ? readdirSync(target) : ['(a file)']
    } catch (e) {
      return `--out ${target} could not be read: ${errorText(e)}`
    }
    if (entries.length) return `--out ${target} is not empty; an export writes into a new or empty directory`
  }
  for (const evals of new Set([join(ctx.root, 'evals'), join(PACKAGE_ROOT, 'evals')].map(realResolve))) {
    if (within(evals, real)) return `--out ${target} is under ${evals}; an export never writes into the suite`
  }
  for (let dir = real; ; dir = dirname(dir)) {
    const names = directories(dir)
    if (['arms', 'tasks', 'targets'].every(n => names.includes(n))) {
      return `--out ${target} is at or under ${dir}, which holds arms, tasks and targets: a chronometer checkout is not written to`
    }
    if (dirname(dir) === dir) break
  }
  return null
}

function cmdExport(flags) {
  if (!flags.chronometer) throw new Usage('export needs --chronometer')
  if (!isString(flags.out)) throw new Usage('export --chronometer needs --out <dir>')
  const ctx = context({ out: flags.cases })
  const target = resolve(ctx.cwd, flags.out)

  const declarationPath = flags.target ? resolve(ctx.cwd, flags.target) : DECLARATION
  let declaration
  try {
    declaration = readJsonFile(declarationPath)
  } catch (e) {
    err(`the target declaration ${declarationPath} could not be read: ${errorText(e)}`)
    return 1
  }
  const problems = targetProblems(declaration)
  if (isString(declaration?.name) && !/^[a-z0-9][a-z0-9._-]*$/.test(declaration.name)) problems.push('name: must be lower case letters, digits, . _ and -')
  if (problems.length) {
    err(`the target declaration ${declarationPath} is refused:`)
    for (const p of problems) err(`  ${p}`)
    return 1
  }
  const refusal = outRefusal(ctx, target)
  if (refusal) {
    err(refusal)
    return 1
  }

  let summary = null
  let summaryReason = `there is no build.json under ${ctx.replayDir}`
  if (existsSync(ctx.summaryPath)) {
    try {
      summary = readJsonFile(ctx.summaryPath)
      if (!Array.isArray(summary.entries)) throw new Error('no entries list')
    } catch (e) {
      summary = null
      summaryReason = `build.json could not be read: ${errorText(e)}`
    }
  }
  const notAdmitted = summary
    ? {
        count: summary.entries.filter(e => e && e.outcome === 'not admitted').length,
        at: summary.entries.map(e => e && e.at).filter(isString).sort().pop() ?? null
      }
    : { count: null, reason: `the count of cases not admitted is not known: ${summaryReason}` }

  // A repository with no package.json ships no package, so it holds none of a case's files. One that cannot be
  // read, or that lists no files, says nothing about what it ships: the count is then not known, never 0.
  let shipped = []
  let holdsUnknown = null
  const packagePath = join(ctx.root, 'package.json')
  if (existsSync(packagePath)) {
    try {
      shipped = readJsonFile(packagePath)?.files
      if (!Array.isArray(shipped)) throw new Error('it lists no files')
    } catch (e) {
      shipped = null
      holdsUnknown = `packageHolds was not computed: package.json could not be read for what it ships: ${errorText(e)}`
    }
  }

  const files = new Map()
  const tasks = []
  const notExported = []
  for (const c of readCases(ctx)) {
    const m = c.manifest
    const shape = m ? validateManifest(m) : { ok: false, problems: [c.unreadable || 'not readable'] }
    if (!shape.ok) {
      notExported.push({ id: c.id, reason: `the manifest does not hold: ${shape.problems[0]}` })
      continue
    }
    const outside = hiddenOutside(m, declaration)
    if (outside.length) {
      notExported.push({ id: m.id, reason: `a hidden path is outside the target's test paths: ${outside.join(', ')}` })
      continue
    }
    let brief
    if (m.kind === 'later-fix') {
      const facts = commitFacts({ repo: ctx.root, commit: m.commit, exec: ctx.exec })
      if (!facts.ok) {
        notExported.push({ id: m.id, reason: facts.reason })
        continue
      }
      brief = { kind: m.kind, subject: facts.subject, body: facts.body }
    } else {
      const proposal = fileAt({ repo: ctx.root, commit: m.commit, path: `${m.artifacts.replace(/\/+$/, '')}/proposal.md`, exec: ctx.exec })
      if (!proposal.ok) {
        notExported.push({ id: m.id, reason: `the proposal could not be read: ${proposal.reason}` })
        continue
      }
      brief = { kind: m.kind, proposal: proposal.bytes.toString('utf8') }
    }
    const body = briefBodyOf(brief)
    if (!body) {
      notExported.push({ id: m.id, reason: 'the brief is empty' })
      continue
    }
    const hidden = []
    let unread = null
    for (const f of m.heldBack) {
      const at = fileAt({ repo: ctx.root, commit: m.commit, path: f.path, exec: ctx.exec })
      if (!at.ok) {
        unread = at.reason
        break
      }
      hidden.push({ path: f.path, text: at.bytes.toString('utf8') })
    }
    if (unread) {
      notExported.push({ id: m.id, reason: unread })
      continue
    }
    const dir = `tasks/${m.id}`
    files.set(`${dir}/task.json`, `${JSON.stringify(chronometerTask(m, declaration), null, 2)}\n`)
    files.set(`${dir}/brief.md`, briefOf({ ...brief, line: declaration.briefLine }))
    files.set(`${dir}/contract.md`, contractOf({ hidden, oracle: m.oracle, brief: body, declaration }))
    files.set(`${dir}/allowed.txt`, allowedOf(m, declaration))
    tasks.push({
      id: m.id,
      revision: m.revision,
      kind: m.kind,
      heldOut: m.heldOut,
      oracleFiles: m.size.oracleFiles,
      oracleLines: m.size.oracleLines,
      hiddenFiles: m.heldBack.length,
      hiddenTests: m.size.heldBackTests,
      packageHolds: shipped ? packageHolds(m.oracle.map(o => o.path), shipped).held.length : null
    })
  }
  files.set(`targets/${declaration.name}/target.json`, `${JSON.stringify(declaration, null, 2)}\n`)
  files.set('export.json', `${JSON.stringify({ schema: EXPORT_SCHEMA, chronometer: CHRONOMETER_COMMIT, tasks, notExported, notAdmitted, ...(holdsUnknown ? { packageHoldsReason: holdsUnknown } : {}) }, null, 2)}\n`)

  try {
    for (const [rel, text] of files) {
      const file = join(target, rel)
      mkdirSync(dirname(file), { recursive: true })
      writeFileSync(file, text)
    }
  } catch (e) {
    err(`the export could not be written: ${errorText(e)}`)
    return 1
  }

  if (!tasks.length) out('no admitted case to export: the index is written with no task')
  for (const t of tasks) {
    out(`${t.id}: oracle ${t.oracleFiles} file(s) ${t.oracleLines} line(s); hidden ${t.hiddenFiles} file(s) ${t.hiddenTests ?? 'unknown'} test(s); package holds ${t.packageHolds ?? 'unknown'}`)
  }
  for (const n of notExported) out(`not exported ${n.id}: ${n.reason}`)
  if (holdsUnknown) out(holdsUnknown)
  out(`exported ${tasks.length} task(s) to ${target}; chronometer ${CHRONOMETER_COMMIT.slice(0, 7)}`)
  if (notAdmitted.count === null) out(notAdmitted.reason)
  else out(`cases not admitted by the last build: ${notAdmitted.count}`)
  return 0
}

// --- main -------------------------------------------------------------------------------------

const USAGE = [
  'usage: node evals/ship/replay.mjs <form>',
  '  build [--all | --change <name>... | --fix <commit>...] [--rebuild] [--out <dir>] [--tmp-base <dir>] [--timeout-ms <n>] [--keep] [--json]',
  '  check [--case <id>...] [--admit] [--out <dir>] [--tmp-base <dir>] [--timeout-ms <n>]',
  '  list [--later-fixes] [--json] [--out <dir>]',
  '  export --chronometer --out <dir> [--target <file>] [--cases <dir>]'
].join('\n')

function main(argv) {
  const [form, ...rest] = argv
  if (!form || form === '--help' || form === '-h') {
    out(USAGE)
    return form ? 0 : 1
  }
  if (!FORMS[form]) {
    err(`unknown form ${form}\n${USAGE}`)
    return 1
  }
  try {
    const flags = parseArgs(form, rest)
    if (form === 'build') return cmdBuild(flags)
    if (form === 'check') return cmdCheck(flags)
    if (form === 'list') return cmdList(flags)
    return cmdExport(flags)
  } catch (e) {
    if (e instanceof Usage) {
      err(`${e.message}\n${USAGE}`)
      return 1
    }
    err(`replay ${form} failed: ${errorText(e)}`)
    return 1
  }
}

process.exitCode = main(process.argv.slice(2))
