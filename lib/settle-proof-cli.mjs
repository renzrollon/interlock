// The handlers of the settle tester's verbs, `interlock settle proof-brief`, `merge-tree`,
// `proof-run`, `proof-check` and `proof` (specs: review/proof-capture, review/proof-comment; change settle-tester-proof).
// A handler reads files, asks git, calls one rule module and writes what it answers; the rules live
// in `lib/capture-recipes.mjs`, `lib/merge-tree.mjs`, `lib/proof-manifest.mjs`,
// `lib/proof-scan.mjs` and `lib/settle-proof.mjs`.
//
// - Every refusal is exit 1 with its lines on standard error and nothing on standard output. A
//   refusal with a name of its own (`MERGE RESULT HAS CONFLICTS:`) begins its line, with no prefix,
//   because the skill reads that word.
// - Every file is written through a temporary one and a rename.
// - A verb that halts the tester leaves `halt.json` beside the brief, and only a later success of
//   the verb that wrote it removes it.
// - Nothing in the scratch directory is written or removed unless its marker is the brief's, and
//   nothing is emptied or removed in a directory `proof-brief` cannot have made: a commit can hold
//   both the brief and the marker. `proof-run`, which empties a recipe's own directories, asks only
//   that it lies apart from the repository and the home directory.
// - `proof-run` may run outside the sandbox while an earlier step's code could write wherever it
//   writes, so it follows no link there: a record is a regular file, written through a rename.
// - The records lie where the code a step runs can write. So a verb that writes one prints a seal
//   over them, the last line on standard error, and the next verb takes it as `--seal`
//   (`lib/proof-seal.mjs`). `proof-run` holds the records in memory while its step runs, and
//   compares them after it. `proof-check` seals the manifest, and `proof` takes that seal.
// - A step writes to a file and never to this process's own streams, so nothing it left running can
//   print a seal after the CLI's. The end of that file is printed with each line marked. On Linux a
//   step can reach these streams through /proc, so the session holds the first part of every seal
//   to the one `proof-brief` printed (`skills/settle/tester.md`).
// - A step is given only the variables `lib/proof-env.mjs` lets through, because what its code
//   reads it can publish.
// - The session redirects the platform's answers into fixed paths a step could have put a link at,
//   and may do so outside the sandbox. So `proof` clears those paths before the lines that write
//   there, and refuses when the directory above them is not the one of the brief.
//
// `shared` is the settle family's own flag helpers, handed in by `settleCommand`, so that nothing
// here imports lib/settle-cli.mjs.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  accessSync,
  closeSync,
  constants,
  existsSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readFileSync,
  readSync,
  readdirSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

import { BRIEF_SCHEMA, parseTestCases, planProof, validateCapture } from './capture-recipes.mjs'
import { isObject } from './comment-parts.mjs'
import { fileAtCommit } from './git-object.mjs'
import { LIMITS } from './limits.mjs'
import { GIT_AS_NAMED, buildMergeTree, placeMount } from './merge-tree.mjs'
import { PROOF_SCHEMA, buildManifest, checkFindings, checkRecords, classOf, haltRecord, lookList, shownStrings, withoutRepositories } from './proof-manifest.mjs'
import { stepEnvironment } from './proof-env.mjs'
import { cleanShown, scanFile, scanText } from './proof-scan.mjs'
import { briefProblem, isManifestSeal, isSeal, manifestProblem, manifestSealOf, recordsProblem, sealOf } from './proof-seal.mjs'
import { UPLOADS_DIR, checkPosted, checkRendered, renderProof, renderSummary, uploadLines } from './settle-proof.mjs'
import { verifyExec } from './verify-exec.mjs'

const TREES_SCHEMA = 'interlock.merge-tree/1'
const PROFILE_REL = '.claude/testing/profile.json'
const MARKER = '.interlock-proof'
const SCRATCH_PREFIX = 'interlock-proof-'
/** The `--unfetched` id of this pull request's own target, which the skill fetches before there is a brief. */
const TARGET_FETCH = 'target'
/** The scripts a recipe calls through `$INTERLOCK_CAPTURE`. */
const CAPTURE_DIR = fileURLToPath(new URL('../shared/capture', import.meta.url))
const PATHS_SHOWN = 5
/** The platform's other answers, which the session redirects beside the records. */
const ANSWERS = ['rendered.json', 'posted.json']
// The session's record of what it looked at, which it writes itself.
const FINDINGS = 'findings.json'
// The review loop's records, the run's evidence and the graph, which the assessment reads after the tester.
const ASSESSED = ['.claude/ship/settle', '.claude/ship/merge-confidence.json', '.claude/graph/graph.json']
/** The file in git's directory that gives a commit other parents. */
const GRAFTS = 'info/grafts'

const reasonOf = err => (err && err.message) || String(err)
const firstLineOf = err => String(err?.stderr || reasonOf(err)).trim().split('\n')[0]
// A path comes from the pull request's own code: it must not write a second line.
const oneLine = text => String(text).replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
const asLines = lines => lines.map(line => `${line}\n`).join('')
const inside = (dir, path) => path === dir || path.startsWith(dir + sep)

