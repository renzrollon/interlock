// The pure decisions of a headless run (spec: headless-run): the refusals, the
// comparison of directory listings, the choice of findings file, the tree
// comparison, the verdict over the readiness answer, and the stop's lines.
//
// No I/O: `cli/interlock-run` reads the directories and git, spawns the spec
// session and calls `interlock ready`, and hands the results here as plain
// values. Whether a change is built is decided from those, never from what the
// session printed. Every input that cannot be established stops the run: this
// code removes a person, so it fails closed.
//
// See run-headless-from-intent-to-commit design.md (D8, D10-D17, D25, D26).

import { compareSnapshot, readSnapshot } from './artifact-snapshot.mjs'
import { formatInspection } from './artifacts.mjs'
import { findingsFilePattern } from './gate-reading.mjs'
import { LIMITS } from './limits.mjs'

export const EXIT_STOPPED = 3
export const STOP_HEADLINE = 'HEADLESS STOPPED BEFORE CODE'
export const SPEC_SESSION_LABEL = 'spec-session'
/** A transport bound on the one spec session, like the adapter's own bound on a lane. */
export const SPEC_SESSION_TIMEOUT_MS = 90 * 60 * 1000
export const INTENT_FILE = '.claude/ship/headless-intent.md'
export const SPEC_SESSION_FILE = '.claude/ship/spec-session.json'
export const LOCK_FILE = '.claude/ship/headless.lock'
/** Where Interlock itself writes during a spec session. */
export const STATE_DIRS = Object.freeze([
  '.claude/ship/',
  '.claude/metrics/',
  '.claude/handoff/',
  '.claude/learning/',
  '.claude/graph/'
])
/**
 * The one file Interlock writes there beside those: the autonomy record, which
 * the spec skill has `interlock autonomy` write at its gate. Matched whole,
 * never as a prefix, so nothing else under `.claude/` is excused with it.
 */
export const STATE_FILES = Object.freeze(['.claude/autonomy.json'])
/** The copy `interlock autonomy` moves a record it could not read to (lib/autonomy.mjs). */
const AUTONOMY_MOVED = /^\.claude\/autonomy\.json\.unreadable-[0-9TZ-]{1,40}$/

/** Paths a stop names before it only counts the rest. */
const NAMED_PATHS = 20

/** A value as one printed line: a path or a message cannot forge a second one. */
const oneLine = value => String(value).replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ')

const positiveInteger = value => {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : null
}

/**
 * The first positive whole number of milliseconds among `--timeout-ms`,
 * `INTERLOCK_CLAUDE_TIMEOUT_MS` and the default. A `0` is no bound given.
 */
export function sessionTimeoutMs({ flag, env }) {
  return positiveInteger(flag) ?? positiveInteger(env?.INTERLOCK_CLAUDE_TIMEOUT_MS) ?? SPEC_SESSION_TIMEOUT_MS
}

/**
 * Why this invocation cannot be a headless run, or null. With no intent flag
 * only `--allow-high-risk` is refused. The host is judged by its declared
 * capability, never by its id.
 */
export function intentRefusal({
  intent,
  intentFile,
  intentText,
  intentError,
  change,
  allowHighRisk,
  capabilities,
  hostId
}) {
  if (intent === undefined && intentFile === undefined) {
    return allowHighRisk ? '--allow-high-risk needs an intent: pass it with --intent or --intent-file' : null
  }
  if (intent !== undefined && intentFile !== undefined) {
    return '--intent and --intent-file cannot both be passed: pass one of them'
  }
  const flag = intent !== undefined ? '--intent' : '--intent-file'
  if (change) return `${flag} cannot be passed with a change name (${change}): a headless run writes its own change`
  if ((intent ?? intentFile) === true) return `${flag} needs a value: no word follows it`
  if (intentError) return `${flag}: the intent file cannot be read: ${intentError}`
  if (typeof intentText !== 'string' || intentText.trim() === '') return `${flag}: the intent is empty or blank`
  if (capabilities?.specSession !== true) {
    return `${flag}: host ${hostId} cannot load the spec skill, so it cannot take an intent (it does not declare specSession)`
  }
  return null
}

/** The spec session's prompt. The intent itself is in a file, never in the prompt. */
export function specPrompt({ tddMode }) {
  const prompt = `/interlock:spec --headless --intent-file ${INTENT_FILE}`
  return tddMode === 'tdd' || tddMode === 'no-tdd' ? `${prompt} --${tddMode}` : prompt
}

