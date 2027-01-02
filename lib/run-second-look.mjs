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
//   - it is taken only when EVERY failure is the runner's own timeout and names a
//     test file. A failure is accounted for by which test it is, never by how many
//     there are: one timeout can print as two entries (vitest: a body and its
//     hook) or as no failed test at all (node:test counts it as cancelled), so a
//     count alone lets a real failure stand behind it. The counts are held to it
//     as well, for the failure a report left out, and first the one that is exact:
//     every file the runner counts as failed has to be one the look runs again;
//   - nothing shrinks. What the first run did not name counts as passed, so that
//     run has to have been a whole one: it is held to the last green check of the
//     same run (`noteGreenUnit`), and one that counted fewer tests, skipped more,
//     or has no green check behind it gets no look. A command that stops at its
//     first failure gets none either. What this cannot see is such a setting behind the
//     command (a package script, the runner's own config file) on a run whose suite
//     grew by more tests than it left unrun;
//   - the tree is held still while the look runs. A file changed or removed
//     meanwhile fails it, because the first run then says nothing about the code at
//     hand. An edit the verify agent made between its last full run and this step is
//     not seen, as it is not after a green run;
//   - a file decides by its FIRST measured line, so running it again until it
//     passes changes nothing, and one with no count of passing tests has not passed;
//   - a check that follows a repair round (`lib/run-test-repair.mjs`) gets none;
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
import { clearMeasured, measuredLine, readMeasured } from './run-judge.mjs'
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
const isCount = v => Number.isInteger(v) && v >= 0
const posix = p => String(p).replace(/\\/g, '/')
/** What a banner lists: the first few, with the cut marked. */
const firstOf = (items, by = ', ') => {
  const rest = items.length - LIMITS.haltFailingTests
  return `${items.slice(0, LIMITS.haltFailingTests).join(by)}${rest > 0 ? `${by}and ${rest} more` : ''}`
}
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`

// --- what a timeout is ----------------------------------------------------------

// The runners' own words for a test or a hook that ran out of its time, each with
// the duration beside it: vitest and node:test, jest, mocha and Playwright,
// JUnit 4, pytest-timeout. An application's own timeout (`ETIMEDOUT`, `Request timed out`,
// axios's lower-case `timeout of 5000ms exceeded`) is behaviour, and matches none.
// Mocha's first sentence is superagent's whole message, so its second is asked for.
const RUNNER_TIMEOUT = [
  /\b(?:test|hook)s? timed out (?:in|after) \d/i,
  /\bExceeded timeout of \d+ ?ms for a (?:test|hook)\b/i,
  /\b(?:[Tt]est|hook) timeout of \d+ ?ms exceeded\b/,
  /\bTimeout of \d+ ?ms exceeded\. For async tests and hooks\b/,
  /\bTimeout \(?>\s?\d+(?:\.\d+)?s\)?/
]
// node:test's word for each test under a hook or a parent that ran out of time. It says
// nothing about why the parent ended, so it stands only beside a timeout.
const CANCELLED_WITH_PARENT = /\btest did not finish before its parent and was cancelled\b/
const NODE_TIMEOUT = /\btest timed out after \d+(?:\.\d+)?ms\b/
// vitest's and jest's words for a hook. The hook may be a suite's, and then no failed test counts it.
const HOOK_TIMEOUT = /\bHook timed out in \d|\bExceeded timeout of \d+ ?ms for a hook\b/
// Go's `panic: test timed out` ends the whole package, so the tests after it never ran.
const ASSERTION =
  /AssertionError|\bpanic: |\bexpect\(|\bexpected\b.{0,200}\b(?:to (?:be|equal|have|match|contain|include|throw|deeply|strictly)|but (?:got|was|received))\b/i
// A comparison's labels. Behind the runner's words any one counts; before them a label that
// follows a word is a title's (`webhook received: stores the order`), and no comparison.
const LABEL = /\b(?:expected|received|actual)\s*:/i
const LABEL_AT_START = /(?:^|[^\w\s)\]]\s*|\n\s*)(?:expected|received|actual)\s*:/i

/** Where the runner's words for a timeout begin, or -1. */
function timeoutAt(text) {
  const at = [...RUNNER_TIMEOUT, CANCELLED_WITH_PARENT].map(re => text.search(re)).filter(i => i >= 0)
  return at.length ? Math.min(...at) : -1
}

/** Is this failure the runner's own timeout of one test or hook, and nothing else? */
export function isRunnerTimeout(text) {
  if (typeof text !== 'string' || ASSERTION.test(text)) return false
  const at = timeoutAt(text)
  return at >= 0 && !LABEL_AT_START.test(text.slice(0, at)) && !LABEL.test(text.slice(at))
}

// A command that ends at a failure leaves the rest of the suite unrun, whatever it counts. A flag may
// say so (pytest's `-x` and mocha's `-b` among other letters too), or be how a tool works that runs
// several suites, unless it is told to go on.
const STOPS_AT_FAILURE =
  /(?:^|[\s"'=(])(?:--bail(?![\w-])(?!(?:=|\s+)(?:0|false)\b)|--exitfirst\b|--maxfail\b|--max-failures\b|--?fail-?fast\b(?!=false)|--stop-on-\w+|-[vqsl]*x(?!dist)[a-z]*\d*(?![\w-])|-b[A-Z]?(?![\w-]))/
const STOPS_BY_DEFAULT =
  /(?:^|[\s"'/(])(?:run-s|npm-run-all|turbo|lerna|make|mvnw?|gradlew?|cargo|pnpm\s(?:.*\s)?(?:-r|--recursive|recursive)|yarn\s+workspaces)(?=\s|$)/
const TOLD_TO_GO_ON = /\s(?:--no-bail|--continue(?:-on-error)?|--no-fail-fast|--fail-at-end|-fae|--keep-going)(?=[\s"']|$)/
// Steps that run no test, so a timeout is never theirs and `&&` behind one loses nothing. A script
// is known by its whole name: `ci` and `build:test` may run anything.
const SETUP_STEP =
  /^(?:(?:cd|export|set|source|\.|mkdir|rm|cp|echo|nvm (?:use|install)|corepack (?:enable|prepare|install)|(?:npx |pnpm exec )?tsc|npm (?:ci|install|i)|(?:pnpm|yarn|bun) install)(?:\s|$)|(?:npm run|(?:pnpm|yarn|bun)(?: run)?) (?:build|lint|typecheck|type-check|format|generate)$|[A-Za-z_]\w*=\S*$)/
const SHELL = /(^|[\s(])(?:\S*\/)?(?:ba|z|da|k)?sh\s+(?:-\w+\s+)*/g

/**
 * How a unit command can end before its suite does, or null. Which way of joining commands
 * stops at a failure is a list without an end, so what passes is the one shape that cannot:
 * known setup steps, then one plain command.
 */
function stopsEarly(unitProfile) {
  const command = String(unitProfile.command ?? '').trim()
  // The flags are looked for in the whole command, less a shell's own and `tsc -b`.
  const env = isObject(unitProfile.env) ? Object.values(unitProfile.env) : []
  const flagged = command.replace(SHELL, '$1').replace(/\btsc\s+(?:-b|--build)\b/g, 'tsc')
  if ([flagged, ...env].some(v => typeof v === 'string' && STOPS_AT_FAILURE.test(v)) || (STOPS_BY_DEFAULT.test(flagged) && !TOLD_TO_GO_ON.test(flagged))) {
    return 'the unit command stops at a failure, so the tests after it did not run'
  }
  const steps = command.split('&&').map(step => step.replace(SHELL, '$1').replace(/^[\s("']+|[\s)"']+$/g, ''))
  const joined = /[;|&\n`]|\$\(/.test(command.replaceAll('&&', ''))
  return joined || steps.filter(step => step && !SETUP_STEP.test(step)).length > 1
    ? 'the unit command runs more than one command, so one that fails can leave the rest unrun'
    : null
}