// The profile names a linked clone, and a pull request can commit a directory that git reads as a
// bare repository, so git is told to use none, and no object that stands in place of another.
function gitText(cwd, args) {
  return execFileSync('git', [...GIT_AS_NAMED, ...args], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

/** End the verb with these lines alone on standard error. */
function refuse(lines) {
  process.stderr.write(asLines([].concat(lines).map(oneLine)))
  process.exit(1)
}

/** Write a file through a new temporary one beside it, so a failed write leaves no half of it and no link is followed. */
function writeWhole(path, text) {
  const temporary = `${path}.${process.pid}.tmp`
  mkdirSync(dirname(path), { recursive: true })
  try {
    writeFileSync(temporary, text, { flag: 'wx' })
    renameSync(temporary, path)
  } catch (err) {
    rmSync(temporary, { force: true })
    throw err
  }
}

const recordText = value => JSON.stringify(value, null, 2) + '\n'
const writeRecord = (path, value) => writeWhole(path, recordText(value))

function readText(io, root, flag, file) {
  try {
    return readFileSync(resolve(root, file), 'utf8')
  } catch (err) {
    return io.die(`--${flag} ${file} could not be read: ${reasonOf(err)}`)
  }
}

function readObject(io, root, flag, file) {
  return parseObject(io, flag, file, readText(io, root, flag, file))
}

function parseObject(io, flag, file, text) {
  let value
  try {
    value = JSON.parse(text)
  } catch (err) {
    io.die(`--${flag} ${file} is not JSON: ${reasonOf(err)}`)
  }
  if (!isObject(value)) io.die(`--${flag} ${file} is not a JSON object`)
  return value
}

/** An optional flag's file; a flag given with no file is refused, not read as absent. */
function optionalFile(io, sub, flags, flag, shared) {
  if (flags[flag] === undefined) return null
  const file = shared.strFlag(flags, flag)
  if (!file) io.die(`settle ${sub}: --${flag} needs a value\nusage: ${shared.usage(sub)}`)
  return file
}

const isBrief = value =>
  isObject(value) && value.schema === BRIEF_SCHEMA && typeof value.scratch === 'string' && isAbsolute(value.scratch) && Array.isArray(value.steps)

/** The brief and the text it was parsed from, which is what a seal covers. */
function readBrief(io, root, flags, shared) {
  const file = shared.strFlag(flags, 'brief')
  const briefText = readText(io, root, 'brief', file)
  const brief = parseObject(io, 'brief', file, briefText)
  if (!isBrief(brief)) io.die(`--brief ${file} is not the record "interlock settle proof-brief --out" writes`)
  return { brief, briefText }
}

// --- the seal -----------------------------------------------------------------

/** The seal the caller kept, or null. One that no verb could have printed is a slip, and halts nothing. */
function sealFlag(io, sub, flags, shared, valid = isSeal) {
  const seal = optionalFile(io, sub, flags, 'seal', shared)
  if (seal !== null && !valid(seal)) io.die(`settle ${sub}: --seal ${seal} is no seal: give the word after "proof seal:" as the last verb printed it`)
  return seal
}

const printSeal = seal => process.stderr.write(`proof seal: ${seal}\n`)
const saySeal = state => printSeal(sealOf(state))
const sayUnsealed = what => process.stderr.write(`PROOF SEAL NOT GIVEN: nothing says that ${what} what the CLI wrote\n`)

// --- the halt record ----------------------------------------------------------

const haltPath = (root, briefFile) => join(dirname(resolve(root, briefFile)), 'halt.json')

/** Where the step records lie. */
const recordsDir = root => join(root, '.claude', 'ship', 'proof')

/**
 * Why the brief or the step records are no longer where `proof-brief` wrote them, or null. A step's
 * code can put a link in the place of any directory above them, with the same files behind it, and a
 * write outside the sandbox would follow it. The seal holds the paths as they were.
 */
function movedState(root, briefFile, brief) {
  if (!isObject(brief.real)) return null
  const now = { state: realOf(dirname(resolve(root, briefFile))), records: realOf(recordsDir(brief.root)) }
  const moved = Object.keys(now).find(key => now[key] !== brief.real[key])
  return moved ? `${brief.real[moved]} is no longer the directory the brief was written for` : null
}

/** Leave the halt record beside the brief: which verb halted the tester, and the line it printed. */
function leaveHalt(root, briefFile, brief, by, line) {
  try {
    const moved = movedState(root, briefFile, brief)
    if (moved) throw new Error(moved)
    writeRecord(haltPath(root, briefFile), haltRecord({ brief, by, line: oneLine(line), home: homedir(), at: new Date().toISOString() }))
  } catch (err) {
    process.stderr.write(`interlock: the halt record was not written: ${reasonOf(err)}\n`)
  }
}

/** Leave the halt record, then refuse with the same lines. The record holds the first one. */
function halt(root, briefFile, brief, by, lines) {
  leaveHalt(root, briefFile, brief, by, [].concat(lines)[0])
  refuse(lines)
}

/** Remove the halt record the same verb left. */
function clearHalt(root, briefFile, by) {
  const path = haltPath(root, briefFile)
  try {
    if (JSON.parse(readFileSync(path, 'utf8')).by === by) rmSync(path, { force: true })
  } catch {
    // No record, or one no reader can use.
  }
}

// --- the scratch directory ----------------------------------------------------

/** Why the brief's scratch directory is not there or not its own, as `{ gone, reason }`, or null. */
function scratchProblem(brief) {
  const found = lstatSync(brief.scratch, { throwIfNoEntry: false })
  if (!found) return { gone: true, reason: `the scratch directory ${brief.scratch} is gone` }
  if (!found.isDirectory()) return { gone: false, reason: `${brief.scratch} is not a directory` }
  let marker = null
  try {
    marker = readFileSync(join(brief.scratch, MARKER), 'utf8').trim()
  } catch {
    // No marker: the directory is not one `proof-brief` made.
  }
  if (!marker || marker !== brief.scratchId) return { gone: false, reason: `${brief.scratch} does not hold this brief's marker` }
  return null
}

function realOf(path) {
  try {
    return realpathSync(path)
  } catch {
    return null
  }
}

/** Whether a file, or anything else that is no directory, stands under `dir`. No link is followed. */
function holdsFile(dir) {
  if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return false
  return readdirSync(dir, { withFileTypes: true }).some(entry => !entry.isDirectory() || holdsFile(join(dir, entry.name)))
}

/**
 * Why the brief's scratch directory, which is there, is not one `proof-brief` can have made, or
 * null. The marker and the id it is held to can both come from a commit, so the path is judged on
 * its own. A temporary directory may lie in the home directory, so a scratch directory may too.
 */
function foreignScratch(root, brief) {
  const { scratch, scratchId } = brief
  if (!scratchId.startsWith(SCRATCH_PREFIX) || basename(scratch) !== scratchId) return `${scratch} does not have the name of a scratch directory`
  if (realOf(scratch) !== scratch) return `${scratch} is not a real path`
  return misplacedScratch(root, brief)
}

/** Why a verb that empties or reads the scratch directory could reach a person's own files, or null. */
function misplacedScratch(root, brief) {
  const scratch = realOf(brief.scratch) ?? brief.scratch
  const top = realOf(answers(root, ['rev-parse', '--show-toplevel']) ?? root)
  if (top && (inside(scratch, top) || inside(top, scratch))) return `${scratch} holds the repository or lies in it`
  const home = realOf(homedir())
  if (home && inside(scratch, home)) return `${scratch} holds the home directory`
  const elsewhere = ['tree', 'out', 'work'].find(name => brief[name] !== join(brief.scratch, name))
  return elsewhere ? `the brief's ${elsewhere} is not in ${brief.scratch}` : null
}

/** Whether git tracks this file, so that a commit can have written it. */
function isTracked(root, file) {
  try {
    return Boolean(answers(root, ['--literal-pathspecs', 'ls-files', '--', realpathSync.native(resolve(root, file))]))
  } catch {
    return false
  }
}

/**
 * The directory at `parts` under the scratch directory, made where it is missing. A step's code can
 * write there, so a part that is a link or a file is refused and never followed. With `empty`, what
 * the last part holds goes first.
 */
function scratchDir(scratch, parts, { empty = false } = {}) {
  let path = scratch
  for (const [i, part] of parts.entries()) {
    path = join(path, part)
    if (empty && i === parts.length - 1) rmSync(path, { recursive: true, force: true })
    const found = lstatSync(path, { throwIfNoEntry: false })
    if (!found) mkdirSync(path)
    else if (!found.isDirectory()) throw new Error(`${path} is not a directory`)
  }
  return path
}

const emptied = (scratch, ...parts) => scratchDir(scratch, parts, { empty: true })

// --- proof-brief --------------------------------------------------------------

/** The linked pull requests' documents, `<n>.json`, in the order of their numbers. */
function readLinked(io, root, dir) {
  let names
  try {
    names = readdirSync(resolve(root, dir)).filter(name => name.endsWith('.json'))
  } catch (err) {
    return io.die(`--linked ${dir} could not be read: ${reasonOf(err)}`)
  }
  return names.sort((a, b) => a.localeCompare(b, 'en', { numeric: true })).map(name => readObject(io, root, 'linked', join(dir, name)))
}

/** The test cases of the plan, or why there are none. A plan that cannot be read stops nothing. */
function readPlan(root, file) {
  if (!file) return { tcs: [], planReason: 'not given' }
  try {
    return { tcs: parseTestCases(readFileSync(resolve(root, file), 'utf8')), planReason: null }
  } catch (err) {
    return { tcs: [], planReason: reasonOf(err) }
  }
}

function answers(cwd, args) {
  try {
    return gitText(cwd, args)
  } catch {
    return null
  }
}

/** Whether `dir` is the top of a git work tree, and not a directory below another one. */
function isClone(dir) {
  const top = answers(dir, ['rev-parse', '--show-toplevel'])
  return top !== null && realpathSync(top) === realpathSync(dir)
}

/** The branch `origin` names as its default, or null when git was never told. */
const defaultBranchOf = root => answers(root, ['symbolic-ref', '--quiet', 'refs/remotes/origin/HEAD'])?.replace('refs/remotes/origin/', '') || null

/**
 * The profile as `branch` holds it, or null when it has none there. Undefined for a person's own
 * file, which is one no step can write: outside the work tree and outside the temporary directory,
 * by its path and by where that leads. The code of an earlier step runs in both, so what git does
 * not track there is no one's word. Throws with the object when git holds other bytes for one than
 * its id names.
 */
function baseProfileOf(top, given, branch) {
  const root = realpathSync(top)
  // `given` may name the work tree through a link above it.
  const file = inside(resolve(top), given) ? join(root, relative(resolve(top), given)) : given
  const path = realpathSync(file)
  if (![root, realpathSync(tmpdir())].some(dir => inside(dir, file) || inside(dir, path))) return undefined
  const held = [file, path].find(at => inside(root, at))
  if (!held) return null
  const commit = answers(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/origin/${branch}`])
  if (!commit) return null
  const read = (type, id) => execFileSync('git', [...GIT_AS_NAMED, 'cat-file', type, id], { cwd: root, stdio: ['ignore', 'pipe', 'pipe'], maxBuffer: 64 * 1024 * 1024 })
  try {
    const bytes = fileAtCommit(read, commit, relative(root, held).split(sep).join('/'))
    return bytes && JSON.parse(bytes.toString('utf8'))
  } catch (err) {
    // An object git could not read, or a file that is no JSON: nothing there is trusted.
    if (err.status !== undefined || err instanceof SyntaxError) return null
    throw err
  }
}

/**
 * The path of each `.env` file git does not track in the working copy and in these clones. A step
 * can read them. They are named for the person who decides whether to run it, and never opened.
 */
function envFiles(root, clones) {
  const names = [':(glob)**/.env', ':(glob)**/.env.*', ':(glob)**/.envrc', ':(exclude,glob)**/node_modules/**']
  return ['', ...clones].flatMap(clone =>
    gitText(resolve(root, clone), ['ls-files', '-z', '--others', '--', ...names]).split('\0').filter(Boolean).map(file => join(clone, file))
  )
}

/**
 * What git makes of each name the assessment hands it, each object put in place of another, and
 * the parents a graft gives a commit. The base is read by its short name, as the assessment reads it: a branch or a tag called
 * `origin/main` comes before the remote's. A name that leads nowhere is left out.
 */
function assessedRefs(root, base) {
  const branch = defaultBranchOf(root)
  const refs = branch ? { 'refs/remotes/origin/HEAD': branch } : {}
  for (const name of ['HEAD', ...(base ? [base, `refs/remotes/${base}`] : []), ...(branch ? [`refs/remotes/origin/${branch}`] : [])]) {
    const id = answers(root, ['rev-parse', '--verify', '--quiet', name])
    if (id) refs[name] = id
  }
  for (const row of (answers(root, ['for-each-ref', '--format=%(refname) %(objectname)', 'refs/replace/']) ?? '').split('\n').filter(Boolean)) {
    const [name, id] = row.split(' ')
    refs[name] = id
  }
  const grafts = resolve(root, answers(root, ['rev-parse', '--git-path', GRAFTS]) ?? '')
  if (statSync(grafts, { throwIfNoEntry: false })?.isFile()) refs[GRAFTS] = sha256Of(readFileSync(grafts))
  return refs
}

/**
 * What an earlier pass may have left in git that makes a name mean something else: no fetch takes
 * it away, and a brief written beside it would take it for how things were.
 */
function plantedNames(root, base) {
  const refs = assessedRefs(root, base)
  const moved = refs[base] !== refs[`refs/remotes/${base}`] ? [base] : []
  return [...moved, ...Object.keys(refs).filter(name => name === GRAFTS || name.startsWith('refs/replace/'))]
}

/**
 * What the assessment reads once the steps have run: each record by its path from the root, with
 * its digest, and each name it hands git. A step can write all of it, so the brief keeps it as it
 * was.
 */
function assessedRecords(root, base) {
  const records = assessedRefs(root, base)
  const add = path => {
    const found = lstatSync(join(root, path), { throwIfNoEntry: false })
    if (found?.isDirectory()) for (const name of readdirSync(join(root, path))) add(join(path, name))
    else if (found) records[path] = found.isFile() ? sha256Of(readFileSync(join(root, path))) : 'no file'
  }
  for (const path of ASSESSED) add(path)
  return records
}

/** Each of those records that is not as the brief holds it, that is new, or that is gone. */
function changedRecords(root, brief) {
  const now = assessedRecords(root, brief.base)
  const then = brief.assessed ?? {}
  return [...new Set([...Object.keys(then), ...Object.keys(now)])].filter(path => then[path] !== now[path]).sort()
}
const recordsChanged = paths => `REVIEW RECORDS CHANGED: ${pathsShown(paths)} — no verdict can be read from them`

function onPath(name) {
  return (process.env.PATH ?? '').split(delimiter).filter(Boolean).some(dir => {
    try {
      const file = join(dir, name)
      accessSync(file, constants.X_OK)
      return statSync(file).isFile()
    } catch {
      return false
    }
  })
}

export function proofBriefCommand(io, root, flags, json, shared) {
  const sub = 'proof-brief'
  shared.requireFlags(io, sub, flags, ['pr', 'out'])
  const changed = shared.changedPaths(io, sub, flags)
  if (changed === null) io.die(`settle ${sub} requires --changed\nusage: ${shared.usage(sub)}`)
  const planFile = optionalFile(io, sub, flags, 'plan', shared)
  const linkedDir = optionalFile(io, sub, flags, 'linked', shared)
  const profileFile = optionalFile(io, sub, flags, 'profile', shared)

  const at = resolve(root)
  const top = answers(at, ['rev-parse', '--show-toplevel'])
  if (!top) io.die(`settle ${sub}: ${at} is not inside a git work tree`)

  const pr = readObject(io, root, 'pr', shared.strFlag(flags, 'pr'))
  const linked = linkedDir ? readLinked(io, root, linkedDir) : []
  const profilePath = profileFile || existsSync(join(at, PROFILE_REL)) ? resolve(at, profileFile ?? PROFILE_REL) : null
  const profile = profilePath ? readObject(io, root, 'profile', profilePath) : null
  const problem = validateCapture(profile?.capture)
  if (problem) io.die(`settle ${sub}: ${profilePath}: ${problem}`)

  const head = pr.web_url ? pr.sha : pr.headRefOid
  const defaultBranch = defaultBranchOf(at)
  const clones = {}
  const origins = {}
  for (const { clone } of profile?.capture?.linked ?? []) {
    const dir = resolve(at, clone)
    clones[clone] = isClone(dir)
    if (clones[clone]) origins[clone] = answers(dir, ['remote', 'get-url', 'origin'])
  }

  const temporary = realpathSync(tmpdir())
  if (inside(realpathSync(top), temporary)) io.die(`settle ${sub}: the temporary directory ${temporary} is inside the repository`)

  const target = pr.web_url ? pr.target_branch : pr.baseRefName
  const planted = plantedNames(at, `origin/${target}`)
  if (planted.length) return refuse([recordsChanged(planted)])
  let baseProfile
  try {
    baseProfile = profilePath ? baseProfileOf(top, profilePath, defaultBranch ?? target) : undefined
  } catch (err) {
    return refuse([recordsChanged([firstLineOf(err)])])
  }

  const out = resolve(root, shared.strFlag(flags, 'out'))
  // Made last, once every input was read, and removed when anything after it fails.
  const scratch = mkdtempSync(join(temporary, SCRATCH_PREFIX))
  let brief
  try {
    brief = planProof({
      profile,
      profilePath,
      baseProfile,
      defaultBranch,
      pr,
      linked,
      ...readPlan(root, planFile),
      changed,
      scratch,
      root: at,
      captureDir: CAPTURE_DIR,
      stepTimeoutMs: LIMITS.proofStepTimeoutMs,
      // A head that is no commit id is the planner's to refuse; it never reaches git.
      headPresent: /^[0-9a-f]+$/i.test(String(head)) && answers(at, ['cat-file', '-e', `${head}^{commit}`]) !== null,
      clones,
      origins,
      envFiles: envFiles(at, linked.length ? Object.keys(origins) : []),
      has: name => (name.includes('/') ? inside(at, resolve(at, name)) && existsSync(resolve(at, name)) : onPath(name))
    })
    brief.change = shared.change || null
    // A gate step takes the profile's `env` when it runs, so the profile is held to what was planned.
    brief.assessed = assessedRecords(at, brief.base)
    brief.profileDigest = profilePath ? sha256Of(readFileSync(profilePath)) : null
    writeFileSync(join(scratch, MARKER), `${brief.scratchId}\n`)
    for (const dir of [dirname(out), recordsDir(at)]) mkdirSync(dir, { recursive: true })
    brief.real = { state: realOf(dirname(out)), records: realOf(recordsDir(at)) }
    writeRecord(out, brief)
  } catch (err) {
    rmSync(scratch, { recursive: true, force: true })
    io.die(`settle ${sub}: ${reasonOf(err)}`)
  }
  io.emit(json, { brief: out, scratch, steps: brief.steps.length, lines: brief.lines.map(oneLine) }, asLines([...brief.lines.map(oneLine), `brief: ${out}`]))
  saySeal({ brief: recordText(brief) })
}

// --- merge-tree ---------------------------------------------------------------

function removeScratch(io, root, flags, json, shared, keepOut) {
  const file = shared.strFlag(flags, 'brief')
  const nothing = reason => io.emit(json, { removed: false, kept: null, reason }, `nothing to remove: ${reason}\n`)
  let brief
  // The skill clears the brief next, and nothing else names the directory: so the line does.
  const kept = reason => {
    const at = isBrief(brief) && !reason.includes(brief.scratch) ? `${brief.scratch}: ` : ''
    return refuse(`SCRATCH NOT REMOVED: ${at}${reason}`)
  }

  try {
    brief = JSON.parse(readFileSync(resolve(root, file), 'utf8'))
  } catch (err) {
    if (err.code === 'ENOENT') return nothing(`there is no brief at ${file}`)
    return kept(`the brief ${file} could not be read: ${reasonOf(err)}`)
  }
  if (!isBrief(brief)) return kept(`${file} is not a brief`)
  const problem = scratchProblem(brief)
  if (problem) return problem.gone ? nothing(problem.reason) : kept(problem.reason)
  const foreign = isTracked(root, file) ? `git tracks the brief ${file}, so a commit may have written it` : foreignScratch(root, brief)
  if (foreign) return kept(foreign)

  const { scratch } = brief
  let out = null
  try {
    // An `out` that holds no file was made for a step's variables alone.
    if (keepOut && holdsFile(join(scratch, 'out'))) out = join(scratch, 'out')
    // The marker goes last, so a removal that failed half way can be run again.
    for (const name of readdirSync(scratch)) {
      if (name !== MARKER && !(out && name === 'out')) rmSync(join(scratch, name), { recursive: true, force: true })
    }
    if (!out) rmSync(scratch, { recursive: true, force: true })
  } catch (err) {
    return kept(reasonOf(err))
  }
  io.emit(json, { removed: true, kept: out, reason: null }, out ? `scratch removed, out kept: ${out}\n` : `scratch removed: ${scratch}\n`)
}

const pathsShown = paths => `${paths.length} path(s): ${paths.slice(0, PATHS_SHOWN).join(', ')}`

/** One linked pull request's tree, built whole and only then moved to its mount. */
async function linkedTree(brief, row, unfetched) {
  const record = { n: row.n, url: row.url, state: 'not tested', reason: row.reason, baseSha: null, head: row.head, mergeTree: null, behind: null, conflicts: [], dir: null }
  if (row.state !== 'planned') return { record, line: null }
  const notTested = reason => oneLine(`LINKED PR NOT TESTED: ${row.url} — ${reason}`)
  // The clone may still hold an older target, and a merge onto that would be reported as tested.
  if (unfetched.length) {
    const reason = `its fetch ${unfetched.join(', ')} was refused or failed`
    return { record: { ...record, reason }, line: notTested(reason) }
  }
  const built = emptied(brief.scratch, 'linked', String(row.n))
  const merged = await buildMergeTree({
    root: resolve(brief.root, row.clone),
    base: `origin/${row.target}`,
    head: row.head,
    dir: built,
    objects: emptied(brief.scratch, 'objects', String(row.n))
  })
  const { state, sameAsHead, ...facts } = merged
  let reason = state === 'conflicts' ? `the merge has conflicts in ${pathsShown(merged.conflicts)}` : state === 'built' ? null : merged.reason
  if (!reason && row.mount) reason = (await placeMount({ tree: brief.tree, mount: row.mount, from: built })).reason
  if (!reason) return { record: { ...record, ...facts, state: 'tested', reason: null, dir: row.mount ? join(brief.tree, row.mount) : built }, line: null }
  rmSync(built, { recursive: true, force: true })
  return { record: { ...record, ...facts, reason, dir: null }, line: notTested(reason) }
}

/** The fetches the caller says did not run: the brief's, by id, and the one of the target. Another id is a slip. */
function unfetchedOf(io, flags, brief, shared) {
  const given = optionalFile(io, 'merge-tree', flags, 'unfetched', shared)
  const ids = given === null ? [] : given.split(',').map(id => id.trim())
  const fetches = Array.isArray(brief.fetch) ? brief.fetch : []
  const target = { id: `of ${brief.base}`, linked: null }
  return ids.map(id => (id === TARGET_FETCH ? target : fetches.find(f => f.id === id)) ?? io.die(`settle merge-tree: --unfetched ${id} is no fetch of the brief`))
}

async function writeTrees(io, root, flags, json, shared) {
  const briefFile = shared.strFlag(flags, 'brief')
  const { brief, briefText } = readBrief(io, root, flags, shared)
  const unfetched = unfetchedOf(io, flags, brief, shared)
  const seal = sealFlag(io, 'merge-tree', flags, shared)
  const out = resolve(root, shared.strFlag(flags, 'out'))
  const stop = line => halt(root, briefFile, brief, 'merge-tree', line)
  const other = briefProblem(seal, briefText)
  if (other) return stop(`MERGE RESULT NOT BUILT: ${other}`)
  try {
    // The record says a tree is there, so an earlier one goes before anything can fail.
    rmSync(out, { force: true })
    const problem = scratchProblem(brief)
    const unusable = problem?.reason ?? foreignScratch(root, brief)
    if (unusable) return stop(`MERGE RESULT NOT BUILT: ${unusable}`)
    const ownFetch = unfetched.find(f => !f.linked)
    if (ownFetch) return stop(`MERGE RESULT NOT BUILT: the fetch ${ownFetch.id} was refused or failed`)
    for (const name of ['linked', 'objects']) emptied(brief.scratch, name)

    const merged = await buildMergeTree({
      root: brief.root,
      base: brief.base,
      head: brief.head,
      dir: emptied(brief.scratch, 'tree'),
      objects: emptied(brief.scratch, 'objects', '0')
    })
    if (merged.state !== 'built') {
      rmSync(brief.tree, { recursive: true, force: true })
      return stop(merged.state === 'conflicts' ? `MERGE RESULT HAS CONFLICTS: ${pathsShown(merged.conflicts)}` : `MERGE RESULT NOT BUILT: ${merged.reason}`)
    }

    const linked = []
    const lines = []
    for (const row of brief.linked ?? []) {
      const { record, line } = await linkedTree(brief, row, unfetched.filter(f => f.linked === row.n).map(f => f.id))
      linked.push(record)
      if (line) lines.push(line)
    }
    const main = { ...merged, base: brief.base, head: brief.head, dir: brief.tree }
    const record = { schema: TREES_SCHEMA, scratch: brief.scratch, main, linked, lines }
    writeRecord(out, record)
    clearHalt(root, briefFile, 'merge-tree')
    io.emit(json, record, asLines([`merge result: ${main.mergeTree.slice(0, 12)}, ${main.behind} commit(s) behind`, ...lines]))
    if (seal === null) sayUnsealed('the brief is')
    saySeal({ brief: briefText, trees: recordText(record) })
  } catch (err) {
    stop(`MERGE RESULT NOT BUILT: ${firstLineOf(err)}`)
  }
}

export function mergeTreeCommand(io, root, flags, json, shared) {
  const sub = 'merge-tree'
  shared.requireFlags(io, sub, flags, ['brief'])
  const remove = shared.boolFlag(io, sub, flags, 'remove')
  const keepOut = shared.boolFlag(io, sub, flags, 'keep-out')
  const out = optionalFile(io, sub, flags, 'out', shared)
  if (remove === Boolean(out)) io.die(`settle ${sub}: give one of --out and --remove\nusage: ${shared.usage(sub)}`)
  for (const flag of ['seal', 'unfetched']) {
    if (remove && flags[flag] !== undefined) io.die(`settle ${sub}: --${flag} is only read with --out\nusage: ${shared.usage(sub)}`)
  }
  if (keepOut && !remove) io.die(`settle ${sub}: --keep-out is only read with --remove\nusage: ${shared.usage(sub)}`)
  return remove ? removeScratch(io, root, flags, json, shared, keepOut) : writeTrees(io, root, flags, json, shared)
}

// --- proof-run ----------------------------------------------------------------

/**
 * The text of a step's record file; empty when it has none. A link, at the file or at its directory,
 * is refused: one that leads nowhere would read as no record, and a write would follow it.
 */
function recordTextOf(step) {
  const dir = dirname(step.record)
  const above = lstatSync(dir, { throwIfNoEntry: false })
  if (!above) return ''
  if (!above.isDirectory()) throw new Error(`${dir} is not a directory`)
  const found = lstatSync(step.record, { throwIfNoEntry: false })
  if (!found) return ''
  if (!found.isFile()) throw new Error(`${step.record} is not a regular file`)
  return readFileSync(step.record, 'utf8')
}

/** The records in that text, oldest first. Throws on a line that is not one. */
function parseRecords(text) {
  return text.split('\n').filter(line => line.trim()).map(line => {
    const record = JSON.parse(line)
    if (!isObject(record)) throw new Error('a line is not a JSON object')
    return record
  })
}

/** Why the tree record cannot be used for this brief, or null, with the record and its text. */
function readTrees(root, file, brief) {
  let trees
  let treesText = null
  try {
    treesText = readFileSync(resolve(root, file), 'utf8')
    trees = JSON.parse(treesText)
  } catch (err) {
    return { trees: null, treesText, problem: `the tree record ${file} could not be read: ${reasonOf(err)}` }
  }
  return { trees, treesText, problem: checkRecords({ brief: { ...brief, steps: [] }, trees, exec: {} })[0] ?? null }
}

/** Why a `prepare` step before `step` leaves it no ground, or null. */
function unprepared(brief, step, records) {
  for (const earlier of brief.steps.slice(0, Math.max(0, brief.steps.indexOf(step)))) {
    if (earlier.phase !== 'prepare') continue
    let last
    try {
      last = parseRecords(records[earlier.id]).at(-1)
    } catch (err) {
      return `the record of prepare step ${earlier.id} could not be read: ${reasonOf(err)}`
    }
    if (!last) return `prepare step ${earlier.id} has no record`
    if (last.command !== earlier.command) return `the record of prepare step ${earlier.id} is for another command`
    if (last.exitCode !== 0) return `prepare step ${earlier.id} did not pass: exit ${last.exitCode}`
  }
  return null
}

/** Why a linked pull request's gate step has no tree to run in, or null. */
function untested(step, trees) {
  if (step.phase !== 'linked-gate') return null
  const n = Number(/^l(\d+)-/.exec(step.id)?.[1])
  const row = (Array.isArray(trees.linked) ? trees.linked : []).find(l => l.n === n)
  if (row?.state === 'tested') return null
  return `linked pull request ${row?.url ?? n} was not tested${row?.reason ? `: ${row.reason}` : ''}`
}

/** Why the test profile is not the one the brief was planned from, or null. */
function otherProfile(brief) {
  if (!brief.profileDigest) return null
  try {
    if (sha256Of(readFileSync(brief.profile)) === brief.profileDigest) return null
  } catch {
    // Gone is changed.
  }
  return `the test profile ${brief.profile} changed after the brief was made`
}

/** Every step's record file as it is now, by step id. */
const allRecords = brief => Object.fromEntries(brief.steps.map(step => [step.id, recordTextOf(step)]))

/** Whether what `read` gives is still `text`. What can no longer be read is not. */
function holds(read, text) {
  try {
    return read() === text
  } catch {
    return false
  }
}

const fileHolds = (path, text) => holds(() => readFileSync(path, 'utf8'), text)
const recordHolds = (step, text) => holds(() => recordTextOf(step), text)

/** A recipe's own directories, made before each of its steps and emptied at the first. */
function recipeDirs(brief, step) {
  const empty = brief.steps.find(s => s.phase === 'capture' && s.recipe === step.recipe) === step
  return ['out', 'work'].map(name => scratchDir(brief.scratch, [name, step.recipe], { empty }))
}

/** A new file for a step's output, in a new directory, so that no link an earlier step left is followed. */
function outputFile(scratch) {
  const path = join(mkdtempSync(join(scratch, 'log-')), 'output.txt')
  return { path, fd: openSync(path, 'ax+') }
}

/** Print the end of a step's output and where the whole of it is. No line of it can pass for the CLI's own. */
function sayOutput({ path, fd }) {
  const most = LIMITS.maxProofStepOutputChars
  const { size } = fstatSync(fd)
  const bytes = Buffer.alloc(Math.min(size, most))
  const read = readSync(fd, bytes, 0, bytes.length, size - bytes.length)
  closeSync(fd)
  const lines = bytes.toString('utf8', 0, read).split(/\r\n|[\n\v\f\r\x85\u2028\u2029]/)
  if (lines.at(-1) === '') lines.pop()
  const kept = []
  for (let room = most; lines.length && room > 0; room -= kept[0].length + 1) kept.unshift(`| ${lines.pop()}`.slice(0, room))
  const part = size > read || lines.length ? 'the end of ' : ''
  process.stderr.write(asLines([size ? `step output, ${part}${size} bytes in ${path}:` : 'step output: none', ...kept]))
}

export function proofRunCommand(io, root, flags, json, shared) {
  const sub = 'proof-run'
  shared.requireFlags(io, sub, flags, ['brief', 'trees', 'step'])
  const declined = shared.boolFlag(io, sub, flags, 'declined')
  const briefFile = shared.strFlag(flags, 'brief')
  const treesFile = shared.strFlag(flags, 'trees')
  const seal = sealFlag(io, sub, flags, shared)
  const { brief, briefText } = readBrief(io, root, flags, shared)
  const id = shared.strFlag(flags, 'step')
  const step = brief.steps.find(s => s.id === id)
  const stop = line => halt(root, briefFile, brief, sub, line)
  // A `prepare` step that did not run halts the pass; any other one reads `not run`.
  const notRun = why => (step?.phase === 'prepare' ? stop : refuse)(`PROOF STEP NOT RUN: ${id} — ${why}`)

  // The ground is read before anything else is said of the step.
  const ground = briefProblem(seal, briefText) ?? scratchProblem(brief)?.reason ?? misplacedScratch(root, brief) ?? movedState(root, briefFile, brief)
  if (ground) return stop(`PROOF GROUND MISSING: ${ground}`)
  // Before anything else of the records: an earlier step may have ended this verb before it compared them.
  const before = changedRecords(resolve(root), brief)
  if (before.length) return stop(recordsChanged(before))
  const { trees, treesText, problem } = readTrees(root, treesFile, brief)
  if (problem) return stop(`PROOF GROUND MISSING: ${problem}`)
  let records
  try {
    records = allRecords(brief)
  } catch (err) {
    return stop(`PROOF GROUND MISSING: a step record could not be read: ${reasonOf(err)}`)
  }
  const missing = recordsProblem(seal, { brief: briefText, trees: treesText, records }) ?? unprepared(brief, step, records)
  if (missing) return stop(`PROOF GROUND MISSING: ${missing}`)

  if (!step) return notRun('the brief holds no such step')
  const skipped = untested(step, trees)
  if (skipped) return process.stdout.write(`${oneLine(`PROOF STEP SKIPPED: ${id} — ${skipped}`)}\n`)
  if (declined) return step.phase === 'prepare' ? stop(`PROOF GROUND MISSING: prepare step ${id} was declined`) : notRun('declined')
  if (step.refused) return notRun(step.refused)
  const profile = otherProfile(brief)
  if (profile) return stop(`PROOF GROUND MISSING: ${profile}`)
  // Outside the sandbox a changed command would run with all the person can do, so it needs the seal.
  if (seal === null && step.unsandboxed === true) return notRun('it is marked unsandboxed and no --seal was given')

  let dirs
  let output
  try {
    if (!statSync(step.cwd, { throwIfNoEntry: false })?.isDirectory()) return notRun(`its directory ${step.cwd} is not there`)
    // The merge result may hold a link there, and what runs behind it is no gate of the merge result.
    const real = realpathSync(step.cwd)
    if (![brief.tree, join(brief.scratch, 'linked')].some(dir => inside(realOf(dir) ?? dir, real))) return notRun(`its directory ${step.cwd} leads out of the merged tree`)
    parseRecords(records[id])
    dirs = step.phase === 'capture' ? recipeDirs(brief, step) : ['out', 'work'].map(name => scratchDir(brief.scratch, [name]))
    output = outputFile(brief.scratch)
  } catch (err) {
    return notRun(reasonOf(err))
  }
  const { every = [], gate = [] } = brief.passEnv ?? {}
  const { env, withheld } = stepEnvironment(process.env, { phase: step.phase, pass: step.phase === 'gate' ? [...every, ...gate] : every })
  Object.assign(env, {
    INTERLOCK_PROOF_ROOT: brief.root,
    INTERLOCK_PROOF_TREE: brief.tree,
    INTERLOCK_PROOF_LINKED: join(brief.scratch, 'linked'),
    INTERLOCK_PROOF_OUT: dirs[0],
    INTERLOCK_PROOF_WORK: dirs[1],
    INTERLOCK_CAPTURE: CAPTURE_DIR
  })
  if (step.phase === 'capture') {
    const { corrections = [] } = brief.recipes?.find(r => r.id === step.recipe) ?? {}
    env.INTERLOCK_PROOF_CORRECTIONS = corrections.map(c => c.id).join(',')
  }
  if (withheld.length) {
    // A gate step loses the few that read as a secret; any other step all but a few, so they are counted.
    const which = step.phase === 'gate' || step.phase === 'linked-gate' ? `, which read as secrets: ${withheld.join(', ')}` : ''
    process.stderr.write(`${oneLine(`step environment: ${withheld.length} variable(s) not passed on${which} (capture.env of the test profile names what a step needs)`)}\n`)
  }
  if (seal === null) sayUnsealed('the brief and the records are')
  let observed = null
  const code = verifyExec({
    // With no `root` and no `record` it writes no file: a ship run beside this pass reads the
    // repository's timing lines, and the record is written below.
    kind: step.kind,
    command: step.command,
    cwd: step.cwd,
    // Only this project's own gate takes this project's test environment.
    profilePath: step.phase === 'gate' ? brief.profile : null,
    present: env,
    timeoutMs: step.timeoutMs,
    output: output.fd,
    onRecord: line => {
      observed = line
    }
  })
  sayOutput(output)
  // What the step's own code could have written, against what this process read before it.
  const moved = movedState(root, briefFile, brief)
  const changed = [
    ...(moved ? ['the directory of the records'] : []),
    ...(otherProfile(brief) ? [`the test profile ${brief.profile}`] : []),
    ...(fileHolds(resolve(root, briefFile), briefText) ? [] : ['the brief']),
    ...(fileHolds(resolve(root, treesFile), treesText) ? [] : ['the tree record']),
    ...brief.steps.filter(s => !recordHolds(s, records[s.id])).map(s => `the record of step ${s.id}`)
  ]
  const forged = changedRecords(resolve(root), brief)
  if (changed.length || forged.length) {
    return stop([
      ...(forged.length ? [recordsChanged(forged)] : []),
      `PROOF GROUND MISSING: step ${id} ran, and after it these were changed: ${[...changed, ...(forged.length ? ["the review's records"] : [])].join(', ')}`
    ])
  }
  if (observed === null) return notRun('it did not start')
  records[id] += observed
  try {
    writeWhole(step.record, records[id])
  } catch (err) {
    return notRun(`its record could not be written: ${reasonOf(err)}`)
  }
  const line = `proof step ${id}: exit ${code} in ${(JSON.parse(observed).durationMs / 1000).toFixed(1)} s`
  if (code !== 0 && step.phase === 'prepare') {
    leaveHalt(root, briefFile, brief, sub, line)
  } else if (code === 0) clearHalt(root, briefFile, sub)
  // The seal is over what this process held, not over what the files hold by now.
  process.stderr.write(`${line}\n`)
  saySeal({ brief: briefText, trees: treesText, records })
  process.exit(code)
}

// --- proof-check --------------------------------------------------------------

/**
 * What the recipes left under `out`, each `{ path, recipe, regular, bytes }` with its path from
 * there on. Only a regular file is an artefact: the pull request's own code writes the directory,
 * so a link in it is named and never followed.
 */
function artefactsOf(out) {
  const found = lstatSync(out, { throwIfNoEntry: false })
  if (!found) return []
  if (!found.isDirectory()) throw new Error(`${out} is not a directory`)
  const artefacts = []
  const walk = (dir, below) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = below ? `${below}/${entry.name}` : entry.name
      const at = join(dir, entry.name)
      if (entry.isDirectory()) walk(at, path)
      else artefacts.push({ path, recipe: below ? path.slice(0, path.indexOf('/')) : null, regular: entry.isFile(), bytes: entry.isFile() ? lstatSync(at).size : null })
    }
  }
  walk(out, '')
  return artefacts.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
}

function listArtefacts(io, brief, json) {
  let artefacts
  try {
    artefacts = artefactsOf(brief.out)
  } catch (err) {
    return io.die(`settle proof-check: ${reasonOf(err)}`)
  }
  const at = a => join(brief.out, a.path)
  const { look, notLooked } = lookList(artefacts)
  const files = artefacts.filter(a => a.regular && classOf(a.path) !== 'image')
  const lines = [
    ...look.map(a => `look: ${at(a)}`),
    ...notLooked.map(a => `not looked at: ${at(a)}`),
    ...files.map(a => `file: ${at(a)} (${a.bytes} bytes)`)
  ]
  io.emit(
    json,
    { look: look.map(at), notLooked: notLooked.map(at), files: files.map(a => ({ path: at(a), bytes: a.bytes })) },
    asLines(lines.length ? lines.map(oneLine) : ['nothing to look at'])
  )
}

/** The session's record, with each path it copied from a `look:` line made relative as the artefacts are. */
function readFindings(root, file, out) {
  let record
  try {
    record = JSON.parse(readFileSync(resolve(root, file), 'utf8'))
  } catch (err) {
    return { record: null, problem: `${file} could not be read: ${reasonOf(err)}` }
  }
  if (isObject(record)) {
    for (const key of ['looked', 'unseen']) {
      if (Array.isArray(record[key])) record[key] = record[key].map(p => (typeof p === 'string' && p.startsWith(out + sep) ? p.slice(out.length + 1) : p))
    }
  }
  return { record, problem: null }
}

/** The repository's git identity, the home directory, and the rules that have nothing to look for. */
function identityRules(brief) {
  const rules = {
    allow: brief.privacy?.allow ?? [],
    deny: brief.privacy?.deny ?? [],
    userName: answers(brief.root, ['config', 'user.name']) ?? '',
    userEmail: answers(brief.root, ['config', 'user.email']) ?? '',
    home: homedir()
  }
  // The scan decides which name is too short and which home names nobody, so it is asked.
  const { userName, userEmail, home } = rules
  const notChecked = [
    ...(scanText(userName, { userName }).length ? [] : ['git user name']),
    ...(scanText(userEmail, { userEmail }).length ? [] : ['git email']),
    ...(cleanShown(home, { home }).text === '~' ? [] : ['home directory'])
  ]
  return { rules, notChecked }
}

const sha256Of = bytes => createHash('sha256').update(bytes).digest('hex')
const hitLine = (place, { kind, field, line }) => `${place}: ${kind}${field ? ` ${field}` : ''}${line ? `, line ${line}` : ''}`

/** Hash and scan every regular file. A transcript is read here and scanned where it is shown. */
function scanArtefacts(artefacts, out, rules) {
  const hits = []
  const texts = new Map()
  let scanned = 0
  const rows = artefacts.map(a => {
    if (!a.regular) return a
    // It is not sent whatever it holds, and one of any size could be more than a process can read.
    if (a.bytes > LIMITS.maxProofFileBytes) return { ...a, leftOut: `larger than the file bound (${a.bytes} bytes)` }
    const bytes = readFileSync(join(out, a.path))
    const { read, hits: found, reason } = scanFile({ name: a.path, bytes, ...rules })
    const row = { ...a, sha256: sha256Of(bytes), bytes: bytes.length }
    if (classOf(a.path) === 'transcript') {
      if (!read) return { ...row, utf8: false }
      texts.set(a.path, bytes.toString('utf8'))
      return row
    }
    if (!read) return { ...row, leftOut: reason ?? (/\.pdf$/i.test(a.path) ? 'the scan cannot read its properties' : 'the scan cannot read this type') }
    scanned++
    hits.push(...found.map(hit => [a.path, hit]))
    return row
  })
  return { rows, texts, scanned, hits }
}

export function proofCheckCommand(io, root, flags, json, shared) {
  const sub = 'proof-check'
  const usage = why => io.die(`settle ${sub}: ${why}\nusage: ${shared.usage(sub)}`)
  shared.requireFlags(io, sub, flags, ['brief'])
  const listing = shared.boolFlag(io, sub, flags, 'list')
  const [findingsFile, treesFile, outFile] = ['findings', 'trees', 'out'].map(flag => optionalFile(io, sub, flags, flag, shared))
  if (listing === Boolean(findingsFile)) usage('give one of --list and --findings')
  if (listing && (treesFile || outFile)) usage('--trees and --out are only read with --findings')
  if (!listing && !(treesFile && outFile)) usage('--findings needs --trees and --out')
  const briefFile = shared.strFlag(flags, 'brief')
  const seal = sealFlag(io, sub, flags, shared)
  const { brief, briefText } = readBrief(io, root, flags, shared)
  if (listing) {
    const other = briefProblem(seal, briefText) ?? movedState(root, briefFile, brief)
    if (other) return halt(root, briefFile, brief, sub, `PROOF NOT CHECKED: ${other}`)
    // The session writes its record next, and a step may have put a link there.
    rmSync(join(recordsDir(resolve(root)), FINDINGS), { recursive: true, force: true })
    return listArtefacts(io, brief, json)
  }

  const out = resolve(root, outFile)
  const unchecked = problems => halt(root, briefFile, brief, sub, [`PROOF NOT CHECKED: ${problems.length} problem(s)`, ...problems])
  const forged = changedRecords(resolve(root), brief)
  if (forged.length) return unchecked([recordsChanged(forged)])
  // Before anything is written or removed there: the directory may be a link by now.
  const moved = movedState(root, briefFile, brief)
  if (moved) return unchecked([moved])
  // A refusal leaves no manifest, an earlier one included.
  rmSync(out, { force: true })

  const problems = []
  const scratch = scratchProblem(brief)?.reason ?? misplacedScratch(root, brief)
  if (scratch) problems.push(scratch)
  const { trees, treesText, problem: treesProblem } = readTrees(root, treesFile, brief)
  if (treesProblem) problems.push(treesProblem)
  const exec = {}
  const records = {}
  for (const step of brief.steps) {
    try {
      records[step.id] = recordTextOf(step)
      exec[step.id] = parseRecords(records[step.id])
    } catch (err) {
      problems.push(`the record of step ${step.id} could not be read: ${reasonOf(err)}`)
    }
  }
  if (seal === null) sayUnsealed('the brief and the records are')
  const sealProblem = recordsProblem(seal, { brief: briefText, trees: treesText, records })
  if (sealProblem) problems.push(sealProblem)
  if (!treesProblem) problems.push(...checkRecords({ brief, trees, exec }))
  const { record, problem: findingsProblem } = readFindings(root, findingsFile, brief.out)
  let artefacts = []
  try {
    artefacts = artefactsOf(brief.out)
  } catch (err) {
    problems.push(reasonOf(err))
  }
  problems.push(...(findingsProblem ? [findingsProblem] : checkFindings({ record, artefacts })))
  if (problems.length) return unchecked(problems)

  const { rules, notChecked } = identityRules(brief)
  let scan
  try {
    scan = scanArtefacts(artefacts, brief.out, rules)
  } catch (err) {
    return unchecked([`an artefact could not be read: ${reasonOf(err)}`])
  }
  const manifest = buildManifest({ brief, trees, exec, artefacts: scan.rows, record, notChecked, at: new Date().toISOString() })
  manifest.privacy.scanned = scan.scanned

  const transcripts = Object.fromEntries(manifest.artefacts.filter(a => scan.texts.has(a.path)).map(a => [a.id, scan.texts.get(a.path)]))
  const { userName, ...others } = rules
  const unlocated = withoutRepositories(manifest)
  // The user name is looked for apart, where the address of a pull request does not count.
  const hitsOf = text => [...scanText(text, others), ...scanText(unlocated(text), { userName }).filter(hit => hit.kind === 'git user name')]
  for (const { place, text } of shownStrings(manifest, transcripts)) {
    const transcript = /^artefacts\[(\d+)\] transcript$/.exec(place)
    const name = transcript ? manifest.artefacts[transcript[1]].path : place
    scan.hits.push(...hitsOf(cleanShown(text, rules).text).map(hit => [name, hit]))
  }
  if (scan.hits.length) {
    const refused = new Set(scan.hits.map(([place]) => place)).size
    return halt(root, briefFile, brief, sub, [`PROOF NOT UPLOADED: the scan refused ${refused} file(s)`, ...scan.hits.map(([place, hit]) => hitLine(place, hit))])
  }

  // The next verbs open the files, so the manifest names each by its whole path.
  for (const a of manifest.artefacts) a.path = join(brief.out, a.path)
  writeRecord(out, manifest)
  clearHalt(root, briefFile, sub)
  const captured = manifest.tcs.filter(tc => tc.state === 'captured').length
  const total = manifest.tcs.length
  const { gateState } = manifest
  io.emit(
    json,
    {
      manifest: out,
      gateState,
      captured,
      total,
      scanned: scan.scanned,
      blockers: manifest.findings.filter(f => f.severity === 'blocker').length,
      owed: manifest.owed.length
    },
    `proof checked: ${scan.scanned} file(s) scanned, gate ${gateState}, ${captured} of ${total} test case(s) captured\n`
  )
  printSeal(manifestSealOf(manifest))
}

// --- proof --------------------------------------------------------------------

/** Whether the file is where a recipe leaves one, and no link stands on the way to it. */
function inPlace({ path, recipe }) {
  const under = recipe ? `${sep}out${sep}${recipe}${sep}` : `${sep}out${sep}`
  return isAbsolute(path) && path.includes(under) && realpathSync(path) === path
}

/**
 * Read these artefacts again and refuse when one is not the file that was scanned. Returns their
 * bytes by id, so what is shown is what was hashed.
 */
function unchanged(artefacts) {
  const bytes = new Map()
  const changed = []
  for (const a of artefacts) {
    try {
      if (inPlace(a)) bytes.set(a.id, readFileSync(a.path))
    } catch {
      // A file that is gone is no longer the one that was scanned.
    }
    if (!bytes.has(a.id) || sha256Of(bytes.get(a.id)) !== a.sha256) changed.push(`PROOF FILE CHANGED: ${a.path}`)
  }
  if (changed.length) refuse(changed)
  return bytes
}

/** The platform's upload answers by artefact id. An answer nobody can read is no answer. */
function readUploads(io, root, dir, artefacts) {
  if (!dir) return {}
  const at = resolve(root, dir)
  if (!statSync(at, { throwIfNoEntry: false })?.isDirectory()) io.die(`--uploads ${dir} is not a directory`)
  const uploads = {}
  for (const { id } of artefacts.filter(a => a.upload)) {
    try {
      uploads[id] = JSON.parse(readFileSync(join(at, `${id}.json`), 'utf8'))
    } catch {
      // The comment lists the file as not uploaded.
    }
  }
  return uploads
}

/**
 * Clear the paths the session redirects the platform's answers into, so that no link a step left
 * there is written through and no answer it left is read. Each is removed itself, never what it
 * leads to. `uploads` is made anew, and the redirects make the files.
 */
function clearAnswers(root, manifest, { uploads }) {
  const dir = recordsDir(resolve(root))
  if (manifest.real && realOf(dir) !== manifest.real.records) refuse(`PROOF NOT RENDERED: ${dir} is no longer the directory the brief was written for`)
  try {
    for (const path of uploads ? [resolve(root, UPLOADS_DIR)] : ANSWERS.map(name => join(dir, name))) rmSync(path, { recursive: true, force: true })
    if (uploads) mkdirSync(resolve(root, UPLOADS_DIR), { recursive: true })
  } catch (err) {
    refuse(`PROOF NOT RENDERED: the platform's answers have no place of their own: ${reasonOf(err)}`)
  }
}

function renderComment(io, root, manifestFile, manifest, { out, uploadsDir, json }) {
  const file = resolve(root, out)
  const artefacts = manifest.artefacts
  const bytes = unchanged(artefacts.filter(a => a.sha256))
  const transcripts = Object.fromEntries(
    artefacts.filter(a => a.class === 'transcript' && !a.leftOut && bytes.has(a.id)).map(a => [a.id, bytes.get(a.id).toString('utf8')])
  )
  const uploads = readUploads(io, root, uploadsDir, artefacts)
  clearAnswers(root, manifest, { uploads: false })
  let rendered
  try {
    rendered = renderProof(manifest, { uploads, transcripts, home: homedir() })
    const { text, chars, embedded, attached, cut } = rendered
    writeWhole(file, `${text}\n`)
    if (manifest.platform === 'gitlab') {
      // The bodies of the note and of the rendering check, each a request file `glab api --input` sends.
      const beside = file.replace(/\.md$/, '')
      writeRecord(`${beside}.note.json`, { body: text })
      writeRecord(`${beside}.markdown.json`, { text, gfm: true, project: manifest.pr.project })
    }
    writeRecord(resolve(root, manifestFile), { ...manifest, comment: { file, embedded, attached, chars, cut } })
  } catch (err) {
    return refuse(`PROOF NOT RENDERED: ${reasonOf(err)}`)
  }
  const { chars, embedded, notUploaded, notWhole, cut } = rendered
  io.emit(
    json,
    { file, chars, embedded, notUploaded, notWhole, cut },
    asLines([
      `proof rendered: ${chars} characters, ${embedded} image(s) embedded`,
      ...notUploaded.map(a => oneLine(`not uploaded: ${a.path} — ${a.reason}`)),
      ...notWhole.map(a => oneLine(`not shown whole: ${a.path}`))
    ])
  )
}

/** The rendering in the platform's answer: GitLab's `{ html }`, or GitHub's page as it is. */
function renderingOf(io, text, file) {
  let html = text
  try {
    html = JSON.parse(text)?.html
  } catch {
    // Not JSON: the rendering itself.
  }
  if (typeof html !== 'string' || !html.trim()) io.die(`--rendered ${file} holds no rendering`)
  return html
}

export function proofCommand(io, root, flags, json, shared) {
  const sub = 'proof'
  const usage = why => io.die(`settle ${sub}: ${why}\nusage: ${shared.usage(sub)}`)
  shared.requireFlags(io, sub, flags, ['manifest'])
  const lines = shared.boolFlag(io, sub, flags, 'upload-lines')
  const summary = shared.boolFlag(io, sub, flags, 'summary')
  const [out, renderedFile, postedFile, uploadsDir] = ['out', 'rendered', 'posted', 'uploads'].map(flag => optionalFile(io, sub, flags, flag, shared))
  if ([lines, summary, out, renderedFile, postedFile].filter(Boolean).length !== 1) usage('give one of --upload-lines, --out, --rendered, --posted and --summary')
  if (uploadsDir && !out) usage('--uploads is only read with --out')
  const publishes = lines || Boolean(out)
  const number = shared.strFlag(flags, 'pr')
  if (publishes && !/^\d+$/.test(number)) usage('--upload-lines and --out need --pr with the number of the pull request')

  const seal = sealFlag(io, sub, flags, shared, isManifestSeal)
  const manifestFile = shared.strFlag(flags, 'manifest')
  const manifest = readObject(io, root, 'manifest', manifestFile)
  if (manifest.schema !== PROOF_SCHEMA || !isObject(manifest.pr) || !Array.isArray(manifest.artefacts)) {
    io.die(`--manifest ${manifestFile} is not the manifest "interlock settle proof-check --out" writes`)
  }
  const other = manifestProblem(seal, manifest)
  if (other) return refuse(`PROOF NOT RENDERED: ${other}`)
  if (summary) {
    const line = renderSummary(manifest)
    return io.emit(json, { line }, `${line}\n`)
  }
  if (publishes && Number(number) !== manifest.pr.number) {
    return refuse(`PROOF NOT RENDERED: the manifest is for pull request ${manifest.pr.number}, and --pr is ${number}`)
  }
  if (publishes && seal === null) sayUnsealed('the manifest is')
  if (lines) {
    unchanged(manifest.artefacts.filter(a => a.upload))
    const uploads = uploadLines(manifest)
    if (uploads.length) clearAnswers(root, manifest, { uploads: true })
    return io.emit(json, { lines: uploads }, asLines(uploads.length ? uploads.map(u => u.line) : ['nothing to upload']))
  }
  if (out) return renderComment(io, root, manifestFile, manifest, { out, uploadsDir, json })

  if (!manifest.comment) io.die(`--manifest ${manifestFile} records no rendered comment: run "interlock settle proof --out" first`)
  if (renderedFile) {
    const { ok, line, images } = checkRendered(manifest, renderingOf(io, readText(io, root, 'rendered', renderedFile), renderedFile))
    if (!ok) return refuse(line)
    return io.emit(json, { images, embedded: manifest.comment.embedded }, `${line}\n`)
  }
  const answer = readObject(io, root, 'posted', postedFile)
  const { ok, line, comment } = checkPosted(manifest, { rendered: readText(io, root, 'manifest', manifest.comment.file), answer })
  // The address is recorded whether or not the bodies match: a comment is there either way.
  writeRecord(resolve(root, manifestFile), { ...manifest, comment })
  if (!ok) return refuse(line)
  const { url, id, bodyMatches } = comment
  io.emit(json, { url, id, bodyMatches }, `${line}\n`)
}
