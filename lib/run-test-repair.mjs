// One bounded round in which a ship run may correct test files it created itself,
// after a red final check.
//
// A run that wrote a wrong expectation into a new test file used to halt on it and
// throw the finished work away. This module gives such a run one agent, one time,
// before it halts. What keeps that honest:
//   - the round's files are the ones that are untracked now, were not when the run
//     started, were reported by a lane of this run, and are test files. A tracked
//     file, or one a person wrote, is never one;
//   - what the round changed is read from two trees the CLI records, never from the
//     agent's report. Any other held path refuses the repair, and nothing is restored;
//   - the final check runs again, and a suite that counts fewer tests, skips more,
//     or cannot be counted halts whatever its colour (`holdToRepair`);
//   - every repaired file is spoken, with the lines it lost.
// What it cannot see is an assertion weakened in place, in a file the run wrote.
//
// Pure pieces (`planTestRepair`, `judgeTestRepair`, `holdToRepair`) beside the two
// entry points `lib/run.mjs` wires (`testRepairStep`, `testRepairJudge`). As
// `lib/run-second-look.mjs` does, it takes the run's private helpers as one
// object, `h`, and never imports `lib/run.mjs`.

import { readFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { EFFORT, LIMITS } from './limits.mjs'
import { diffLines } from './line-diff.mjs'
import { assembleTestRepairPrompt, TEST_REPAIR_RESULT_SCHEMA } from './prompts/test-repair.mjs'
import { untrackedSeen } from './run-evidence.mjs'
import { isTestPath, testRootsFromProfile } from './test-paths.mjs'

export const TEST_REPAIR_CONTEXT = 'test-repair'

/** The banners this module raises, each a `### ` heading in docs/04. */
export const TEST_REPAIR_BANNER_PREFIXES = Object.freeze([
  'TESTS REPAIRED:',
  'TEST REPAIR REFUSED:',
  'TEST REPAIR CHANGED NOTHING:',
  'TEST REPAIR NOT TRIED:'
])
const [REPAIRED, REFUSED, NOTHING, NOT_TRIED] = TEST_REPAIR_BANNER_PREFIXES

const WORK_FILE = 'test-repair.json'
/** The one banner of the second look that leaves this round nothing to correct: every failure was a timeout. */
const LOOK_REFUSED = 'SECOND LOOK NOT TAKEN:'
const NO_REASON = 'no reason was given'

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const asArray = v => (Array.isArray(v) ? v : [])
const isText = v => typeof v === 'string' && v.trim() !== ''
const posix = p => String(p).replace(/\\/g, '/')
const relativeTo = (root, path) => posix(isAbsolute(path) ? relative(root, path) : path).replace(/^(?:\.\/)+/, '')
const isTest = (root, testRoots, path) => isTestPath(resolve(root, path), asArray(testRoots), root)
/** Text a file or an agent wrote, as one line of a banner, cut with the cut marked. */
const oneLine = (value, cap) => {
  const line = String(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').trim()
  return line.length > cap ? `${line.slice(0, cap - 1)}…` : line
}

/** What the lanes reported writing, as paths from the root. */
const reportedFiles = (root, state) =>
  Object.values(isObject(state) && isObject(state.reportedPaths) ? state.reportedPaths : {})
    .flatMap(asArray)
    .filter(isText)
    .map(path => relativeTo(root, path))

// --- planning -------------------------------------------------------------------

/**
 * Whether this red final check gets the repair round, and over which files.
 *
 * `null`: no round and nothing to say. `refused`: a round that cannot be planned on
 * evidence, with the cause. Otherwise the files and the counts to hold it to.
 *
 * @param {object} input
 * @param {object} [input.testRepair]  the manifest's record of a round already given
 * @param {object} input.verdict       `judgeVerification`'s answer for the final check
 * @param {boolean} [input.lookRefused]  the second look was refused for this check
 * @param {boolean|null} input.atTop   is the root the repository's top; null when git could not say
 * @param {string} input.root
 * @param {{paths: string[]|null, reason: string|null}} input.start  the manifest's `untracked`
 * @param {string[]|null} input.untracked  what is untracked now
 * @param {string[]} [input.reported]  the paths the lanes reported, from the root
 * @param {string[]} [input.testRoots]
 * @returns {null|{refused: string}|{files: string[], before: {total: number, skipped: number}}}
 */
export function planTestRepair({ testRepair, verdict, lookRefused = false, atTop, root = '', start, untracked, reported, testRoots } = {}) {
  const unit = isObject(verdict) && isObject(verdict.unit) ? verdict.unit : null
  if (testRepair || !unit || unit.status !== 'red' || lookRefused) return null

  const refuse = refused => ({ refused })
  if (atTop === false) return refuse(`the run's root ${root} is not the repository's top, and a repair is held only at the top`)
  if (atTop !== true) return refuse(`git could not say whether the run's root ${root} is the repository's top`)
  if (!isObject(start) || !Array.isArray(start.paths)) {
    return refuse(`what was untracked when the run started is not known${isObject(start) && start.reason ? `: ${start.reason}` : ''}`)
  }
  if (!Array.isArray(untracked)) return refuse('the files untracked now could not be listed')

  const atStart = new Set(start.paths)
  const ours = new Set(asArray(reported))
  const files = untracked.filter(path => !atStart.has(path) && ours.has(path) && isTest(root, testRoots, path))
  if (!files.length) return null
  const bound = LIMITS.maxTestRepairFiles
  if (files.length > bound) return refuse(`this run created ${files.length} test files, past LIMITS.maxTestRepairFiles (${bound})`)

  const counts = isObject(unit.counts) ? unit.counts : {}
  if (!Number.isInteger(counts.total)) return refuse('the red check counted no tests to hold a repair to')
  if (!Number.isInteger(counts.skipped)) return refuse('the red check gave no skipped count to hold a repair to')
  return { files, before: { total: counts.total, skipped: counts.skipped } }
}

// --- judging --------------------------------------------------------------------

/** Every line added and removed between two texts of one file. */
function linesChanged(before, after) {
  const lines = diffLines(String(before).split('\n'), String(after).split('\n')).hunks.flatMap(hunk => hunk.lines)
  const of = kind => lines.filter(line => line.kind === kind).map(line => line.text)
  return { added: of('added'), removed: of('removed') }
}

const whyOf = (entries, key, value) => {
  const entry = asArray(entries).find(e => isObject(e) && isText(e[key]) && (value === null || value(e[key])))
  return entry && isText(entry.why) ? entry.why : NO_REASON
}

/**
 * Judge the round from what the tree says it changed. A file of the round that went
 * away refuses it, and so does any other path that git tracks, that is a test file,
 * that was untracked when the run started or that a lane reported writing.
 *
 * The change's own directory is left out of the start record though its artifacts
 * are often uncommitted then, so a change or a removal there refuses too: a round
 * must not rewrite the scenario its test pins.
 *
 * @param {object} input
 * @param {string} input.root
 * @param {string} input.change
 * @param {string[]} input.files  the round's files
 * @param {Array<{status: string, path: string}>} input.changed
 * @param {string[]} input.tracked
 * @param {{paths: string[]}} input.start
 * @param {string[]} [input.reported]
 * @param {string[]} [input.testRoots]
 * @param {Object<string, {before: string, after: string}>} input.texts  of each changed file of the round
 * @param {object} [input.result]  the agent's `{ repaired, left }`
 * @returns {{refused: string[]}|{nothing: string}|{repaired: Array<{path: string, added: number,
 *   removed: number, removedLines: string[], more: number, why: string}>}}
 */
export function judgeTestRepair({ root = '', change, files, changed, tracked, start, reported, testRoots, texts, result } = {}) {
  const round = new Set(asArray(files))
  const held = new Set([...asArray(tracked), ...asArray(isObject(start) ? start.paths : null), ...asArray(reported)])
  const artifacts = `openspec/changes/${change}/`
  const refused = []
  const own = []
  for (const { status, path } of asArray(changed)) {
    const gone = status === 'D'
    if (round.has(path)) {
      if (gone) refused.push(`${path} (a file of the round, removed)`)
      else own.push(path)
    } else if (held.has(path) || isTest(root, testRoots, path) || (status !== 'A' && path.startsWith(artifacts))) {
      refused.push(gone ? `${path} (removed)` : path)
    }
  }
  if (refused.length) return { refused }

  const said = isObject(result) ? result : {}
  if (!own.length) return { nothing: whyOf(said.left, 'why', null) }
  const bound = LIMITS.testRepairLinesListed
  return {
    repaired: own.map(path => {
      const text = isObject(texts) && isObject(texts[path]) ? texts[path] : {}
      const { added, removed } = linesChanged(text.before ?? '', text.after ?? '')
      return {
        path,
        added: added.length,
        removed: removed.length,
        removedLines: removed.slice(0, bound).map(line => oneLine(line, LIMITS.removedTestLineChars)),
        more: Math.max(0, removed.length - bound),
        why: oneLine(whyOf(said.repaired, 'path', p => relativeTo(root, p) === path), LIMITS.commitReasonChars)
      }
    })
  }
}

// --- the hold -------------------------------------------------------------------

/**
 * The verdict of the check after a repair, halted when the suite shrank or cannot be
 * counted, whatever its colour. `null` stands for a check that was skipped. A run
 * whose repair changed no file gets the verdict it gave.
 */
export function holdToRepair(manifest, verdict) {
  const round = isObject(manifest) && isObject(manifest.testRepair) ? manifest.testRepair : null
  if (!round || !asArray(round.changed).length) return verdict
  const before = isObject(round.before) ? round.before : {}
  const red = `the red check counted ${before.total} tests with ${before.skipped} skipped`
  const counts = isObject(verdict) && isObject(verdict.unit) && isObject(verdict.unit.counts) ? verdict.unit.counts : {}
  const missing = !isObject(verdict)
    ? 'the check after the repair was skipped'
    : !Number.isInteger(counts.total)
      ? 'the check after the repair gave no total count'
      : !Number.isInteger(counts.skipped)
        ? 'the check after the repair gave no skipped count'
        : null
  let said = null
  if (missing) {
    said = `the repaired suite could not be held to its size: ${missing}, and ${red}`
  } else if (counts.total < before.total || counts.skipped > before.skipped) {
    said = `the repaired suite counts ${counts.total} tests with ${counts.skipped} skipped, and ${red} — a repair may not remove or skip a test`
  }
  if (!said) return verdict
  if (!isObject(verdict)) return { context: 'final', halt: true, reason: said, unit: null }
  return { ...verdict, halt: true, reason: verdict.halt ? `${verdict.reason}; ${said}` : said }
}

// --- the two entry points -------------------------------------------------------

/** The working tree as a tree git can diff, or null when git could not record it. */
function snapshotOf(ctx, manifest) {
  const take = ctx.deps && ctx.deps.snapshotTree
  return typeof take === 'function' ? take(ctx.root, manifest.change) || null : null
}

/** Is the root the repository's top? Null when git cannot say. */
function atTop(ctx) {
  try {
    return String(ctx.deps.gitText(ctx.root, ['rev-parse', '--show-prefix'])).trim() === ''
  } catch {
    return null
  }
}

/**
 * The step of a repair round, or `null` when the run halts now. A round that could
 * not be planned on evidence leaves its line beside it, for the halt to carry.
 *
 * @param {object} h  the helpers `lib/run.mjs` hands over
 * @param {object} given  the final verdict, the wave state, the judgement's banners and the second look's
 * @returns {{step: object|null, banners: string[]}}
 */
export function testRepairStep(h, ctx, manifest, { verdict, state, banners = [], lookBanners = [] }) {
  const { root } = ctx
  const notTried = why => ({ step: null, banners: [`${NOT_TRIED} ${why}`] })
  const plan = planTestRepair({
    testRepair: manifest.testRepair,
    verdict,
    lookRefused: [...banners, ...lookBanners].some(b => String(b).startsWith(LOOK_REFUSED)),
    atTop: atTop(ctx),
    root,
    start: manifest.untracked,
    untracked: untrackedSeen(root, manifest, ctx.deps),
    reported: reportedFiles(root, state),
    testRoots: testRootsFromProfile(h.readProfile(root, manifest)).roots
  })
  if (!plan) return { step: null, banners: [] }
  if (plan.refused) return notTried(plan.refused)

  const snapshot = snapshotOf(ctx, manifest)
  if (!snapshot) return notTried('git could not record the tree to hold a repair to')

  manifest.testRepair = { files: plan.files, snapshot, before: plan.before, open: true, changed: [] }
  const step = h.makeStep({
    action: 'verify-final',
    context: TEST_REPAIR_CONTEXT,
    skipped: false,
    banners,
    then: { argv: ['run', 'judge', '--context', TEST_REPAIR_CONTEXT] },
    spawns: [
      h.spawn(root, {
        label: TEST_REPAIR_CONTEXT,
        title: `test repair: ${plan.files.length} test file(s) this run created`,
        kind: 'verify',
        // A fix attempt's routing: the session model at the retry effort.
        model: null,
        effort: EFFORT.verifyRetry,
        schema: TEST_REPAIR_RESULT_SCHEMA,
        prompt: assembleTestRepairPrompt({
          change: manifest.change,
          index: ++manifest.stageIndex,
          files: plan.files,
          failing: asArray(verdict.unit.failing),
          specsDir: join(root, 'openspec', 'changes', manifest.change, 'specs')
        })
      })
    ]
  })
  return { step: h.guarded(ctx, manifest, step, 'fix-tests', 'test repair'), banners: [] }
}

/** What the tree says the round changed, or null when that cannot be told. */
function roundChanges(ctx, manifest, round) {
  const now = snapshotOf(ctx, manifest)
  if (!isText(round.snapshot) || !now) return null
  try {
    const read = args => String(ctx.deps.gitText(ctx.root, args)).split('\0').filter(Boolean)
    const fields = read(['diff', '--name-status', '--no-renames', '-z', round.snapshot, now])
    const changed = []
    for (let i = 0; i + 1 < fields.length; i += 2) changed.push({ status: fields[i], path: fields[i + 1] })
    // HEAD's files and the index's: a file staged and never committed is tracked too.
    const tracked = [...read(['ls-tree', '-r', '--name-only', '-z', 'HEAD']), ...read(['ls-files', '-z'])]
    const texts = {}
    for (const { status, path } of changed) {
      if (status === 'D' || !asArray(round.files).includes(path)) continue
      texts[path] = {
        before: String(ctx.deps.gitText(ctx.root, ['show', `${round.snapshot}:${path}`])),
        after: readFileSync(join(ctx.root, path), 'utf8')
      }
    }
    return { now, changed, tracked, texts }
  } catch {
    return null
  }
}

const repairedLine = (file, workFile) => {
  const quoted = file.removedLines.map(line => `\`${line}\``).join(', ')
  return (
    `${REPAIRED} ${file.path} +${file.added} −${file.removed}` +
    (quoted ? `, removed: ${quoted}${file.more ? ` and ${file.more} more` : ''}` : '') +
    ` — ${file.why} (every removed and added line: ${workFile})`
  )
}

/**
 * Judge the round: the halt the red check earned when it was refused or changed
 * nothing, and the final check again when it changed its files alone.
 */
export function testRepairJudge(h, ctx, manifest, { state, banners = [], results }) {
  const { root } = ctx
  const round = isObject(manifest.testRepair) ? manifest.testRepair : null
  // First, on every path: the guard allows the round's files only while it is open.
  if (round) round.open = false
  const lost = what => {
    manifest.banners.push(...banners)
    return h.finishStep(ctx, manifest, h.haltStep(`${what} could not be read back`, { banners }))
  }
  if (!round) return lost('the repair round the judgement answers')
  const recorded = h.readJson(join(root, h.WORK_DIR, h.VERIFY_FINAL_FILE))
  if (!isObject(recorded) || recorded.runId !== manifest.runId || recorded.halt !== true || !isObject(recorded.unit)) {
    return lost('the final verdict the repair round answers')
  }
  const { runId: _own, ...verdict } = recorded
  const stands = banner => {
    banners.push(banner)
    return h.afterFinal(ctx, manifest, { state, verdict, banners })
  }
  const refused = why => stands(`${REFUSED} ${why}; nothing was restored, and the tree recorded before the round is ${round.snapshot}`)

  const seen = roundChanges(ctx, manifest, round)
  if (!seen) return refused('what the round changed could not be told')
  const answers = asArray(results).filter(isObject)
  const judged = judgeTestRepair({
    root,
    change: manifest.change,
    files: round.files,
    changed: seen.changed,
    tracked: seen.tracked,
    start: manifest.untracked,
    reported: reportedFiles(root, state),
    testRoots: testRootsFromProfile(h.readProfile(root, manifest)).roots,
    texts: seen.texts,
    result: {
      repaired: answers.flatMap(r => asArray(r.repaired)),
      left: answers.flatMap(r => asArray(r.left))
    }
  })
  if (judged.refused) {
    const rest = judged.refused.length - LIMITS.haltFailingTests
    const named = judged.refused.slice(0, LIMITS.haltFailingTests).join(', ')
    return refused(`the round may change its own files alone, and it changed ${named}${rest > 0 ? ` and ${rest} more changed` : ''}`)
  }
  if (judged.nothing) return stands(`${NOTHING} ${oneLine(judged.nothing, LIMITS.commitReasonChars)}`)

  // The banners are bounded; the whole of every line is beside them.
  const why = path => whyOf(answers.flatMap(r => asArray(r.repaired)), 'path', p => relativeTo(root, p) === path)
  let workFile
  try {
    workFile = h.writeWork(root, WORK_FILE, {
      before: round.snapshot,
      now: seen.now,
      files: judged.repaired.map(({ path }) => {
        const { added, removed } = linesChanged(seen.texts[path].before, seen.texts[path].after)
        return { path, why: why(path), removed, added }
      })
    })
  } catch (err) {
    workFile = `not written, ${(err && err.message) || String(err)}`
  }
  for (const file of judged.repaired) banners.push(repairedLine(file, workFile))
  round.changed = judged.repaired.map(file => file.path)
  manifest.banners.push(...banners)
  return h.finishStep(ctx, manifest, h.finalVerifyStep(ctx, manifest, { banners }))
}