/** The names under `openspec/changes` that the session added, sorted. */
export function newChanges(before, after) {
  const had = new Set(before)
  return after.filter(name => !had.has(name) && name !== 'archive' && !name.startsWith('.')).sort()
}

/**
 * The newest of the change's findings files that the session added, and how many
 * it added. A file that was there before is never this run's gate.
 */
export function newestFindings(before, after, change) {
  const had = new Set(before)
  const pattern = findingsFilePattern(change)
  const added = after.filter(name => !had.has(name) && pattern.test(name)).sort()
  return { file: added.length ? added[added.length - 1] : null, rounds: added.length }
}

/**
 * What differs between the tree before the session and after it, by content,
 * outside the new changes' directories, `STATE_DIRS` and `STATE_FILES`.
 */
export function treeDrift(before, after, changes) {
  const unknown = before?.error || after?.error || (before && after ? null : 'no comparison was made')
  if (unknown) return { paths: [], headMoved: false, branchMoved: false, unknown }

  const dirs = [...STATE_DIRS, ...changes.map(change => `openspec/changes/${change}/`)]
  const excused = path => dirs.some(dir => path.startsWith(dir)) || STATE_FILES.includes(path) || AUTONOMY_MOVED.test(path)
  const differs = path => {
    if (!Object.hasOwn(before.entries, path) || !Object.hasOwn(after.entries, path)) return true
    const was = before.entries[path]
    const now = after.entries[path]
    return was.status !== now.status || was.hash !== now.hash
  }
  const listed = new Set([...Object.keys(before.entries), ...Object.keys(after.entries)])
  return {
    paths: [...listed].filter(path => differs(path) && !excused(path)).sort(),
    headMoved: before.head !== after.head,
    branchMoved: before.branch !== after.branch,
    unknown: null
  }
}

/** Why the change is not the text its gate read, or null when it is. */
export function gateMismatch(snapshotText, change, files) {
  if (snapshotText === null || snapshotText === undefined) return 'there is no snapshot of what the gate read'
  const read = readSnapshot(snapshotText, change)
  if (!read.ok) return `the snapshot cannot be used: ${read.reason}`
  const diff = compareSnapshot(read.snapshot, files)
  const moved = [
    ...diff.changed.map(f => `${f.path} changed`),
    ...diff.addedFiles.map(f => `${f.path} added`),
    ...diff.removedFiles.map(f => `${f.path} removed`)
  ]
  return moved.length ? moved.join(', ') : null
}

/** How a session that did not end normally ended, or null. */
function sessionFailure(session) {
  if (session?.timedOut) return `the spec session was ended at its timeout of ${session.timeoutMs} ms`
  if (!Number.isInteger(session?.exitCode)) return 'the spec session ended with no exit code'
  if (session.exitCode !== 0) return `the spec session ended with exit code ${session.exitCode}`
  if (session.isError) return 'the host marked the spec session as an error'
  return null
}

function outsidePaths(paths) {
  const rest = paths.length - NAMED_PATHS
  return paths.slice(0, NAMED_PATHS).join(', ') + (rest > 0 ? ` and ${rest} more` : '')
}

/**
 * Whether the change is built. The checks run in a fixed order and the first
 * that fails is the cause.
 *
 * @returns {{build: true, change: string, banners: string[]} |
 *   {build: false, change: string|null, why: string, blockers: object[], next: string}}
 */
