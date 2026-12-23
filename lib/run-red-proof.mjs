// The proof a test-first run makes of its leading failing-test wave
// (prove-the-leading-tests-fail-first, design §2 to §6 and §8).
//
// A test-first change writes its failing tests before any implementation, and
// the run used to skip that wave's check and trust it. This module is what
// observes it instead: each test file the wave changed is run one time, by one
// agent, through `interlock verify exec`, so the run holds a measured exit code
// for it before the implementation starts. A file that already passes is named;
// so is every file the proof could not show red, with its cause. Nothing a file
// reads halts a run, and nothing here spends a fix attempt or a check slot (D1):
// only a trajectory append that fails, or a judge called off the proof phase, stops.
//
// Three entry points, as `lib/run.mjs` wires them (design §10):
//   - `redProofStep`   plans the proof and emits the step that spawns its agent;
//   - `redProofJudge`  reads the measured record, judges each file, records the
//                      state and advances to the wave after it;
//   - `proofCompareBanners` compares the recorded proof with the final check.
// beside the pure pieces they are built from: `planRedProof`, `judgeRedProof`,
// `redProofBanners` and `redProofEvent`.
//
// A solo run has no wave to prove; `lib/run-solo-proof.mjs` reads its lane's own runs
// with these same pieces.
//
// This module never imports `lib/run.mjs`: building a step and judging one need
// helpers private to it, so `lib/run.mjs` hands the two entry points one object,
// `h`, holding exactly these:
//   for the step:  spawn, makeStep, readProfile, readState, writeWork
//   for the judge: readState, writeState, decorate, finishStep, haltStep,
//                  stateHomeOf, logLaneSpawns, trajectoryHaltStep,
//                  LANE_SPAWN_APPEND_FAILED
//   for both:      WORK_DIR, VERIFY_TIMINGS_PATH
//
// Every pure function takes plain values and never throws: an argument of the
// wrong type reads as empty.

