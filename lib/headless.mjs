// The pure decisions of a headless run (spec: headless-run): the refusals, the
// comparison of directory listings, the choice of findings file, the tree
// comparison, the verdict over the readiness answer, and the stop's lines.
//
// No I/O: `lib/headless-root.mjs` reads the root and git, `cli/interlock-run`
// spawns the spec session and calls `interlock ready`, and both hand the results
// here as plain values. Whether a change is built is decided from those, never
// from what the session printed. Every input that cannot be established stops the
// run: this code removes a person, so it fails closed.
//
// See run-headless-from-intent-to-commit design.md (D8, D10-D17, D25, D26, D33-D45).

import { compareSnapshot, readSnapshot } from './artifact-snapshot.mjs'
import { formatInspection } from './artifacts.mjs'
import { findingsFilePattern } from './gate-reading.mjs'
import { MAX_TIMER_MS } from './host.mjs'
import { LIMITS } from './limits.mjs'
import { profileProblem } from './verify.mjs'

export const EXIT_STOPPED = 3
export const STOP_HEADLINE = 'HEADLESS STOPPED BEFORE CODE'
export const SPEC_SESSION_LABEL = 'spec-session'
/** A transport bound on the one spec session, like the adapter's own bound on a lane. */
export const SPEC_SESSION_TIMEOUT_MS = 90 * 60 * 1000
/** How often the runner says that the session is still running. */
export const HEARTBEAT_MS = 5 * 60 * 1000
/**
 * What the spec session may not call. Nobody can answer a question. The others
 * start work or reach someone outside this run: a workflow can start ship itself,
 * a message or a push tells another session or a person to act, and a schedule or
 * a wakeup outlives the hand-off.
 */
export const SPEC_SESSION_DENIED = Object.freeze([
  'AskUserQuestion',
  'Workflow',
  'SendMessage',
  'PushNotification',
  'CronCreate',
  'RemoteTrigger',
  'ScheduleWakeup'
])
export const INTENT_FILE = '.claude/ship/headless-intent.md'
export const SPEC_SESSION_FILE = '.claude/ship/spec-session.json'
export const LOCK_FILE = '.claude/ship/headless.lock'
export const PROFILE_FILE = '.claude/testing/profile.json'
export const METRICS_DIR = '.claude/metrics'
/**
 * The stored plan and its fingerprint. A change the session has just written has
 * none, so one that is there was planted, or is another change's.
 */
export const PLAN_FILES = Object.freeze(['.claude/ship/plan.json', '.claude/ship/plan-fingerprint.json'])
/** Where Interlock itself writes during a spec session, and Claude Code's own scratch directory. */
export const STATE_DIRS = Object.freeze([
  '.claude/ship/',
  '.claude/metrics/',
  '.claude/handoff/',
  '.claude/learning/',
  '.claude/graph/',
  '.claude/.cc-writes/'
])
/**
 * The one file Interlock writes there beside those: the autonomy record, which
 * the spec skill has `interlock autonomy` write at its gate. Matched whole,
 * never as a prefix, so nothing else under `.claude/` is excused with it.
 */
export const STATE_FILES = Object.freeze(['.claude/autonomy.json'])
/** The copy `interlock autonomy` moves a record it could not read to (lib/autonomy.mjs). */
const AUTONOMY_MOVED = /^\.claude\/autonomy\.json\.unreadable-[0-9TZ-]{1,40}$/

/**
 * The file `openspec new change` writes in a repository that has none. It is
 * excused only when the session created it and it holds nothing but its schema: an
 * edited one, or a new one with `context` or `rules`, steers every later spec.
 */
export const CONFIG_FILE = 'openspec/config.yaml'