export function decide({ session, drift, changes, findings, mismatch, ready, allowHighRisk }) {
  const change = changes.length === 1 ? changes[0] : null
  const answer = ready && typeof ready === 'object' && typeof ready.ready === 'boolean' ? ready : null
  const blockers = Array.isArray(answer?.blockers) ? answer.blockers : []
  const build = `interlock-run ${change} --host claude`
  const stop = (why, next) => ({ build: false, change, why, blockers, next })

  if (!drift || drift.unknown) {
    return stop(
      `what the session changed could not be read: ${drift?.unknown ?? 'no comparison was made'}`,
      'look at git status, then run the same command again'
    )
  }
  if (drift.headMoved) {
    return stop('HEAD moved during the spec session', 'read the new commits with git log, then run the same command again')
  }
  if (drift.branchMoved) {
    return stop('the branch changed during the spec session', 'return to the branch you want, then run the same command again')
  }
  if (drift.paths.length) {
    return stop(
      `the spec session wrote outside its change: ${outsidePaths(drift.paths)}`,
      'keep or undo those paths, then run the same command again'
    )
  }
  const failed = sessionFailure(session)
  if (failed) return stop(failed, 'read what it left, then run the same command again')
  if (changes.length === 0) {
    return stop('no new change was written', 'make the intent say what to build, then run the same command again')
  }
  if (change === null) {
    return stop(
      `more than one new change was written: ${changes.join(', ')}`,
      'pick one, read it, then run interlock-run <name> --host claude'
    )
  }
  const allowed = 1 + LIMITS.headlessGateFixRounds
  if (findings?.rounds > allowed) {
    return stop(
      `the artifact gate ran ${findings.rounds} times and the bound allows ${allowed}`,
      `read the change, then ${build}`
    )
  }
  const regate = `run /interlock:review-artifacts ${change}, then ${build}`
  if (!findings?.file) return stop('the artifact review did not run', regate)
  if (mismatch !== null) return stop(`the change is not the text its gate read: ${mismatch}`, regate)
  if (!answer) return stop('readiness gave no answer', `run interlock ready ${change}, then ${build}`)

  if (answer.ready && blockers.length === 0) return { build: true, change, banners: [] }

  // The operator's flag accepts one thing: a class that was named `high`, alone.
  const highOnly =
    answer.riskClass === 'high' && blockers.length > 0 && blockers.every(b => b.code === 'RISK_CLASS_BLOCKED')
  if (!highOnly) return stop('interlock ready does not allow it', `settle what blocks, then ${build}`)
  if (!allowHighRisk) {
    return stop('the change is classified high', `read the change, then ${build}, or pass --allow-high-risk with the intent`)
  }
  return {
    build: true,
    change,
    banners: ['HIGH RISK ALLOWED: the change is classified high and --allow-high-risk was passed']
  }
}

const reported = value => value !== null && value !== undefined && value !== ''

/** The banner of a headless build: which session wrote what nobody read. */
export function headlessRunBanner(session) {
  const id = reported(session?.sessionId) ? oneLine(session.sessionId) : 'not reported'
  const cost = reported(session?.hostCostUsd) ? `${session.hostCostUsd} USD by the host's own figure` : 'cost not reported'
  return `HEADLESS RUN: nobody read this change before it was built; spec session ${id}, ${cost}`
}

/**
 * The `CHANGE WIDE:` lines of an `interlock validate --json` answer, worded by
 * the one formatter that prints them, or null when it is no inspection.
 */
export function wideLines(inspection) {
  if (!inspection?.width) return null
  try {
    return formatInspection(inspection).split('\n').filter(line => line.startsWith('CHANGE WIDE:'))
  } catch {
    return null
  }
}

/**
 * The lines of a stop before code. `findings` is the path that was passed to
 * readiness, or null. `wideLines` is the `CHANGE WIDE:` lines of the change, or
 * null when `interlock validate` gave no answer.
 */
export function stopLines(stop, { session, findings, banners, wideLines }) {
  const lines = [`${STOP_HEADLINE} — ${stop.change ?? '(no change)'}`, `  why: ${oneLine(stop.why)}`]
  for (const b of stop.blockers) {
    lines.push(`  blocker ${oneLine(b.code)}: ${oneLine(b.message)}`)
    for (const evidence of b.evidence || []) lines.push(`      ${oneLine(evidence)}`)
  }
  const wide = wideLines || []
  for (const line of wide) lines.push(`  ${oneLine(line).trim()}`)
  if (wideLines === null && stop.change) lines.push('  width: not known, interlock validate gave no answer')
  if (stop.change) lines.push(`  change: openspec/changes/${stop.change}/`)
  if (findings) lines.push(`  findings: ${oneLine(findings)}`)
  if (reported(session?.sessionId)) lines.push(`  session: ${oneLine(session.sessionId)}`)
  if (reported(session?.lastLine)) lines.push(`  session said: ${oneLine(session.lastLine)}`)
  lines.push(
    reported(session?.hostCostUsd)
      ? `  spec session cost: ${session.hostCostUsd} USD (the host's own figure)`
      : '  spec session cost: not reported by the host'
  )
  lines.push(`  next: ${wide.length ? 'split the change, then run one intent for each part' : oneLine(stop.next)}`)
  if (banners.length) lines.push('', ...banners)
  return lines
}
