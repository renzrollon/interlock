// One bounded second look at a final unit run that went red on timeouts alone.
//
// A suite can be correct and still not fit the machine at the runner's default
// parallelism: hooks and tests run out of time while every assertion holds. The
// final gate then threw away finished work for a fact about the machine. This
// module gives such a run one more observation before it halts: each file that
// timed out is run whole, on its own, one time, by one agent, through
// `interlock verify exec`, and the exit codes the CLI measured decide.
//
// What keeps that honest:
//   - it is taken only when EVERY failure reads as the runner's own timeout and
//     names a test file; one assertion, or one failure nobody can place, halts
//     as before;
//   - nothing shrinks. The first run executed the whole suite and everything it
//     did not name passed; the second look runs the named files whole. Together
//     they cover the suite, and neither leaves a test out;
//   - both runs are of one tree. A file changed or removed while the look ran
//     fails it, because the first run then says nothing about the code at hand;
//   - a file decides by its FIRST measured line, so running it again until it
//     passes changes nothing, and one that ran no test has not passed;
//   - it is taken once per run, and a pass is spoken: the verdict's unit status
//     is `timed-out-alone-green`, never `green`, and merge confidence reads it
//     as evidence a person still has to weigh.
//
// Pure pieces (`planSecondLook`, `judgeSecondLook`) beside the two entry points
// `lib/run.mjs` wires (`secondLookStep`, `secondLookJudge`). As
// `lib/run-red-proof.mjs` does, it takes the run's private helpers as one
// object, `h`, and never imports `lib/run.mjs`.

import { existsSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { EFFORT, LIMITS, VERIFY_MODEL } from './limits.mjs'
import { RED_PROOF_RESULT_SCHEMA } from './prompts/red-proof.mjs'
import { assembleSecondLookPrompt } from './prompts/second-look.mjs'
import { clearMeasured, readMeasured } from './run-judge.mjs'
import { isProofFile, judgeRedProof, outcomeOf, planRedProof } from './run-red-proof.mjs'
import { failingNamesOf } from './verify.mjs'

/** The banners this module raises, each a `### ` heading in docs/04. */
export const SECOND_LOOK_BANNER_PREFIXES = Object.freeze([
  'SECOND LOOK PASSED:',
  'SECOND LOOK FAILED:',
  'SECOND LOOK NOT TAKEN:'
])
const [PASSED, FAILED, NOT_TAKEN] = SECOND_LOOK_BANNER_PREFIXES

export const SECOND_LOOK_CONTEXT = 'second-look'
/** The unit status of a verdict whose timeouts passed alone. Not `green`: no single run of the suite was. */
export const SECOND_LOOK_STATUS = 'timed-out-alone-green'
const PLAN_FILE = `vplan-${SECOND_LOOK_CONTEXT}.json`
const RECORD_PATH = '.claude/ship/second-look-exec.jsonl'

const REMEDY =
  "this machine does not hold the suite at the runner's default parallelism; cap the runner's workers in " +
  "the test profile (unit.env, or unit.command) so that the next run's gate does not depend on this"

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const asArray = v => (Array.isArray(v) ? v : [])
const isText = v => typeof v === 'string' && v.trim() !== ''
const posix = p => String(p).replace(/\\/g, '/')
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`

// --- what a timeout is ----------------------------------------------------------

// The runners' own words for a test or a hook that ran out of its time, each with
// the duration beside it: vitest and node:test, jest, mocha and Playwright, JUnit,
// pytest-timeout. An application's own timeout (`ETIMEDOUT`, `Request timed out`,
// axios's lower-case `timeout of 5000ms exceeded`) is behaviour, and matches none.
const RUNNER_TIMEOUT = [
  /\b(?:test|hook)s? timed out (?:in|after) \d/i,
  /\bExceeded timeout of \d+ ?ms for a (?:test|hook)\b/i,
  /\b(?:Timeout|[Tt]est timeout|hook timeout) of \d+ ?ms exceeded\b/,
  /\bexecution timed out after \d+/i,
  /\bTimeout \(?>\s?\d+(?:\.\d+)?s\)?/
]
// Go's `panic: test timed out` ends the whole package, so the tests after it never ran.
const ASSERTION =
  /AssertionError|\bpanic: |\bexpect\(|\b(?:expected|received|actual)\s*:|\bexpected\b.{0,200}\b(?:to (?:be|equal|have|match|contain|include|throw|deeply|strictly)|but (?:got|was|received))\b/i

/** Is this failure the runner's own timeout of one test or hook, and nothing else? */
export function isRunnerTimeout(text) {
  return typeof text === 'string' && RUNNER_TIMEOUT.some(re => re.test(text)) && !ASSERTION.test(text)
}

/** The test files a failure's text names that are in the tree, as repository paths. */
function filesNamed(text, { root, cwd, exists }) {
  const found = new Set()
  const inTree = bare => {
    if (!bare || !isProofFile(bare)) return null
    const path = posix(isAbsolute(bare) ? relative(root, bare) : bare).replace(/^(?:\.\/)+/, '')
    if (path.startsWith('../')) return null
    return (cwd && !isAbsolute(bare) ? [`${cwd}/${path}`, path] : [path]).find(exists) ?? null
  }
  for (const raw of String(text).split(/[\s"'`|,;]+/)) {
    // A location (`a.test.ts:12:4`) comes off, and the brackets a runner wraps a path in;
    // the path is tried with its own first bracket too, for `[id].test.tsx`.
    const bare = raw.replace(/(?::\d+){1,2}[)\]]?$/, '').replace(/[)>\]}:.]+$/, '')
    const path = inTree(bare) ?? inTree(bare.replace(/^[(<[{]+/, ''))
    if (path) found.add(path)
  }
  return [...found]
}

// --- planning -------------------------------------------------------------------

/**
 * Whether this red verdict earns a second look, and the commands of one.
 *
 * `null` when it does not and there is nothing to say: the run is not red, or a
 * failure is not a timeout, so the halt is the ordinary one. A `refused` reason
 * when every failure IS a timeout and the look still cannot be made: that run
 * halts too, and says so, because its reader is looking at a slow machine and
 * not at a bug.
 *
 * @param {object} input
 * @param {object} input.verdict    `judgeVerification`'s answer
 * @param {object} input.result     the unit result as the judge read it (measured exit code)
 * @param {object|null} input.profile
 * @param {string} input.root
 * @param {boolean} [input.measured]  did `verify exec` measure the unit command to its end
 * @param {string} [input.plannedAt]
 * @param {(path: string) => boolean} [input.exists]
 * @returns {{commands: Array<{path: string, command: string}>, cwd: string, recordPath: string,
 *   plannedAt: string|null, timedOut: number}|{refused: string}|null}
 */
export function planSecondLook({ verdict, result, profile, root = '', measured = true, plannedAt = null, exists } = {}) {
  const unit = isObject(verdict) && isObject(verdict.unit) ? verdict.unit : null
  if (!unit || verdict.halt !== true || unit.status !== 'red' || !isObject(result)) return null
  // Another halting kind (the build) stands whatever the unit files do alone.
  if (asArray(verdict.signals).some(s => isObject(s) && s.level === 'halt' && s.kind !== 'unit')) return null

  const timeouts = asArray(result.timedOut).filter(isText)
  const failures = asArray(result.failures)
  if (!timeouts.length || !timeouts.every(isRunnerTimeout)) return null
  if (failures.some(f => ASSERTION.test(typeof f === 'string' ? f : JSON.stringify(f)))) return null

  const refuse = refused => ({ refused })
  // Every failure has to be accounted for as a timeout: by the runner's count and by the list.
  const failed = unit.counts && Number.isInteger(unit.counts.failed) ? unit.counts.failed : null
  if (failed === null) return refuse('the unit result carried no count of failed tests, so other failures cannot be ruled out')
  if (timeouts.length < Math.max(failed, failures.length)) return null
  // The files that were not named count as passed, so the first run has to have been a whole one: ended
  // by itself (126 and up is a command that could not run or was killed), and no smaller than before.
  if (!measured) return refuse('no `interlock verify exec` line measured the unit command to its end, so the suite may not have finished')
  if (outcomeOf(Number(result.exitCode)) !== 'red') return refuse(`the unit command ended with exit ${result.exitCode}, so the suite did not finish`)
  if (isObject(unit.weakened) && unit.weakened.signal === 'total-decreased') return refuse(`the suite did not run whole (${unit.weakened.detail})`)

  const present = typeof exists === 'function' ? exists : p => existsSync(join(root, p))
  const cwd = isObject(profile) && isObject(profile.unit) && isText(profile.unit.cwd) ? posix(profile.unit.cwd.trim()).replace(/^\.\/?/, '').replace(/\/+$/, '') : ''
  const files = new Set()
  for (const text of timeouts) {
    const named = filesNamed(text, { root, cwd, exists: present })
    if (!named.length) return refuse('a timeout named no test file of this tree, so its file cannot be run on its own')
    for (const path of named) files.add(path)
  }
  const bound = LIMITS.maxSecondLookFiles
  if (files.size > bound) return refuse(`${files.size} files timed out, past LIMITS.maxSecondLookFiles (${bound})`)

  const plan = planRedProof([...files], { profile, plannedAt, exists: present, root, limits: { maxRedProofFiles: bound } })
  if (plan.skipped) return refuse(plan.skipped)
  if (plan.leftOut.length) return refuse(`${plan.leftOut[0].path} cannot be run on its own: ${plan.leftOut[0].cause}`)
  return { commands: plan.commands, cwd: plan.cwd, recordPath: RECORD_PATH, plannedAt: plan.plannedAt, timedOut: timeouts.length }
}

// --- judging --------------------------------------------------------------------

/**
 * Judge the second look from the exit codes `verify exec` measured. The agent's own
 * code is never read; its count of passing tests is, one way only: a file it
 * reports as having run no test has not passed.
 *
 * @returns {{passed: boolean, files: string[], failed: string[]}}
 */
export function judgeSecondLook(plan, measured, reported) {
  const commands = isObject(plan) ? asArray(plan.commands) : []
  const record = judgeRedProof({ ...(isObject(plan) ? plan : {}), knownFlaky: [], skipped: null }, measured, reported)
  const failed = record.files
    .filter(f => f.outcome !== 'passes' || f.passing === 0)
    .map(f => `${f.path} (${f.outcome === 'passes' ? 'it ran no test' : f.cause || `exit ${f.exitCode}`})`)
  return {
    passed: commands.length > 0 && record.files.length === commands.length && failed.length === 0,
    files: record.files.map(f => f.path),
    failed: record.files.length === commands.length ? failed : [...failed, 'the plan of the second look could not be read back']
  }
}

/** A snapshot of the shared tree (run state left out), or null when git could not take one. */
function snapshotOf(ctx, manifest) {
  const take = ctx.deps && ctx.deps.snapshotTree
  return typeof take === 'function' ? take(ctx.root, manifest.change) || null : null
}

/**
 * The files changed or removed since `before`, or null when that cannot be told.
 * A file that is new is not counted: running a suite writes reports and caches.
 */
function changedSince(ctx, manifest, before) {
  const now = snapshotOf(ctx, manifest)
  if (!isText(before) || !now) return null
  try {
    const listed = ctx.deps.gitText(ctx.root, ['diff', '--name-only', '--no-renames', '--diff-filter=MDT', '-z', before, now])
    return String(listed).split('\0').filter(Boolean)
  } catch {
    return null
  }
}

/** The halted verdict with its unit judged on the second look. The first run's counts and exit code stay as they were. */
export function verdictAfterSecondLook(verdict, { files, timedOut }) {
  const reason = `the full run timed out in ${count(files.length, 'file')}, and each passed whole on its own`
  return {
    ...verdict,
    halt: false,
    reason: null,
    unit: {
      ...verdict.unit,
      halt: false,
      status: SECOND_LOOK_STATUS,
      reason,
      clusters: [],
      failing: [],
      secondLook: { files, timedOut: failingNamesOf(verdict.unit).slice(0, LIMITS.carriedFailingNames), count: timedOut }
    }
  }
}

// --- the two entry points -------------------------------------------------------

/**
 * The step of a second look, or `null` when the run halts now. The banner a refusal
 * owes is returned beside it, for the halt to carry.
 *
 * @param {object} h  the helpers `lib/run.mjs` hands over
 * @param {object} given  the verdict, the judged steps and the measured lines of the final check
 * @returns {{step: object|null, banners: string[]}}
 */
export function secondLookStep(h, ctx, manifest, { verdict, steps, lines, banners = [] }) {
  const { root } = ctx
  if (manifest.secondLook) return { step: null, banners: [] }
  const profile = h.readProfile(root, manifest)
  const plan = planSecondLook({
    verdict,
    result: asArray(steps).filter(s => isObject(s) && s.kind === 'unit').pop(),
    profile,
    root,
    measured: asArray(lines).some(l => isObject(l) && l.kind === 'unit' && Number.isInteger(l.exitCode)),
    plannedAt: new Date().toISOString()
  })
  if (!plan) return { step: null, banners: [] }
  if (plan.refused) return { step: null, banners: [`${NOT_TAKEN} every failure of the final unit run is a timeout, and ${plan.refused} — ${REMEDY}`] }

  const snapshot = snapshotOf(ctx, manifest)
  if (!snapshot) {
    return { step: null, banners: [`${NOT_TAKEN} every failure of the final unit run is a timeout, and git could not record the tree to hold the look to — ${REMEDY}`] }
  }

  manifest.secondLook = { files: plan.commands.map(c => c.path), snapshot }
  h.writeWork(root, PLAN_FILE, plan)
  clearMeasured(join(root, plan.recordPath))
  clearMeasured(join(root, h.VERIFY_TIMINGS_PATH))
  const step = h.makeStep({
    action: 'verify-final',
    context: SECOND_LOOK_CONTEXT,
    skipped: false,
    banners,
    then: { argv: ['run', 'judge', '--context', SECOND_LOOK_CONTEXT] },
    spawns: [
      h.spawn(root, {
        label: SECOND_LOOK_CONTEXT,
        title: `second look: ${count(plan.commands.length, 'timed-out file')}, one at a time`,
        kind: 'verify',
        // It runs files and reports; nothing is repaired and nothing is weighed.
        model: VERIFY_MODEL,
        effort: EFFORT.verify,
        schema: RED_PROOF_RESULT_SCHEMA,
        prompt: assembleSecondLookPrompt({
          change: manifest.change,
          index: ++manifest.stageIndex,
          cwd: plan.cwd,
          recordPath: join(root, plan.recordPath),
          commands: plan.commands,
          timeoutMs: isObject(profile) && isObject(profile.unit) ? profile.unit.timeout_ms : null
        })
      })
    ]
  })
  return { step: h.guarded(ctx, manifest, step, 'fix-tests', 'second look'), banners: [] }
}

/**
 * Judge the second look and end the final verification: on to the handoff or the
 * commit when every file passed, the halt the first run earned when one did not.
 */
export function secondLookJudge(h, ctx, manifest, { state, banners = [], results }) {
  const { root } = ctx
  const plan = h.readJson(join(root, h.WORK_DIR, PLAN_FILE))
  const recorded = h.readJson(join(root, h.WORK_DIR, h.VERIFY_FINAL_FILE))
  // The verdict this look answers. One that is not this run's own halt leaves nothing to clear.
  if (!isObject(recorded) || recorded.runId !== manifest.runId || recorded.halt !== true || !isObject(recorded.unit)) {
    manifest.banners.push(...banners)
    return h.finishStep(ctx, manifest, h.haltStep('the final verdict the second look answers could not be read back', { banners }))
  }
  const { runId: _own, ...verdict } = recorded
  const reported = asArray(results).flatMap(r => (isObject(r) ? asArray(r.files) : []))
  const measured = readMeasured(join(root, isObject(plan) && isText(plan.recordPath) ? plan.recordPath : RECORD_PATH))
  const look = judgeSecondLook(plan, measured, reported)
  const changed = changedSince(ctx, manifest, manifest.secondLook && manifest.secondLook.snapshot)
  if (changed === null) look.failed.push('git could not say whether the tree changed while it ran')
  else if (changed.length) look.failed.push(`the tree changed while it ran: ${changed.slice(0, LIMITS.haltFailingTests).join(', ')}`)
  if (look.failed.length) look.passed = false
  clearMeasured(join(root, h.VERIFY_TIMINGS_PATH))

  const timedOut = isObject(plan) && Number.isInteger(plan.timedOut) ? plan.timedOut : null
  let after = verdict
  if (look.passed) {
    after = verdictAfterSecondLook(verdict, { files: look.files, timedOut })
    banners.push(
      `${PASSED} every failure of the final unit run was a timeout (${timedOut ?? '?'} in ${count(look.files.length, 'file')}: ` +
        `${look.files.slice(0, LIMITS.haltFailingTests).join(', ')}${look.files.length > LIMITS.haltFailingTests ? `, and ${look.files.length - LIMITS.haltFailingTests} more` : ''}), ` +
        `and each file then passed whole on its own — the gate saw no full green run: ${REMEDY}`
    )
    h.recordFinalVerdict(root, manifest, after, banners)
  } else {
    banners.push(`${FAILED} ${look.failed.slice(0, LIMITS.haltFailingTests).join('; ')} — the halt stands`)
  }
  const lost = h.logCliExit(ctx, manifest, 'verify judge', after.halt ? 1 : 0)
  if (lost && !after.halt) {
    manifest.banners.push(...banners)
    return h.finishStep(ctx, manifest, h.trajectoryHaltStep('cli-exit', lost.replace(/^cli-exit /, ''), { banners }))
  }
  if (lost) banners.push(`TRAJECTORY APPEND FAILED: ${lost}`)
  return h.afterFinal(ctx, manifest, { state, verdict: after, banners })
}