// --- which test, and which file ---------------------------------------------------

const LOCATION = /(?::\d+){1,2}(?=[)\]\s:,;]|$)/g
// What a runner prints beside a name and not in it: how long it took, and its place in a list. A
// time without brackets may be the name's own (`polls every 100ms`), so it comes off to compare only.
const DURATION = /\(\d+(?:\.\d+)?\s?m?s\)/g
const BARE_DURATION = /^\d+(?:\.\d+)?m?s$/
const PLACE = /^\s*\d+\)\s+|\btest at (?=\S+:\d+:\d+)/g
const NOISE = new Set(['FAIL', 'Error', 'Failed', 'thrown', '×', '✖', '✗', '●', '❯'])

/** The words a report names a test by, whatever it puts between them (` > `, `::`, `: `, quotes). */
const wordsOf = text =>
  String(text).replace(PLACE, '').replace(LOCATION, ' ').replace(DURATION, ' ')
    .split(/[\s>›»:|"'`(),;]+/).filter(w => w && !NOISE.has(w))

/** The words before the runner's own: the test of a timeout. */
function testOf(text) {
  const at = timeoutAt(text)
  return wordsOf(at < 0 ? text : text.slice(0, at))
}

const failureText = f =>
  typeof f === 'string' ? f : isObject(f) ? [f.file, f.test ?? f.name, f.message].filter(isText).join(' > ') : String(f)

/** Does one of the timeouts name this failure's test? A path both name may stand anywhere in either. */
function isNamedBy(words, timeouts) {
  const names = BARE_DURATION.test(words[words.length - 1] ?? '') ? [words, words.slice(0, -1)] : [words]
  return names.some(name => timeouts.some(t => {
    const own = name.filter(w => !(isProofFile(w) && t.includes(w)))
    return name.length > 0 && (own.length === 0 || ` ${t.join(' ')} `.includes(` ${own.join(' ')} `))
  }))
}

/** Words of one path with spaces in it that are tried before the word that ends it. */
const PATH_WORDS = 8

/**
 * The test files a failure's text names that are in the tree, as repository paths.
 * A name with a space in it is read to its longest form that exists. One whose last
 * word alone exists, behind a word that is part of a path, may be another file: none.
 * So may one that ends another file's path in `listing`, because a package's runner
 * prints its paths from the package: that one is handed to `unclear`.
 */
function filesNamed(text, { root, cwd, exists, listing, unclear }) {
  const found = new Set()
  const inTree = bare => {
    if (!bare || !isProofFile(bare)) return null
    const path = posix(isAbsolute(bare) ? relative(root, bare) : bare).replace(/^(?:\.\/)+/, '')
    if (path.startsWith('../')) return null
    if (isAbsolute(bare)) return exists(path) ? path : null
    const full = (cwd ? [`${cwd}/${path}`, path] : [path]).find(exists)
    if (!full) return null
    const under = full.slice(0, full.length - path.length)
    if (listing.some(f => f !== full && f.startsWith(under) && f.endsWith(`/${path}`))) unclear.add(path)
    return full
  }
  // A pytest id (`a.py::test_x`) and a location (`a.test.ts:12:4`) come off, and the brackets a runner
  // wraps a path in; the path is tried with its own first bracket too, for `[id].test.tsx`.
  const placed = raw => {
    const bare = raw.replace(/::.*$/, '').replace(/(?::\d+){1,2}[)\]]?$/, '').replace(/[)>\]}:.]+$/, '')
    return inTree(bare) ?? inTree(bare.replace(/^[(<[{]+/, ''))
  }
  for (const part of String(text).split(/["'`|,;\r\n\t]+/)) {
    const tokens = part.split(' ').filter(Boolean)
    for (let end = 0; end < tokens.length; end += 1) {
      let path = null
      let start = Math.max(0, end - PATH_WORDS)
      for (; start <= end && !path; start += 1) path = placed(tokens.slice(start, end + 1).join(' '))
      if (!path) continue
      const before = start - 1 > 0 ? tokens[start - 2] : ''
      if (before.includes('/') && !isProofFile(before.replace(/::.*$/, ''))) return []
      found.add(path)
    }
  }
  return [...found]
}

// --- what a whole run counted -----------------------------------------------------

/**
 * Keep on the manifest what a green check between waves counted, the latest one. The run's
 * baseline is its FIRST count and may be a red run's, which may itself have been cut short.
 */
export function noteGreenUnit(manifest, verdict) {
  const unit = isObject(verdict) && isObject(verdict.unit) ? verdict.unit : null
  if (!isObject(manifest) || !unit || unit.status !== 'green' || !isObject(unit.counts) || !isCount(unit.counts.total)) return
  manifest.greenUnit = { total: unit.counts.total, skipped: isCount(unit.counts.skipped) ? unit.counts.skipped : null }
}

/** Why the final run cannot be taken for the whole suite, or null. */
function cutShort({ unit, counts, unitProfile, earlier }) {
  const stops = stopsEarly(unitProfile)
  if (stops) return stops
  if (!isObject(earlier) || !isCount(earlier.total)) {
    return 'no earlier check of this run saw the suite green, so one that stopped early cannot be told from a whole one'
  }
  const whole = why => `the suite did not run whole (${why})`
  if (counts.total < earlier.total) return whole(`it counted ${count(counts.total, 'test')} and the last green check ${earlier.total}`)
  const skipped = counts.skipped ?? 0
  if (skipped > (earlier.skipped ?? 0)) {
    return whole(
      `it skipped ${count(skipped, 'test')} and the last green check ` +
        (earlier.skipped === null ? 'reported no skipped count' : `${earlier.skipped}; a suite hook that times out skips its tests too, and the two cannot be told apart`)
    )
  }
  return isObject(unit.weakened) ? whole(unit.weakened.detail) : null
}

// --- planning -------------------------------------------------------------------

/**
 * Whether this red verdict earns a second look, and the commands of one.
 *
 * `null` when it does not and there is nothing to say: the run is not red, or a
 * failure is not a timeout, so the halt is the ordinary one. A `refused` reason
 * when every failure it named IS a timeout and the look still cannot be made: that
 * run halts too, and says so, because its reader is looking at a slow machine and
 * not at a bug. A check after a repair round is the first such refusal: it is
 * judged on its one whole run, whatever the look could have shown.
 *
 * @param {object} input
 * @param {object} input.verdict    `judgeVerification`'s answer
 * @param {object} input.result     the unit result as the judge read it (measured exit code)
 * @param {object|null} input.profile
 * @param {string} input.root
 * @param {boolean} [input.measured]  did `verify exec` measure the planned unit command to its end
 * @param {number|null} [input.durationMs]  how long that run took
 * @param {{total: number, skipped: number|null}|null} [input.earlier]  the manifest's `greenUnit`
 * @param {string} [input.plannedAt]
 * @param {(path: string) => boolean} [input.exists]
 * @param {string[]} [input.listing]  the files of the tree
 * @param {string[]} [input.repaired]  the test files a repair round changed in this run
 * @returns {{commands: Array<{path: string, command: string}>, cwd: string, recordPath: string,
 *   plannedAt: string|null, durationMs: number|null, timedOut: number}|{refused: string}|null}
 */
export function planSecondLook({ verdict, result, profile, root = '', measured = true, durationMs = null, earlier = null, plannedAt = null, exists, listing = [], repaired = [] } = {}) {
  const unit = isObject(verdict) && isObject(verdict.unit) ? verdict.unit : null
  if (!unit || verdict.halt !== true || unit.status !== 'red' || !isObject(result)) return null
  // Another halting kind (the build) stands whatever the unit files do alone.
  if (asArray(verdict.signals).some(s => isObject(s) && s.level === 'halt' && s.kind !== 'unit')) return null

  const reported = asArray(result.timedOut).filter(isText)
  if (!reported.length || !reported.every(isRunnerTimeout)) return null
  // Each failure is one of the timeouts by name, or a timeout itself; any other is a real one.
  const named = reported.map(wordsOf)
  const others = asArray(result.failures).map(failureText).filter(f => !isNamedBy(testOf(f), named))
  if (!others.every(isRunnerTimeout)) return null
  const timeouts = [...reported, ...others]
  if (timeouts.every(t => CANCELLED_WITH_PARENT.test(t))) return null

  const refuse = refused => ({ refused })
  const present = typeof exists === 'function' ? exists : p => existsSync(join(root, p))
  const unitProfile = isObject(profile) && isObject(profile.unit) ? profile.unit : {}
  const cwd = isText(unitProfile.cwd) ? posix(unitProfile.cwd.trim()).replace(/^\.\/?/, '').replace(/\/+$/, '') : ''
  // Before every other refusal: the look ends the check itself, so it would pass by the hold a
  // repaired suite owes, and its size rule compares with a check older than the repair.
  const changed = asArray(repaired).filter(isText)
  if (changed.length) {
    const named = new Set(timeouts.flatMap(text => filesNamed(text, { root, cwd, exists: present, listing: asArray(listing), unclear: new Set() })))
    const timed = changed.filter(path => named.has(path))
    return refuse(
      `a repair changed test files in this run (${firstOf(changed)}), and a check after a repair is judged on its one whole run; ` +
        (timed.length
          ? `a timeout is in ${firstOf(timed)}, so read the TESTS REPAIRED: line of that file before the test profile`
          : 'no timeout names one of them')
    )
  }

  const files = new Set()
  const tests = new Set()
  // The tests that ran out of time in their own body: a runner always counts one of these.
  const bodies = new Set()
  const unclear = new Set()
  for (const [i, text] of timeouts.entries()) {
    const paths = filesNamed(text, { root, cwd, exists: present, listing: asArray(listing), unclear })
    if (!paths.length) return refuse('a timeout named no test file of this tree, so its file cannot be run on its own')
    if (unclear.size) return refuse(`${[...unclear][0]} is also the end of another file's path, so which of them timed out cannot be told`)
    // One only the failures name, in a file the timeouts name too, may be one of those in other words.
    const again = i >= reported.length && paths.every(path => files.has(path))
    for (const path of paths) files.add(path)
    if (again) continue
    const test = testOf(text).join(' ') || paths.join(' ')
    tests.add(test)
    if (!HOOK_TIMEOUT.test(text)) bodies.add(test)
  }

  // The counts, for a failure the report left out. A test is one timeout however often it is listed.
  const counts = isObject(unit.counts) ? unit.counts : {}
  const seen = `it named ${count(tests.size, 'timeout')}, so another failure cannot be ruled out`
  if (!isCount(counts.failed)) return refuse('the unit result carried no count of failed tests, so other failures cannot be ruled out')
  const lost = counts.failed + (isCount(result.cancelled) ? result.cancelled : 0)
  if (lost > tests.size) return refuse(`${count(lost, 'test')} failed or were cancelled, and ${seen}`)
  // An error outside any test is in no count of tests or files (vitest's `Errors`, a missed threshold).
  if (!isCount(result.errors)) return refuse('the unit result did not say whether the runner reported errors outside its tests')
  if (result.errors > 0) return refuse(`the runner reported ${count(result.errors, 'error')} outside any test`)
  // A suite is named and not counted, so a count of tests can still leave room for a real failure.
  if (counts.failed > 0 && (result.cancelled > 0 || timeouts.some(t => CANCELLED_WITH_PARENT.test(t) || NODE_TIMEOUT.test(t)))) {
    return refuse(`${count(counts.failed, 'test')} failed, and node:test counts a timeout as cancelled and never as failed`)
  }
  if (isCount(result.failedFiles)) {
    if (result.failedFiles > files.size) return refuse(`${count(result.failedFiles, 'test file')} failed and the timeouts are in ${files.size}`)
  } else if (lost > bodies.size) {
    return refuse('a hook that timed out may be a suite\'s, which no count of tests shows, and the unit result carried no count of failed test files')
  }
  if (!isCount(counts.total) || !isCount(counts.passed)) {
    return refuse('the unit result carried no total and passed counts, so other failures cannot be ruled out')
  }
  const unplaced = counts.total - counts.passed - (counts.skipped ?? 0)
  if (unplaced > tests.size) return refuse(`${unplaced} of its ${counts.total} tests neither passed nor were skipped, and ${seen}`)

  // The files that were not named count as passed, so the first run has to have been a whole one: ended
  // by itself (126 and up is a command that could not run or was killed), and no smaller than before.
  if (!measured) return refuse('no `interlock verify exec` line measured the unit command to its end, so the suite may not have finished')
  if (outcomeOf(Number(result.exitCode)) !== 'red') return refuse(`the unit command ended with exit ${result.exitCode}, so the suite did not finish`)
  const short = cutShort({ unit, counts, unitProfile, earlier })
  if (short) return refuse(short)

  const bound = LIMITS.maxSecondLookFiles
  if (files.size > bound) return refuse(`${files.size} files timed out, past LIMITS.maxSecondLookFiles (${bound})`)

  // No file takes longer alone than the whole suite did, and one agent runs them in turn.
  const worst = isCount(durationMs) ? files.size * durationMs : 0
  if (worst > LIMITS.maxSecondLookMs) {
    return refuse(
      `${count(files.size, 'file')} at up to ${durationMs} ms each, the time the full run took, can pass LIMITS.maxSecondLookMs (${LIMITS.maxSecondLookMs})`
    )
  }

  const plan = planRedProof([...files], { profile, plannedAt, exists: present, root, limits: { maxRedProofFiles: bound } })
  if (plan.skipped) return refuse(plan.skipped)
  if (plan.leftOut.length) return refuse(`${plan.leftOut[0].path} cannot be run on its own: ${plan.leftOut[0].cause}`)
  return { commands: plan.commands, cwd: plan.cwd, recordPath: RECORD_PATH, plannedAt: plan.plannedAt, durationMs: isCount(durationMs) ? durationMs : null, timedOut: tests.size }
}

// --- judging --------------------------------------------------------------------

/**
 * Judge the second look from the exit codes `verify exec` measured. The agent's own
 * code is never read; its count of passing tests is, one way only: a file with none,
 * or with none reported, has not passed. An exit 0 alone does not say a test ran
 * (`node --test 'app/[id]/x.test.mjs'` reads a pattern, matches nothing and exits 0).
 *
 * @returns {{passed: boolean, files: string[], failed: string[]}}
 */
export function judgeSecondLook(plan, measured, reported) {
  const commands = isObject(plan) ? asArray(plan.commands) : []
  const record = judgeRedProof({ ...(isObject(plan) ? plan : {}), knownFlaky: [], skipped: null }, measured, reported)
  const failed = record.files
    .filter(f => f.outcome !== 'passes' || !(f.passing > 0))
    .map(f => {
      if (f.outcome !== 'passes') return `${f.path} (${f.cause || `exit ${f.exitCode}`})`
      return `${f.path} (${f.passing === 0 ? 'it ran no test' : 'it exited 0, and no count of its passing tests was reported'})`
    })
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

/** The files of the tree, or none when git cannot list them: the snapshot then fails too, and says so. */
function treeFiles(ctx) {
  try {
    return String(ctx.deps.gitText(ctx.root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'])).split('\0').filter(Boolean)
  } catch {
    return []
  }
}

/**
 * The files changed or removed since `before`, or null when that cannot be told.
 * Running a suite writes reports and caches, over the ones the full run wrote too, so
 * a path counts only when HEAD tracks it or a lane of this run reported writing it.
 * Every list is relative to the run's root, which may lie below the repository's top.
 */
export function changedSince(ctx, manifest, before, state) {
  const now = snapshotOf(ctx, manifest)
  if (!isText(before) || !now) return null
  const read = args => String(ctx.deps.gitText(ctx.root, args)).split('\0').filter(Boolean)
  try {
    const listed = read(['diff', '--name-only', '--relative', '--no-renames', '--diff-filter=MDT', '-z', before, now])
    if (!listed.length) return []
    const ours = new Set(read(['ls-tree', '-r', '--name-only', '-z', 'HEAD']))
    for (const path of Object.values(isObject(state) && isObject(state.reportedPaths) ? state.reportedPaths : {}).flatMap(asArray).filter(isText)) {
      ours.add(posix(isAbsolute(path) ? relative(ctx.root, path) : path).replace(/^(?:\.\/)+/, ''))
    }
    return listed.filter(path => ours.has(path))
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
 * @param {object} given  the verdict, the judged steps, the plan and the measured lines of the final check
 * @returns {{step: object|null, banners: string[]}}
 */
export function secondLookStep(h, ctx, manifest, { verdict, steps, plan: checked, lines, banners = [] }) {
  const { root } = ctx
  if (manifest.secondLook) return { step: null, banners: [] }
  const profile = h.readProfile(root, manifest)
  // The line of the planned command since it was planned. A run of one file, or of another day, is not the suite's.
  const planned = asArray(isObject(checked) ? checked.steps : null).find(s => isObject(s) && s.kind === 'unit')
  const line = planned ? measuredLine(lines, planned, checked.plannedAt) : null
  const plan = planSecondLook({
    verdict,
    result: asArray(steps).filter(s => isObject(s) && s.kind === 'unit').pop(),
    profile,
    root,
    measured: line !== null,
    durationMs: line && isCount(line.durationMs) ? line.durationMs : null,
    earlier: manifest.greenUnit,
    listing: treeFiles(ctx),
    repaired: manifest.testRepair && manifest.testRepair.changed,
    plannedAt: new Date().toISOString()
  })
  if (!plan) return { step: null, banners: [] }
  if (plan.refused) return { step: null, banners: [`${NOT_TAKEN} every failure the final unit run named is a timeout, and ${plan.refused} — ${REMEDY}`] }

  const snapshot = snapshotOf(ctx, manifest)
  if (!snapshot) {
    return { step: null, banners: [`${NOT_TAKEN} every failure the final unit run named is a timeout, and git could not record the tree to hold the look to — ${REMEDY}`] }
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
          // The profile's allowance, and never less than the whole suite just took.
          timeoutMs: Math.max(Number(isObject(profile) && isObject(profile.unit) ? profile.unit.timeout_ms : 0) || 0, plan.durationMs ?? 0)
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
  const changed = changedSince(ctx, manifest, manifest.secondLook && manifest.secondLook.snapshot, state)
  // First in the list: it is the cause that makes the others say nothing.
  if (changed === null) look.failed.unshift('git could not say whether the tree changed while it ran')
  else if (changed.length) look.failed.unshift(`the tree changed while it ran: ${firstOf(changed)}`)
  if (look.failed.length) look.passed = false
  clearMeasured(join(root, h.VERIFY_TIMINGS_PATH))

  const timedOut = isObject(plan) && Number.isInteger(plan.timedOut) ? plan.timedOut : null
  let after = verdict
  if (look.passed) {
    after = verdictAfterSecondLook(verdict, { files: look.files, timedOut })
    banners.push(
      `${PASSED} every failure of the final unit run was a timeout (${timedOut ?? '?'} in ${count(look.files.length, 'file')}: ` +
        `${firstOf(look.files)}), ` +
        `and each file then passed whole on its own — the gate saw no full green run: ${REMEDY}`
    )
    h.recordFinalVerdict(root, manifest, after, banners)
  } else {
    banners.push(`${FAILED} ${firstOf(look.failed, '; ')} — the halt stands`)
  }
  const lost = h.logCliExit(ctx, manifest, 'verify judge', after.halt ? 1 : 0)
  if (lost && !after.halt) {
    manifest.banners.push(...banners)
    return h.finishStep(ctx, manifest, h.trajectoryHaltStep('cli-exit', lost.replace(/^cli-exit /, ''), { banners }))
  }
  if (lost) banners.push(`TRAJECTORY APPEND FAILED: ${lost}`)
  return h.afterFinal(ctx, manifest, { state, verdict: after, banners })
}