import { existsSync, readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { EFFORT, LIMITS, VERIFY_MODEL } from './limits.mjs'
import { appendRunLogEvent } from './run-log.mjs'
import { clearMeasured, readMeasured } from './run-judge.mjs'
import { openGuarded } from './test-gate.mjs'
import { failingNamesOf, normalizeFailureSignature } from './verify.mjs'
import * as waves from './waves.mjs'
import { RED_PROOF_RESULT_SCHEMA, assembleRedProofPrompt } from './prompts/red-proof.mjs'
import { quote } from './prompts/verify.mjs'

/** The six banners this module raises, each a `### ` heading in docs/04. */
export const RED_PROOF_BANNER_PREFIXES = Object.freeze([
  'LEADING TESTS ALREADY PASS:',
  'RED NOT SHOWN:',
  'RED PROOF SKIPPED:',
  'PROVEN TESTS REMOVED:',
  'PROVEN TESTS STILL FAILING:',
  'PROVEN TESTS NOT COMPARED:'
])

const [ALREADY_PASS, NOT_SHOWN, SKIPPED, REMOVED, STILL_FAILING, NOT_COMPARED] = RED_PROOF_BANNER_PREFIXES

/** Where `verify exec` records the proof's own lines, relative to the repository root. */
export const RED_PROOF_RECORD_PATH = join('.claude', 'ship', 'red-proof-exec.jsonl').split('\\').join('/')

/** The plan file the step writes and the judge reads, under the run's work directory. */
export const RED_PROOF_PLAN_FILE = 'vplan-red-proof.json'

const CONTEXT = 'red-proof'
const OUTCOMES = Object.freeze(['red', 'passes', 'notShown', 'couldNotRun', 'unproven'])
const FIXTURE_DIRS = new Set(['fixtures', '__fixtures__', '__mocks__', '__snapshots__'])

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const asArray = v => (Array.isArray(v) ? v : [])
const isText = v => typeof v === 'string' && v.trim() !== ''
const oneLine = v => String(v == null ? '' : v).replace(/\s+/g, ' ').trim()
const reasonOf = err => oneLine(err && err.message ? err.message : err)

const posix = p => String(p).replace(/\\/g, '/')
const bare = p => posix(p).replace(/^(?:\.\/)+/, '')

function timeOf(value) {
  if (typeof value !== 'string') return null
  const ms = Date.parse(value)
  return Number.isFinite(ms) ? ms : null
}

// "wave 3", or the failing-test wave when the record does not say.
const waveText = wave => (Number.isInteger(wave) ? `wave ${wave}` : 'the failing-test wave')
// A solo lane's proof has no wave: the number it carries is the section's.
const placeOf = record => (record.solo === true ? 'the solo lane' : waveText(record.wave))

/** At most `cap` items joined, and how many more were left off. */
function listOf(items, cap, join_ = '; ') {
  const shown = items.slice(0, cap).join(join_)
  const rest = items.length - cap
  return rest > 0 ? `${shown}; and ${rest} more` : shown
}

// --- planning -------------------------------------------------------------------

/** A repository path is a proof file when it is a test file by name, outside fixture directories. */
export function isProofFile(path) {
  const parts = bare(path).split('/')
  const name = parts.pop() || ''
  if (parts.some(dir => FIXTURE_DIRS.has(dir))) return false
  return /\.(?:test|spec)\.[a-z0-9]+$/i.test(name) || /^test_.+\.py$/.test(name) || /_test\.(?:py|go)$/.test(name)
}

/** The unit working directory as a repository-relative path, '' for the root. */
function unitCwd(unit, root) {
  let cwd = typeof unit.cwd === 'string' ? posix(unit.cwd.trim()) : ''
  if (cwd && isAbsolute(cwd) && typeof root === 'string' && root) cwd = posix(relative(root, cwd))
  cwd = cwd.replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
  return cwd === '.' ? '' : cwd
}

/** The path relative to `cwd`, or null when it lies outside. */
function relativeTo(cwd, path) {
  if (!cwd) return path
  return path.startsWith(`${cwd}/`) ? path.slice(cwd.length + 1) : null
}

/**
 * What the single-file form can be turned into: a function from a quoted path to
 * a command, or the cause it cannot be run (D23).
 */
export function formOf(unit) {
  const form = unit && typeof unit.single_file === 'string' ? unit.single_file.trim() : ''
  if (!form) return { skipped: 'the test profile has no single-file form (unit.single_file)' }
  const tokens = [...form.matchAll(/<([^<>\s]*)>/g)].map(m => m[1])
  const other = tokens.find(name => name !== 'path' && name !== 'file')
  if (other !== undefined) {
    return { skipped: `the single-file form holds <${other}>, which the proof does not fill` }
  }
  // A placeholder the form wraps in quotes of its own gives them up to the path's:
  // kept, they would make the proof's single quotes literal, and the runner would
  // be handed a name no file has and read red for it.
  if (tokens.length) {
    return { command: path => form.replace(/(["'])<(?:path|file)>\1|<(?:path|file)>/g, () => path) }
  }
  const last = form.split(/\s+/).pop() || ''
  if (last.includes('/') || /\.[A-Za-z0-9]{1,5}$/.test(last)) {
    return { skipped: 'the single-file form names a path and has no placeholder' }
  }
  return { command: path => `${form} ${path}` }
}

/** The paths `git status --porcelain -z` names, both sides of a rename. */
function porcelainPaths(text) {
  const out = []
  const entries = String(text).split('\0').filter(Boolean)
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (entry.length < 4 || entry[2] !== ' ') continue
    out.push(entry.slice(3))
    if (/[RC]/.test(entry.slice(0, 2)) && entries[i + 1]) {
      out.push(entries[i + 1])
      i += 1
    }
  }
  return out
}

/**
 * Plan the proof from the paths observed changed when the failing-test wave's
 * last batch was recorded. Pure but for the one git read an empty set owes (D36).
 *
 * @param {string[]} observed
 * @param {object} [options]
 * @param {object} [options.profile]    the test profile
 * @param {string} [options.plannedAt]  the stamp a measured line must meet
 * @param {(path: string) => boolean} [options.exists]  is this repository path in the tree
 * @param {(root: string, args: string[]) => string} [options.gitText]
 * @param {object} [options.limits]     defaults to LIMITS
 * @param {string} [options.root]
 * @param {number} [options.wave]       the wave being proved
 * @returns {{commands: Array<{path: string, command: string}>,
 *   leftOut: Array<{path: string, cause: string, kind: string}>, skipped: string|null,
 *   plannedAt: string|null, recordPath: string, knownFlaky: string[], cwd: string, wave: number|null}}
 */
export function planRedProof(observed, options) {
  const opts = isObject(options) ? options : {}
  const profile = isObject(opts.profile) ? opts.profile : null
  const unit = profile && isObject(profile.unit) ? profile.unit : {}
  const root = typeof opts.root === 'string' ? opts.root : ''
  const cwd = unitCwd(unit, root)
  const plan = {
    commands: [],
    leftOut: [],
    skipped: null,
    plannedAt: typeof opts.plannedAt === 'string' ? opts.plannedAt : null,
    recordPath: RED_PROOF_RECORD_PATH,
    knownFlaky: profile ? asArray(profile.known_flaky).filter(e => typeof e === 'string') : [],
    cwd: cwd || '.',
    wave: Number.isInteger(opts.wave) ? opts.wave : null
  }
  try {
    const skip = cause => ({ ...plan, skipped: cause })
    if (!profile) return skip('the run has no test profile, so there is no single-file form')
    const form = formOf(unit)
    if (form.skipped) return skip(form.skipped)

    let paths = asArray(observed).filter(isText).map(bare)
    if (paths.length === 0) {
      // An empty set is a clean tree or an unreadable one, and only git says which.
      try {
        if (typeof opts.gitText !== 'function') throw new Error('no git reader was given')
        const listing = opts.gitText(root, ['status', '--porcelain', '-z', '--untracked-files=all'])
        if (typeof listing !== 'string') throw new Error('the listing was not text')
        paths = porcelainPaths(listing).map(bare)
      } catch (err) {
        return skip(`the changed paths could not be observed (${reasonOf(err)})`)
      }
    }
    const files = [...new Set(paths.filter(isProofFile))].sort()
    if (files.length === 0) return skip('no test file observed in the wave')

    const present = typeof opts.exists === 'function' ? opts.exists : p => (root ? existsSync(join(root, p)) : true)
    const limits = isObject(opts.limits) ? opts.limits : LIMITS
    const bound = Number.isInteger(limits.maxRedProofFiles) && limits.maxRedProofFiles > 0
      ? limits.maxRedProofFiles
      : LIMITS.maxRedProofFiles
    for (const path of files) {
      const rel = relativeTo(cwd, path)
      if (!present(path)) {
        plan.leftOut.push({ path, cause: 'not in the tree', kind: 'notInTree' })
      } else if (rel === null) {
        plan.leftOut.push({ path, cause: `outside the unit working directory (${cwd})`, kind: 'outsideCwd' })
      } else if (plan.commands.length >= bound) {
        plan.leftOut.push({ path, cause: `past LIMITS.maxRedProofFiles (${bound})`, kind: 'bound' })
      } else {
        // A path that begins with `-` is an option to the runner, quoted or not: the
        // shell strips the quotes. Its absolute form is a filename to every runner.
        // `./` in front is not enough: node --test from 22 on hands its child the
        // bare relative path again, and a passing file exits 1.
        const arg = rel.startsWith('-') ? posix(resolve(root || '.', path)) : rel
        plan.commands.push({ path, command: form.command(quote(arg)) })
      }
    }
    if (plan.commands.length === 0) {
      const named = plan.leftOut.map(l => `${l.path} (${l.cause})`)
      return skip(`every test file observed was left out: ${listOf(named, bound)}`)
    }
    return plan
  } catch (err) {
    return { ...plan, commands: [], skipped: `the proof could not be planned (${reasonOf(err)})` }
  }
}

// --- judging --------------------------------------------------------------------

/** The agent's per-file reports, from the array it gave or the result object around it. */
function reportedFiles(reported) {
  if (Array.isArray(reported)) return reported.filter(isObject)
  if (isObject(reported) && Array.isArray(reported.files)) return reported.files.filter(isObject)
  return []
}

const countOf = v => (Number.isInteger(v) && v >= 0 ? v : null)

/**
 * The lines measured for one command since the plan's stamp, oldest first: what a
 * file's outcome is read from, here and in `lib/run-solo-proof.mjs`.
 */
export function linesSince(measured, plannedAt, command = null) {
  const plannedMs = timeOf(plannedAt)
  return asArray(isObject(measured) ? measured.lines : null).filter(l => {
    if (!isObject(l) || typeof l.command !== 'string' || !Number.isInteger(l.exitCode)) return false
    if (command !== null && l.command.trim() !== command.trim()) return false
    const at = timeOf(l.at)
    return plannedMs === null || at === null || at >= plannedMs
  })
}

/** A path the entry could name: as a repository path, and as one relative to the unit directory. */
function flakyPaths(plan, path) {
  const cwd = plan.cwd && plan.cwd !== '.' ? plan.cwd : ''
  const rel = relativeTo(cwd, path)
  return new Set([path, ...(rel === null ? [] : [rel])])
}

export const outcomeOf = code =>
  code === 0 ? 'passes' : Number.isInteger(code) && code >= 1 && code <= 125 ? 'red' : 'couldNotRun'

/** Why a file has no measured line: the record's own state, never one reason for all. */
function unmeasuredCause(reason) {
  if (typeof reason === 'string' && reason.startsWith('unreadable')) {
    const why = oneLine(reason.replace(/^unreadable:?\s*/, ''))
    return `no measured line: the record is unreadable${why ? ` (${why})` : ''}`
  }
  if (reason === 'absent') return 'no measured line (the record is absent)'
  return 'no measured line for its command'
}

/**
 * Judge each proof file from the exit code `verify exec` measured (D17, D4, D15,
 * D25): the first line at or after the plan's stamp decides, the agent's own code
 * is never read, and `known_flaky` entries are exact text.
 *
 * On a plan marked `solo` the first RED line decides, where there is one: that lane
 * is told to correct a leading test that passes and to run it again, so its first run
 * is not its answer.
 *
 * @param {object} plan  from `planRedProof`
 * @param {{lines?: object[], reason?: string|null}} measured  from `readMeasured`
 * @param {object[]|{files: object[]}} reported  what the agent reported per file
 * @returns {{wave: number|null, files: object[], failing: {names: string[], complete: boolean},
 *   leftOut: object[], skipped: string|null, counts: object}}
 */
export function judgeRedProof(plan, measured, reported) {
  const given = isObject(plan) ? plan : {}
  const empty = (skipped, extra = {}) => ({
    wave: Number.isInteger(given.wave) ? given.wave : null,
    ...(given.solo === true ? { solo: true } : {}),
    files: [],
    failing: { names: [], complete: true },
    leftOut: asArray(given.leftOut).filter(isObject),
    skipped,
    counts: Object.fromEntries(OUTCOMES.map(o => [o, 0])),
    ...extra
  })
  try {
    if (!isObject(plan)) return empty('the proof plan could not be read')
    if (isText(plan.skipped)) return empty(plan.skipped)
    const record = isObject(measured) ? measured : {}
    const reports = reportedFiles(reported)
    const flakyEntries = asArray(plan.knownFlaky).filter(e => typeof e === 'string').map(bare)
    // A path-shaped entry normalises to the bare placeholder, which would match any
    // failing name that is itself a path; only a name-shaped entry is read as a name.
    const flakyNames = new Set(
      asArray(plan.knownFlaky).filter(isText).map(normalizeFailureSignature).filter(n => n !== '<path>')
    )

    const files = []
    for (const entry of asArray(plan.commands).filter(isObject)) {
      const { path, command } = entry
      if (typeof path !== 'string' || typeof command !== 'string') continue
      const own = linesSince(record, plan.plannedAt, command)
      const line = (plan.solo === true && own.find(l => outcomeOf(l.exitCode) === 'red')) || own[0]
      const exitCode = line ? line.exitCode : null
      const rel = relativeTo(plan.cwd && plan.cwd !== '.' ? plan.cwd : '', path)
      const report =
        reports.find(r => typeof r.path === 'string' && bare(r.path) === path) ||
        reports.find(r => typeof r.path === 'string' && rel !== null && bare(r.path) === rel)
      const file = { path, outcome: 'unproven', exitCode, names: [], complete: true }
      if (countOf(report && report.passing) !== null) file.passing = report.passing

      if (flakyEntries.some(e => flakyPaths(plan, path).has(e))) {
        file.outcome = 'notShown'
        file.cause = 'known_flaky names the file'
      } else if (!line) {
        file.cause = unmeasuredCause(record.reason)
      } else {
        file.outcome = outcomeOf(exitCode)
        if (file.outcome === 'couldNotRun') file.cause = `could not run (exit ${exitCode})`
        if (file.outcome === 'red') {
          const all = asArray(report && report.names).filter(isText).map(oneLine)
          const kept = [...new Set(all.filter(n => !flakyNames.has(normalizeFailureSignature(n))))]
          if (all.length > 0 && kept.length === 0) {
            file.outcome = 'notShown'
            file.cause = 'every failing name it reported is in known_flaky'
          } else {
            file.names = kept
          }
        }
      }
      files.push(file)
    }

    // Held to the carried bound across the whole proof, with a mark for a cut.
    let room = LIMITS.carriedFailingNames
    let cut = false
    const names = []
    for (const file of files) {
      if (file.names.length === 0) continue
      const taken = file.names.slice(0, Math.max(room, 0))
      room -= taken.length
      if (taken.length < file.names.length) {
        file.complete = false
        cut = true
      }
      file.names = taken
      names.push(...taken)
    }
    const counts = Object.fromEntries(OUTCOMES.map(o => [o, files.filter(f => f.outcome === o).length]))
    return {
      wave: Number.isInteger(plan.wave) ? plan.wave : null,
      ...(plan.solo === true ? { solo: true } : {}),
      files,
      failing: { names, complete: !cut },
      leftOut: asArray(plan.leftOut).filter(isObject),
      skipped: null,
      counts
    }
  } catch (err) {
    return empty(`the proof could not be judged (${reasonOf(err)})`)
  }
}

// --- banners --------------------------------------------------------------------

/**
 * The banners a judged proof raises (design §5): files that already pass, files
 * the proof could not show red, or the cause it was skipped. All red raises none.
 *
 * @param {object} record  from `judgeRedProof`
 * @returns {string[]}
 */
export function redProofBanners(record) {
  let at = waveText(null)
  try {
    if (!isObject(record)) return []
    at = placeOf(record)
    if (isText(record.skipped)) {
      return [`${SKIPPED} ${at}: ${oneLine(record.skipped)} — the leading tests were not proven red, and the run goes on`]
    }
    const files = asArray(record.files).filter(isObject)
    const cap = LIMITS.maxRedProofFiles
    const banners = []
    const passing = files.filter(f => f.outcome === 'passes')
    if (passing.length) {
      const named = passing.map(f => (countOf(f.passing) !== null ? `${f.path} (${f.passing} tests passing)` : f.path))
      // When a solo lane ran a file is its own word, so its banner says only what was measured.
      const how = record.solo === true ? 'no measured run of any of them failed' : 'each passed before any implementation existed'
      banners.push(
        `${ALREADY_PASS} ${at}: ${listOf(named, cap)} — ${how}: a guard test is expected to, any other may prove ` +
          `nothing; the run goes on`
      )
    }
    const unshown = [
      ...files
        .filter(f => f.outcome === 'unproven' || f.outcome === 'couldNotRun' || f.outcome === 'notShown')
        .map(f => `${f.path} (${oneLine(f.cause) || f.outcome})`),
      ...asArray(record.leftOut)
        .filter(isObject)
        .map(l => `${l.path} (${oneLine(l.cause) || 'left out'})`)
    ]
    if (unshown.length) {
      banners.push(`${NOT_SHOWN} ${at}: ${listOf(unshown, cap)} — not counted as red, and the run goes on`)
    }
    return banners
  } catch (err) {
    // No banner is what an all-red proof prints, so a result that could not be read out says so.
    return [
      `${NOT_SHOWN} ${at}: the proof's result could not be read out (${reasonOf(err)}) — not counted as red, ` +
        `and the run goes on`
    ]
  }
}

// --- the event ------------------------------------------------------------------

/**
 * The fields of the `red-proof` trajectory event (design §8): counts, paths and
 * outcomes, and how many files were not run by cause. No name, no transcript.
 */
export function redProofEvent(record) {
  const source = isObject(record) ? record : {}
  const files = asArray(source.files).filter(isObject)
  const leftOut = asArray(source.leftOut).filter(isObject)
  const kind = name => leftOut.filter(l => l.kind === name).length
  return {
    wave: Number.isInteger(source.wave) ? source.wave : null,
    counts: Object.fromEntries(OUTCOMES.map(o => [o, files.filter(f => f.outcome === o).length])),
    leftOut: { bound: kind('bound'), outsideCwd: kind('outsideCwd'), notInTree: kind('notInTree') },
    files: files.slice(0, LIMITS.maxRedProofFiles).map(f => ({ path: String(f.path), outcome: String(f.outcome) })),
    skipped: isText(source.skipped) ? oneLine(source.skipped) : null
  }
}

// --- the final compare ----------------------------------------------------------

/** The red names the proof recorded, and whether the list is whole. */
function provenNames(proof) {
  if (isObject(proof.failing) && Array.isArray(proof.failing.names)) {
    return { names: proof.failing.names.filter(isText), complete: proof.failing.complete !== false }
  }
  const red = asArray(proof.files).filter(f => isObject(f) && f.outcome === 'red')
  return {
    names: [...new Set(red.flatMap(f => asArray(f.names).filter(isText)))],
    complete: red.every(f => f.complete !== false)
  }
}

const unitRan = unit => isObject(unit) && unit.ran !== false && typeof unit.status === 'string'

/** Every task a run's state plans, and those of its failing-test section. */
export function plannedTasks(state) {
  const all = asArray(isObject(state) ? state.waves : null).filter(isObject)
    .flatMap(w => asArray(w.batches).flat(2)).filter(isObject)
  return { all, leading: Number.isInteger(state?.redWave) ? all.filter(t => t.group === state.redWave) : [] }
}

/** Why a test-first run holds no proof of its own: the first cause that applies (D28). */
function noProofCause(state) {
  if (state.mode === 'solo') {
    const { all, leading } = plannedTasks(state)
    if (all.length && !leading.length) return 'a solo run whose failing-test section was completed in an earlier run'
    return 'a solo plan runs the whole change as one lane, and no run of a test file was measured in it'
  }
  const list = asArray(state.waves).filter(isObject)
  if (list.length > 0 && list[list.length - 1].red === true) {
    return 'the failing-test wave is the last wave of the plan, so no wave followed it to prove before'
  }
  if (list.some(w => w.red === true)) {
    return (
      'the failing-test wave was recorded by an older CLI that had no proof, as with a run in flight ' +
      'across an upgrade'
    )
  }
  return 'a reused plan whose failing-test wave completed in an earlier run'
}

/**
 * Compare the recorded proof with the final check (design §6). Returns banners
 * only and writes nothing; none halts and none changes the verdict.
 *
 * @param {string} root
 * @param {object} state  the run state
 * @param {object|null} unit  the final check's unit judgement, or null when none ran
 * @param {{exists?: (path: string) => boolean, applyOnly?: boolean}} [options]
 * @returns {string[]}
 */
export function proofCompareBanners(root, state, unit, options) {
  // Set once a proof is in hand: only such a run has a compare to lose.
  let at = null
  try {
    if (!isObject(state)) return []
    const opts = isObject(options) ? options : {}
    const present =
      typeof opts.exists === 'function' ? opts.exists : p => existsSync(join(typeof root === 'string' ? root : '', p))
    const proof = state.redProof
    if (!isObject(proof)) {
      if (!Number.isInteger(state.redWave)) return []
      return [
        `${SKIPPED} the leading failing tests were not proven red before the implementation: ${noProofCause(state)}`
      ]
    }
    at = placeOf(proof)
    // A proof stored as skipped said so when it was planned or judged, and is not said again.
    if (!Array.isArray(proof.files) || isText(proof.skipped)) return []

    const banners = []
    const red = proof.files.filter(f => isObject(f) && f.outcome === 'red' && typeof f.path === 'string')
    const gone = red.filter(f => !present(f.path)).map(f => f.path)
    if (gone.length) {
      banners.push(
        `${REMOVED} ${at}: ${listOf(gone, LIMITS.maxRedProofFiles)} — read red by the proof and no longer in the ` +
          `tree; a test removed from a file that still exists is not seen`
      )
    }
    const proven = provenNames(proof)
    if (proven.names.length === 0) return banners

    if (!unitRan(unit)) {
      const why = opts.applyOnly === true
        ? 'the run is --apply-only, so no final check ran'
        : 'the final check was skipped or its unit did not run'
      banners.push(
        `${NOT_COMPARED} ${at}: the proof read ${proven.names.length} failing name(s) and no final unit result ran to ` +
          `compare them with (${why})`
      )
      return banners
    }
    // Whole names: the halt row's cut would keep a long name from matching itself.
    const final = new Set(failingNamesOf(unit, { whole: true }).map(normalizeFailureSignature))
    const still = proven.names.filter(n => final.has(normalizeFailureSignature(n)))
    if (still.length) {
      const cap = LIMITS.haltFailingTests
      const rest = still.length - cap
      banners.push(
        `${STILL_FAILING} ${at}: ${still.slice(0, cap).join('; ')}${rest > 0 ? `; and ${rest} more` : ''} — failing ` +
          `when the proof ran, and still failing in the final unit result` +
          (proven.complete ? '' : ' (the proof kept only part of its names, so the compare covered only the names kept)')
      )
    }
    return banners
  } catch (err) {
    if (at === null) return []
    return [`${NOT_COMPARED} ${at}: the recorded proof could not be compared with the final check (${reasonOf(err)})`]
  }
}

// --- the step -------------------------------------------------------------------

/**
 * The proof step for the failing-test wave the state stands at: plan it, write the
 * plan, and spawn one verify agent that runs each file. A proof that cannot be
 * planned spawns nothing, carries `RED PROOF SKIPPED`, and still names its
 * continuation, so the judge records the skip and advances.
 *
 * @param {object} h  the object `lib/run.mjs` hands over (module header)
 * @param {object} ctx  `{ root, deps }`
 * @param {object} manifest
 * @param {object} [carried]  the wave-state fields the step carries through
 */
export function redProofStep(h, ctx, manifest, carried = {}) {
  const { root } = ctx
  const state = h.readState(root)
  const proof = isObject(state) && isObject(state.redProof) ? state.redProof : {}
  const wave = Number.isInteger(proof.wave) ? proof.wave : Number.isInteger(carried.wave) ? carried.wave : null
  const plan = planRedProof(asArray(proof.observed), {
    profile: h.readProfile(root, manifest),
    plannedAt: new Date().toISOString(),
    exists: path => existsSync(join(root, path)),
    gitText: ctx.deps && ctx.deps.gitText,
    root,
    wave
  })
  h.writeWork(root, RED_PROOF_PLAN_FILE, plan)
  // A line left by an earlier proof or check is not this one's: cleared where the
  // files are named, and the plan's stamp keeps an older one out if the clear fails.
  clearMeasured(join(root, plan.recordPath))
  clearMeasured(join(root, h.VERIFY_TIMINGS_PATH))

  const fields = { ...carried, wave, context: CONTEXT, then: { argv: ['run', 'judge', '--context', CONTEXT] } }
  if (plan.skipped || plan.commands.length === 0) {
    const banners = redProofBanners({ wave, skipped: plan.skipped || 'no test file could be run' })
    manifest.banners.push(...banners)
    return h.makeStep({
      action: 'red-proof',
      ...fields,
      skipped: true,
      banners: [...asArray(carried.banners), ...banners],
      spawns: []
    })
  }

  const label = `red-proof-${manifest.steps}`
  const step = h.makeStep({
    action: 'red-proof',
    ...fields,
    skipped: false,
    spawns: [
      h.spawn(root, {
        label,
        title: `red proof of wave ${wave}: ${plan.commands.length} file(s)`,
        kind: 'verify',
        model: VERIFY_MODEL,
        effort: EFFORT.verify,
        schema: RED_PROOF_RESULT_SCHEMA,
        prompt: assembleRedProofPrompt({
          change: manifest.change,
          wave,
          index: ++manifest.stageIndex,
          cwd: plan.cwd,
          recordPath: join(root, plan.recordPath),
          commands: plan.commands
        })
      })
    ]
  })
  // The `fix-tests` window opens as the run's own guarded steps open it: a test
  // file changed by any means while the proof ran is named when `run judge` closes it.
  const gate = openGuarded(ctx, manifest, 'fix-tests', `red proof of wave ${wave}`)
  manifest.banners.push(...gate)
  if (gate.length) step.banners = [...asArray(step.banners), ...gate]
  return step
}

// --- the judge ------------------------------------------------------------------

function readPlan(root, h) {
  try {
    return JSON.parse(readFileSync(join(root, h.WORK_DIR, RED_PROOF_PLAN_FILE), 'utf8'))
  } catch {
    return null
  }
}

/**
 * Judge the proof, record it, and advance to the wave after it (design §4, D32).
 * Never halts for what the files read: only an append the trajectory owes, or a
 * state that is not at the proof, stops the run.
 *
 * @param {object} h  the object `lib/run.mjs` hands over (module header)
 * @param {object} ctx
 * @param {object} manifest
 * @param {{state: object|null, banners?: string[], results?: object[]}} given
 *   the run state read for this judgement, the banners built so far (they are put
 *   on the manifest here), and the agents' results
 */
export function redProofJudge(h, ctx, manifest, given = {}) {
  const { root } = ctx
  const { state, results } = given
  const banners = [...asArray(given.banners)]
  const finish = step => h.finishStep(ctx, manifest, step)
  const stop = step => {
    manifest.banners.push(...banners)
    return finish(step)
  }
  const phase = isObject(state) && isObject(state.cursor) ? state.cursor.phase : null
  if (phase !== CONTEXT) {
    return stop(
      h.haltStep(
        isObject(state)
          ? 'a red proof was judged when the run is not waiting on one — it was already recorded, or the sequence was broken'
          : 'the run state could not be read',
        { banners }
      )
    )
  }

  const stored = isObject(state.redProof) ? state.redProof : {}
  const read = readPlan(root, h)
  const planFile = posix(join(h.WORK_DIR, RED_PROOF_PLAN_FILE))
  const plan = isObject(read)
    ? read
    : {
        commands: [],
        leftOut: [],
        skipped: `the proof plan (${planFile}) could not be read when the proof was judged`,
        wave: stored.wave ?? null
      }
  const flat = asArray(results).flatMap(entry => (isObject(entry) ? reportedFiles(entry) : []))
  const record = judgeRedProof(
    plan,
    isText(plan.skipped) ? { lines: [], reason: null } : readMeasured(join(root, plan.recordPath || RED_PROOF_RECORD_PATH)),
    flat
  )
  if (!Number.isInteger(record.wave)) record.wave = Number.isInteger(stored.wave) ? stored.wave : null

  let after
  try {
    after = waves.recordRedProof(state, record)
  } catch (err) {
    return stop(h.haltStep(`the red proof could not be recorded: ${reasonOf(err)}`, { banners }))
  }
  h.writeState(root, after)

  const home = h.stateHomeOf(ctx, manifest)
  if (manifest.runId) {
    const append = (ctx.deps && ctx.deps.appendRunLogEvent) || appendRunLogEvent
    const written = append(home, {
      runId: manifest.runId,
      change: manifest.change,
      type: 'red-proof',
      ...redProofEvent(record)
    })
    if (!written || written.written === false) {
      ctx.warn('the red-proof event was not recorded')
      return stop(h.trajectoryHaltStep('red-proof', (written && written.reason) || 'the event did not land', { banners }))
    }
  }
  // The proof's own wave-action, from the state the proof stood at: it names the
  // `red-proof` action, and the paired `cli-exit` reads `wave-state record-red-proof`.
  const logged = ctx.deps.logWaveMutation(home, { source: 'record-red-proof', change: manifest.change, state })
  if (!logged.ok) {
    ctx.warn('the wave-state trajectory append failed on record-red-proof')
    return stop(
      h.trajectoryHaltStep(
        'wave-state record-red-proof',
        (logged.reason && String(logged.reason).trim()) || 'the wave-action or its paired cli-exit did not land',
        { banners }
      )
    )
  }
  const next = waves.nextStep(after)
  // The wave after the proof starts here, so its lanes are logged here.
  if (!h.logLaneSpawns(ctx, manifest, after, next, 'record-red-proof')) {
    ctx.warn('an implementer agent-spawn was not recorded on record-red-proof')
    return stop(h.trajectoryHaltStep('agent-spawn', h.LANE_SPAWN_APPEND_FAILED, { banners }))
  }

  // The next check's measured lines and elapsed time hold nothing from the proof (D24).
  clearMeasured(join(root, plan.recordPath || RED_PROOF_RECORD_PATH))
  clearMeasured(join(root, h.VERIFY_TIMINGS_PATH))

  // A skip the step planned was said on that step, and is not said twice. A skip
  // found here (the plan file gone or unreadable, a judgement that threw) is said
  // here: an all-red proof prints nothing, so a silent one would read as all red.
  const saidAtStep = isObject(read) && isText(read.skipped)
  if (!saidAtStep) banners.push(...redProofBanners(record))
  manifest.banners.push(...banners)
  return finish(h.decorate(ctx, next, manifest, { banners }))
}