/** Whether an OpenSpec config only names its schema, as OpenSpec writes it. */
export const isBareConfig = text =>
  String(text)
    .split(/\r\n|\r|\n/)
    .every(line => /^\s*(?:#.*)?$/.test(line) || /^schema:[ \t]*[\w.@/-]+[ \t]*(?:#.*)?$/.test(line))

/**
 * What the build's lanes load or obey. Each is hashed whether or not git lists it,
 * because a session can write any of them where git ignores it. The test profile
 * comes first: its unit command decides what "the tests pass" means.
 */
export const OBEYED_FILES = Object.freeze([
  PROFILE_FILE,
  '.claude/settings.json',
  '.claude/settings.local.json',
  '.claude/CLAUDE.md',
  'CLAUDE.md',
  'CLAUDE.local.md',
  'AGENTS.md',
  '.mcp.json'
])
export const OBEYED_DIRS = Object.freeze([
  '.claude/agents',
  '.claude/commands',
  '.claude/hooks',
  '.claude/output-styles',
  '.claude/rules',
  '.claude/skills',
  '.claude/workflows'
])

/** The two files a change directory holds that no gate reads and that the CLIs write. */
const CHANGE_RECORDS = Object.freeze(['.openspec.yaml', 'depends-on.json'])
/** A file an agent loads as instructions when it reads beside it. */
const INSTRUCTIONS = /(?:^|\/)(?:(?:CLAUDE|CLAUDE\.local|AGENTS)\.md|\.claude\/.+)$/i

/** The name OpenSpec gives a change. Any other is a path, a flag or a forged line somewhere below. */
const CHANGE_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** Paths a stop names before it only counts the rest. */
const NAMED_PATHS = 20
/** Most characters of the host's own words a stop prints. */
const HOST_WORDS = 500

/** A value as one printed line: a path or a message cannot forge a second one. */
const oneLine = value => String(value).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')

/** Whether the host gave a value: an empty one and a missing one read alike, a zero does not. */
const reported = value => value !== null && value !== undefined && value !== ''

const positiveInteger = value => {
  if (typeof value !== 'string' && typeof value !== 'number') return null
  const n = Number(value)
  return Number.isInteger(n) && n > 0 ? n : null
}

/**
 * The first positive whole number of milliseconds among `--timeout-ms`,
 * `INTERLOCK_CLAUDE_TIMEOUT_MS` and the default. A `0` is no bound given. No more
 * than a timer can hold, so the line that prints it is what ends the session.
 */
export function sessionTimeoutMs({ flag, env }) {
  const asked = positiveInteger(flag) ?? positiveInteger(env?.INTERLOCK_CLAUDE_TIMEOUT_MS) ?? SPEC_SESSION_TIMEOUT_MS
  return Math.min(asked, MAX_TIMER_MS)
}

/**
 * Why a run cannot end in tested code with this test profile, or null. `found` is
 * the profile `run start` would use: its path, or null for none, and its text or
 * why it could not be read. The build would halt on it, and readiness refuses a
 * change without one, so it is judged before the session is paid for.
 */
export function profileRefusal({ path, text, error }) {
  if (path === null) return `there is no ${PROFILE_FILE}, so nothing says how to run the tests: run /interlock:fix-tests --reconfigure once`
  if (error) return `the test profile ${path} cannot be read (${error})`
  let profile
  try {
    profile = JSON.parse(text)
  } catch {
    return `the test profile ${path} is not JSON: fix it, or run /interlock:fix-tests --reconfigure`
  }
  const problem = profile === null ? 'it holds null, not a JSON object' : profileProblem(profile)
  return problem ? `the test profile ${path} is invalid: ${problem}` : null
}

/** The run an open manifest records, as one phrase. */
function openRunText({ change, runId, startedAt, unread }) {
  if (unread) return `.claude/ship/run.json cannot be read (${oneLine(unread)}), so it is not known whether a ship run is open in this checkout`
  const facts = [runId, startedAt && `started ${startedAt}`].filter(reported).map(oneLine)
  return `a ship run of ${oneLine(change || 'an unnamed change')}${facts.length ? ` (${facts.join(', ')})` : ''} is open in this checkout`
}

const closeOrWait = ({ unread }) =>
  unread
    ? 'delete that file once no ship run is at work here'
    : 'wait until it has ended, or close one that died with interlock run close --halt "it died"'

/** Why a headless run cannot start beside the run that is open here. */
export const openRunRefusal = run => `${openRunText(run)}: ${closeOrWait(run)}`

/**
 * Why a headless run cannot start while the lock is held. The arguments are what the
 * lock names: `host` is another machine or container it was taken on, or null; `alive`
 * and `sessionAlive` are true, false, or null when that cannot be told from here;
 * `sure` says that the process with that id is the runner. No age makes a lock stale,
 * and no code removes one: a session that lost its runner can still write.
 */
export function lockRefusal({ pid, startedAt, host = null, alive, sure = false, sessionPid, sessionAlive }) {
  const where = host === null ? '' : `, on ${oneLine(host)}`
  const held = `another headless run holds ${LOCK_FILE} (pid ${pid ?? 'not known'}, started ${startedAt ?? 'not known'}${where})`
  if (alive === true) {
    const killed = `. When pid ${pid} is no interlock-run, that run was killed: delete that file once no spec session is running here`
    return `${held}: wait for it to end${sure ? '' : killed}`
  }
  if (alive !== false) return `${held}. Whether it still runs cannot be told from here: delete that file once no headless run is at work in this checkout`
  if (sessionAlive === true) return `${held}. That run has ended and its spec session, pid ${sessionPid}, has not: wait for it, then delete that file`
  if (sessionAlive === false) return `${held}. Neither that run nor its spec session, pid ${sessionPid}, is running on this machine: delete that file to go on`
  return `${held}. That run has ended: delete that file once no spec session is running here`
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

// What a run that names its change does not take, or is given by name in the command.
const NOT_CARRIED = new Set(['intent', 'intent-file', 'allow-high-risk', 'host', 'change', 'root'])

/**
 * The command that builds a change by name, with the flags the operator passed for the
 * intent. `root` is the one they named, or null when it is where they stand.
 */
export function buildCommand(change, { flags = {}, root = null } = {}) {
  const word = value => (/^[\w@%+=:,./-]+$/.test(value) ? value : `'${value.replaceAll("'", "'\\''")}'`)
  const passed = Object.entries(flags).filter(([name]) => !NOT_CARRIED.has(name))
  const carried = [...(root === null ? [] : [['root', root]]), ...passed]
  const rest = carried.map(([name, value]) => (value === true ? ` --${name}` : ` --${name} ${word(String(value))}`))
  return `interlock-run ${change} --host claude${rest.join('')}`
}

/** The spec session's prompt. The intent itself is in a file, never in the prompt. */
export function specPrompt({ tddMode }) {
  const prompt = `/interlock:spec --headless --intent-file ${INTENT_FILE}`
  return tddMode === 'tdd' || tddMode === 'no-tdd' ? `${prompt} --${tddMode}` : prompt
}

/**
 * What the spec session's environment changes of the runner's. OpenSpec is
 * provisioned where the runner looks for it (`dataDir`). What the session starts in
 * the background is waited for, because the runner's own timeout bounds it: Claude
 * Code stops such work ten minutes after the last turn, a reviewer still reading
 * included. And the id of a Remote Control session is not passed on: the change
 * waits for nobody, so nobody is told to read it.
 */
export function specSessionEnv({ env, dataDir }) {
  return {
    CLAUDE_CODE_BRIDGE_SESSION_ID: undefined,
    CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS: env.CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS ?? '0',
    ...(dataDir ? { INTERLOCK_PLUGIN_DATA: dataDir } : {})
  }
}

const minutes = ms => `${Math.round(ms / 60000)} min`

/** The line that says the session has started: its id when the runner chose it, and its bound. */
export const startedLine = ({ hostId, sessionId, timeoutMs }) =>
  `spec session ${sessionId ? `${sessionId} ` : ''}started on ${hostId}; timeout ${timeoutMs} ms; ` +
  `one line prints every ${minutes(HEARTBEAT_MS)} until it ends`

/** The line that says it is still running. */
export const runningLine = ({ sessionId, elapsedMs, timeoutMs }) =>
  `spec session ${sessionId ? `${sessionId} ` : ''}still running after ${minutes(elapsedMs)} of ${minutes(timeoutMs)}`

/** What a ceiling cannot do on a CLI that takes no budget of its own. */
export const noBudgetBanner = hostId =>
  `SPEC SESSION NOT HELD TO THE CEILING (${hostId}): --max-budget-usd could not be confirmed from the installed CLI's help, ` +
  'so the spec session can spend past --max-spend-usd; it is counted before the first batch'

/** The one new change, when it is one and has a name OpenSpec gives; null otherwise. */
export const oneChange = changes => (changes.length === 1 && CHANGE_NAME.test(changes[0]) ? changes[0] : null)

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

/** The files of a change directory that no gate read: `{ loaded, extra }`, the first an agent would obey. */
export function ungatedFiles(paths, gated) {
  const read = new Set([...gated, ...CHANGE_RECORDS])
  const rest = paths.filter(path => !read.has(path)).sort()
  return { loaded: rest.filter(path => INSTRUCTIONS.test(path)), extra: rest.filter(path => !INSTRUCTIONS.test(path)) }
}

/** The banner of the files in the change that no gate read and no agent obeys by itself, or null. */
export const ungatedBanner = extra =>
  extra.length ? `NOT READ BY THE GATE: ${extra.length} file(s) in the change that no review reads: ${oneLine(outsidePaths(extra))}` : null

/**
 * What differs between the tree before the session and after it, by content,
 * outside the new changes' directories, `STATE_DIRS`, `STATE_FILES` and the
 * config file OpenSpec itself writes when there is none.
 */
export function treeDrift(before, after, changes) {
  const unknown = before?.error || after?.error || (before && after ? null : 'no comparison was made')
  if (unknown) return { paths: [], headMoved: false, branchMoved: false, unknown }

  const dirs = [...STATE_DIRS, ...changes.map(change => `openspec/changes/${change}/`)]
  // Listed only now, and as untracked: a tracked one that was edited, or one the
  // session staged, has another status.
  const writtenByOpenSpec = path =>
    path === CONFIG_FILE &&
    !Object.hasOwn(before.entries, path) &&
    after.entries[path]?.status === '??' &&
    after.entries[path].bare === true
  const excused = path =>
    dirs.some(dir => path.startsWith(dir)) || STATE_FILES.includes(path) || AUTONOMY_MOVED.test(path) || writtenByOpenSpec(path)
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

/**
 * What the runner keeps of the session: how it ended, and the host's own words
 * when it failed. `asked` is the id the runner chose, `error` what the failed
 * spawn printed.
 */
export function sessionOf(record, { asked = null, timeoutMs, error = null }) {
  const r = record && typeof record === 'object' ? record : {}
  // The adapter's own lines for an exit and a kill say what the cause says.
  const own = /^(?:claude exited .*|.*: killed after \d+ms)$/
  const said = [error, ...(Array.isArray(r.errors) ? r.errors : [])]
    .filter(reported)
    .flatMap(text => String(text).split(/[\r\n]+/))
    .map(text => oneLine(text).trim())
    .filter(text => text && !own.test(text))
  const denied = Array.isArray(r.permissionDenials?.tools) ? r.permissionDenials.tools.map(oneLine) : []
  return {
    exitCode: r.exitCode ?? null,
    timedOut: r.timedOut === true,
    isError: r.isError === true,
    timeoutMs,
    sessionId: r.sessionId ?? asked,
    hostCostUsd: r.hostCostUsd ?? null,
    lastLine: r.lastLine ?? null,
    hostSaid: said.length ? [...new Set(said)].join(' / ').slice(0, HOST_WORDS) : null,
    denied
  }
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

/** What `openspec validate` said against the change, as a blocker the stop prints with the others. */
const invalidChange = lines => ({
  code: 'OPENSPEC_INVALID',
  message: 'what it says of the change; one it does not accept cannot be archived either',
  evidence: lines
})

/**
 * Whether the change is built. The checks run in a fixed order and the first
 * that fails is the cause.
 *
 * `openRun` is a ship run that is open in this checkout, or null. `loads` are the
 * files in the change an agent would obey and no gate read. `ticked` is how many of
 * its tasks are marked done, or null when that is not known. `command` are the
 * operator's own flags, for the command a remedy names. `openspec` is what
 * `openspec validate` answered: `{ok: true}`, `{ok: false, lines}`, or
 * `{ok: false, reason}` when it could not be run. `wide` is the change's
 * `CHANGE WIDE:` lines, or null when `interlock validate` gave no answer.
 *
 * @returns {{build: true, change: string, banners: string[]} |
 *   {build: false, change: string|null, why: string, blockers: object[], next: string}}
 */
export function decide({
  openRun = null,
  session,
  drift,
  changes,
  findings,
  mismatch,
  loads = [],
  ticked = 0,
  command = {},
  ready,
  openspec,
  wide,
  allowHighRisk
}) {
  const change = oneChange(changes)
  const answer = ready && typeof ready === 'object' && typeof ready.ready === 'boolean' ? ready : null
  const blockers = Array.isArray(answer?.blockers) ? answer.blockers : []
  const build = buildCommand(change, command)
  const stop = (why, next, extra = []) => ({ build: false, change, why, blockers: [...blockers, ...extra], next })

  const allowed = 1 + LIMITS.headlessGateFixRounds
  const allows = answer?.ready === true && blockers.length === 0
  // One blocker the operator's word can clear, and only for a class that was named.
  const riskOnly = blockers.length > 0 && blockers.every(b => b.code === 'RISK_CLASS_BLOCKED')
  const complete =
    change !== null &&
    Boolean(findings?.file) &&
    findings.rounds <= allowed &&
    mismatch === null &&
    loads.length === 0 &&
    !ticked &&
    (allows || riskOnly) &&
    openspec?.ok === true &&
    wide?.length === 0
  // A second session would be paid for and would leave a second copy of a change
  // that is already here, gated: such a change is built by name, and one whose
  // class the operator did not accept is read first.
  const accepted = allows || (answer?.riskClass === 'high' && allowHighRisk)
  const again = !complete ? 'run the same command again' : accepted ? build : `read the change, then ${build}`

  if (openRun) return stop(openRunText(openRun), `${closeOrWait(openRun)}, then ${again}`)
  if (!drift || drift.unknown) {
    return stop(
      `what changed during the spec session could not be read: ${drift?.unknown ?? 'no comparison was made'}`,
      `look at git status, then ${again}`
    )
  }
  if (drift.headMoved) {
    return stop('HEAD moved during the spec session', `read the new commits with git log, then ${again}`)
  }
  if (drift.branchMoved) {
    return stop('the branch changed during the spec session', `return to the branch you want, then ${again}`)
  }
  if (drift.paths.length) {
    // The session, a person or another run: the comparison cannot tell which.
    return stop(
      `paths outside the new change were changed during the spec session: ${outsidePaths(drift.paths)}`,
      `see whose work they are, keep or undo them, then ${again}`
    )
  }
  const failed = sessionFailure(session)
  if (failed) return stop(failed, complete ? `read the change, then ${build}` : 'read what it left, then run the same command again')
  if (changes.length === 0) {
    return stop(
      'no new change was written',
      reported(session?.lastLine)
        ? 'settle what the session said, then run the same command again'
        : 'make the intent say what to build, then run the same command again'
    )
  }
  if (changes.length > 1) {
    return stop(
      `more than one new change was written: ${changes.map(oneLine).join(', ')}`,
      `pick one, read it, then run ${buildCommand('<name>', command)}`
    )
  }
  if (change === null) {
    return stop(
      `the new change's directory has a name OpenSpec does not give: ${oneLine(changes[0])}`,
      'rename or remove openspec/changes/<that name>, then run the same command again'
    )
  }
  if (findings?.rounds > allowed) {
    return stop(
      `the artifact gate ran ${findings.rounds} times and the bound allows ${allowed}`,
      `read the change, then ${build}`
    )
  }
  const regate = `run /interlock:review-artifacts ${change}, then ${build}`
  if (!findings?.file) return stop('the artifact review did not run', regate)
  if (mismatch !== null) return stop(`the change is not the text its gate read: ${mismatch}`, regate)
  if (loads.length) {
    return stop(`the change holds a file an agent would obey and no gate read: ${outsidePaths(loads)}`, `read or remove it, then ${build}`)
  }
  if (ticked) {
    // Nobody has built it yet, and a build skips what is ticked and says it is complete.
    return stop(
      `${ticked} task(s) of the change are ticked as done, and nobody has built it`,
      `untick them in openspec/changes/${change}/tasks.md, then ${build}`
    )
  }
  if (!answer) return stop('readiness gave no answer', `run interlock ready ${change}, then ${build}`)

  if (!allows) {
    if (riskOnly && answer.riskClass === 'critical') {
      return stop('the change is classified critical', `read the change, then ${build}: no flag lets a headless run build it`)
    }
    if (!riskOnly || answer.riskClass !== 'high') return stop('interlock ready does not allow it', `settle what blocks, then ${build}`)
    if (!allowHighRisk) {
      return stop('the change is classified high', `read the change, then ${build}, or pass --allow-high-risk with the intent`)
    }
  }

  if (openspec?.ok !== true) {
    if (!Array.isArray(openspec?.lines)) {
      return stop(
        `openspec validate could not be run: ${oneLine(openspec?.reason ?? 'it was not asked')}`,
        `run openspec validate ${change}, then ${build}`
      )
    }
    return stop(
      'openspec validate does not accept the change',
      `fix what it names, run /interlock:review-artifacts ${change} --since ${METRICS_DIR}/${findings.file}, then ${build}`,
      [invalidChange(openspec.lines)]
    )
  }
  if (!wide) return stop('interlock validate gave no answer', `run interlock validate ${change}, then ${build}`)
  if (wide.length) return stop('the change is over the width cap', SPLIT)

  return {
    build: true,
    change,
    banners: allows ? [] : ['HIGH RISK ALLOWED: the change is classified high and --allow-high-risk was passed']
  }
}

const SPLIT = 'split the change, then run one intent for each part'

/** The banner of a headless build: which session wrote what nobody read. */
export function headlessRunBanner(session) {
  const id = reported(session?.sessionId) ? oneLine(session.sessionId) : 'not reported'
  const cost = reported(session?.hostCostUsd) ? `${session.hostCostUsd} USD by the host's own figure` : 'cost not reported'
  return `HEADLESS RUN: nobody read this change before it was built; spec session ${id}, ${cost}`
}

const READERS = Object.freeze({
  agent: 'read by a separate reviewer',
  session: 'read by the session that wrote the change',
  external: 'read by an external reviewer'
})

/**
 * What the artifact review of this run found and who read it, or null when it
 * left no findings file: the cause says that. `gate` is the file's reading
 * (`lib/gate-reading.mjs`), `reviewer` what the gate recorded.
 */
export function reviewBanner({ file, gate, reviewer }) {
  if (!file) return null
  const by = Object.hasOwn(READERS, String(reviewer)) ? READERS[reviewer] : 'the gate recorded no reader'
  if (!gate?.counts) return `ARTIFACT REVIEW: ${by}; no verdict could be read from ${oneLine(file)}`
  const { blocker, warning, suggestion } = gate.counts
  const rejected = gate.malformed ? `, ${gate.malformed} the gate could not count` : ''
  return `ARTIFACT REVIEW: ${by}; ${blocker} blocker(s), ${warning} warning(s), ${suggestion} suggestion(s)${rejected}; ${oneLine(file)}`
}

/** The session's last line, carried onto a build: its words, which decide nothing. */
export const sessionSaidBanner = session =>
  reported(session?.lastLine) ? `SPEC SESSION SAID: ${oneLine(session.lastLine)}` : null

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

/** What is known of the session, as the lines a stop and a halt both print. */
export function sessionLines(session) {
  const lines = []
  if (reported(session?.sessionId)) lines.push(`  session: ${oneLine(session.sessionId)}`)
  if (reported(session?.lastLine)) lines.push(`  session said: ${oneLine(session.lastLine)}`)
  if (reported(session?.hostSaid)) lines.push(`  host said: ${session.hostSaid}`)
  if (session?.denied?.length) lines.push(`  tools denied: ${session.denied.join(', ')}`)
  lines.push(
    reported(session?.hostCostUsd)
      ? `  spec session cost: ${session.hostCostUsd} USD (the host's own figure)`
      : '  spec session cost: not reported by the host'
  )
  return lines
}

/**
 * The lines of a stop before code. `findings` is the path that was passed to
 * readiness, or null. `wideLines` is the `CHANGE WIDE:` lines of the change, or
 * null when `interlock validate` gave no answer. `gate` is the reading of the
 * findings file, whose blockers are named.
 */
export function stopLines(stop, { session, findings, banners, wideLines, gate = null }) {
  const lines = [`${STOP_HEADLINE} — ${stop.change ?? '(no change)'}`, `  why: ${oneLine(stop.why)}`]
  for (const b of stop.blockers) {
    lines.push(`  blocker ${oneLine(b.code)}: ${oneLine(b.message)}`)
    for (const evidence of b.evidence || []) lines.push(`      ${oneLine(evidence)}`)
  }
  for (const f of (gate?.listed || []).filter(f => f.severity !== 'warning')) {
    lines.push(`  review ${oneLine(f.severity)}: ${f.title ? oneLine(f.title) : '(no title)'}`)
  }
  const wide = wideLines || []
  for (const line of wide) lines.push(`  ${oneLine(line).trim()}`)
  if (wideLines === null && stop.change) lines.push('  width: not known, interlock validate gave no answer')
  if (stop.change) lines.push(`  change: openspec/changes/${stop.change}/`)
  if (findings) lines.push(`  findings: ${oneLine(findings)}`)
  lines.push(...sessionLines(session))
  lines.push(`  next: ${wide.length ? SPLIT : oneLine(stop.next)}`)
  if (banners.length) lines.push('', ...banners)
  return lines
}
