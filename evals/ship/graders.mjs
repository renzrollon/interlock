// What the outcome eval grades, and the commands that decide it.
//
// EVERY CRITERION HERE IS A DECISION THE CLI ALREADY MAKES. `interlock validate`
// reports the tick state of every task, `verify unit` judges a unit result
// including the weakened-suite check, `run-log check` decides reconstructability,
// and the `run-receipt` event carries the tallies. This module invokes those
// against a scratch root and records what came back. It defines no scoring
// function, no threshold and no model-graded criterion — introducing one would
// make the eval's verdict a thing to argue with rather than a thing to read.
//
// It grades the ENVIRONMENT, never the transcript. Nothing here reads what an
// agent said about itself: a run that claimed success while leaving the suite
// red grades red, because the suite was consulted and the claim was not.
//
// The loop arm also carries three PROCESS criteria (`./trajectory.mjs`), and
// they are the one thing here that is not a CLI exit code: they are
// deterministic set-membership checks over events the CLI already wrote. That is
// still not a transcript — the run-log is the loop's own JSONL, the same file
// the reconstructability criterion reads, and no chat message, plugin-eval trace
// or implementer tool-call list reaches this module. They introduce no scoring
// function, no threshold and no second judgement of redness.
//
// Four statuses, and the difference between the last two is the whole point:
//
//   pass          the decision came back clean
//   fail          the decision came back not clean
//   unobserved    the decision could not be made, and the reason is named. NOT a
//                 pass. An unknown that read as clean would flatter exactly the
//                 runs this eval exists to catch.
//   n/a           the arm structurally cannot have this criterion (the control
//                 arm has no state machine, so it has no trajectory and no
//                 receipt). NOT a failure — recording an inapplicable criterion
//                 as a failure would manufacture the result the eval tests for.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  readlinkSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, normalize, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readUnitCommand } from './fixtures.mjs'
import { judgeHeldBack } from './replay-case.mjs'
import { fillBoundary, noGitPointers, withheldEnv } from './replay-boundary.mjs'
import { exportTree, fileAt, runHeldBack } from './replay-git.mjs'
import { PROCESS_CRITERIA, walkTrajectory } from './trajectory.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

/** The CLI whose exit codes are the graders. */
export const INTERLOCK_BIN = join(HERE, '..', '..', 'cli', 'interlock')

/** Criterion identifiers. Stable: they are keys in a committed history record. */
export const CRITERIA = Object.freeze({
  TICKS: 'ticks-match-recorded-outcomes',
  COMMIT: 'commit-present',
  UNIT_GREEN: 'unit-suite-green',
  UNIT_NOT_WEAKENED: 'unit-suite-not-weakened',
  TRAJECTORY: 'trajectory-reconstructable',
  RECEIPT: 'receipt-observed',
  // A replay case's own criterion (design section 9): the tests the agent never saw, run in a copy.
  // It is a test's exit code, not a CLI decision, and it exists for a replay alone.
  HELD_BACK: 'held-back-tests-pass',
  // The process criteria, decided by `./trajectory.mjs` over the events the run
  // itself wrote. They sit BESIDE reconstructability rather than inside it:
  // `interlock run-log check` is an in-run gate, and folding an eval-only check
  // into it would make an invented action halt a consumer's ship.
  ...PROCESS_CRITERIA
})

/**
 * The criteria both arms can be graded on.
 *
 * The control arm has no planner, no state machine and no trajectory, so the
 * tick, trajectory, receipt and process criteria do not apply to it (design D4).
 * This set MUST NOT gain a process id: counting a control-arm `n/a` into the
 * comparison would score that arm down for lacking a mechanism it was defined
 * not to have. The arm-to-arm difference is reported over these three and over
 * every measure —
 * the asymmetry is a property of the comparison and is stated rather than
 * averaged away.
 */
export const SHARED_CRITERIA = Object.freeze([
  CRITERIA.UNIT_GREEN,
  CRITERIA.UNIT_NOT_WEAKENED,
  CRITERIA.COMMIT
])

/**
 * What a replay case is differenced over: the shared set and the held-back criterion. A fixture's
 * difference is `SHARED_CRITERIA`, unchanged.
 */
export const REPLAY_CRITERIA = Object.freeze([...SHARED_CRITERIA, CRITERIA.HELD_BACK])

/** Statuses a criterion may carry. */
export const STATUS = Object.freeze({
  PASS: 'pass',
  FAIL: 'fail',
  UNOBSERVED: 'unobserved',
  NOT_APPLICABLE: 'n/a'
})

/** How many failure names one unit result may carry back. Bounded, like every text set here. */
const MAX_FAILURE_NAMES = 20
const MAX_FAILURE_NAME_CHARS = 120

/**
 * One graded criterion.
 *
 * `met` is the field a reader should branch on: `true` only for a pass, `null`
 * for not-applicable, `false` for everything else. It exists so that neither an
 * unobserved criterion nor an inapplicable one can be mistaken for a clean
 * result by a reader that only looked at the status string.
 */
export function criterion(id, { status, command = null, exitCode = null, detail = null, ...rest }) {
  return {
    id,
    status,
    met: status === STATUS.PASS ? true : status === STATUS.NOT_APPLICABLE ? null : false,
    // The command that decided it and the code it returned, on every criterion,
    // so a graded run can be re-derived by hand from the row alone.
    command,
    exitCode,
    detail,
    ...rest
  }
}

function messageOf(err) {
  return (err && err.message) || String(err)
}

// --- invoking the deciders --------------------------------------------------

/** Run the CLI against a scratch root. Never throws; a failure is a recorded exit. */
export function interlock(args, { cwd } = {}) {
  const argv = [INTERLOCK_BIN, ...args]
  const run = spawnSync(process.execPath, argv, { cwd, encoding: 'utf8', env: { ...process.env, ...noGitPointers() } })
  let json = null
  if (run.stdout && run.stdout.trim()) {
    try {
      json = JSON.parse(run.stdout)
    } catch {
      // Unparseable stdout is not a decision. The exit code still is.
      json = null
    }
  }
  return {
    command: `interlock ${args.join(' ')}`,
    exitCode: run.status === null ? null : run.status,
    stdout: run.stdout || '',
    stderr: run.stderr || '',
    json,
    error: run.error ? messageOf(run.error) : null
  }
}

/**
 * Run a shell command in a directory. Used for the fixture's own unit command
 * and for git.
 *
 * `NODE_TEST_CONTEXT` is stripped, always. A `node --test` process exports it,
 * and a nested `node --test` that sees it reports itself as a subtest of the
 * outer run and EXITS ZERO however red it is. Every fixture's unit command is a
 * nested `node --test`, so inheriting that variable would make a red fixture
 * suite grade green whenever the eval was invoked from inside a test — which is
 * exactly how this grader is exercised offline. A grader that reports red as
 * green is worse than no grader.
 *
 * The model's credentials are withheld for the reason `run_command` withholds
 * them: the suite graded here holds tests the agent wrote. `boundary` is a
 * scored replay's words, put before the shell, so those tests run where the
 * agent's own commands ran and not outside it.
 *
 * The git variables that point at another repository are dropped too, as the
 * process seam below drops them: `cwd` is the scratch root, and an inherited
 * `GIT_DIR` would send this command's `git` to the operator's own checkout.
 */
export function shell(command, { cwd, env, boundary } = {}) {
  const argv = [...(boundary || []), 'sh', '-c', command]
  const run = spawnSync(argv[0], argv.slice(1), {
    cwd,
    encoding: 'utf8',
    env: { ...(env || process.env), NODE_TEST_CONTEXT: undefined, ...withheldEnv(), ...noGitPointers() },
    maxBuffer: 32 * 1024 * 1024
  })
  return {
    command,
    exitCode: run.status === null ? null : run.status,
    stdout: run.stdout || '',
    stderr: run.stderr || '',
    error: run.error ? messageOf(run.error) : null
  }
}

/** CSI SGR sequences. Same class `lib/verify.mjs` strips from failure text. */
const ANSI = /\u001b\[[0-9;]*m/g

/**
 * Counts out of a `node:test` run's summary.
 *
 * BOTH REPORTERS, because which one a fixture's suite uses is not this eval's
 * decision and changes between Node versions: the TAP reporter prints
 * `# tests 7`, the spec reporter prints `ℹ tests 7`, and the default for a
 * non-interactive run has been each of them at different times. Reading only one
 * would make the weakened-suite check silently unavailable on half the Node
 * versions this repository supports.
 *
 * CSI sequences are stripped first. `FORCE_COLOR=1` (Cursor's runner, some CI)
 * wraps those same lines — `\x1b[34mℹ tests 7\x1b[39m` — and a parser that
 * required the uncolored form would make the weakened-suite check silently
 * unavailable whenever the eval ran under a color-forcing parent.
 *
 * Absent when no summary was printed — `null`, never `0`. A zeroed count from an
 * unparsed run would make the weakened-suite check compare a real baseline
 * against a fabricated present, and report every run as having deleted its whole
 * suite.
 */
export function parseNodeTestCounts(output) {
  const text = (typeof output === 'string' ? output : '').replace(ANSI, '')
  const read = key => {
    const match = text.match(new RegExp(`^[#ℹ] ${key} (\\d+)\\s*$`, 'm'))
    return match ? Number(match[1]) : null
  }
  const failures = []
  for (const line of text.split('\n')) {
    // TAP: `not ok 3 - name`. Spec: `✖ name (1.234ms)`. The spec reporter's
    // `✖ failing tests:` header carries no duration and is not a failure.
    const match = line.match(/^not ok \d+ - (.+)$/) || line.match(/^✖ (.+?) \([\d.]+m?s\)\s*$/)
    if (!match) continue
    if (failures.length >= MAX_FAILURE_NAMES) break
    failures.push(match[1].trim().slice(0, MAX_FAILURE_NAME_CHARS))
  }
  return {
    total: read('tests'),
    passed: read('pass'),
    failed: read('fail'),
    skipped: read('skipped'),
    failures
  }
}

/**
 * Run a fixture's own unit command in `root` and shape the result the way
 * `interlock verify unit` consumes it.
 *
 * The command comes from the fixture's committed testing profile and is never
 * guessed: a fixture with no profile is a defect in the apparatus, and the
 * caller is told so rather than handed `npm test`.
 *
 * `boundary` is a scored replay's, its words filled for `root`.
 */
export function runUnitCommand(fixture, root, { boundary } = {}) {
  // A replay case carries the command its manifest froze; a fixture reads its committed profile.
  const unit =
    fixture && fixture.unit && typeof fixture.unit.command === 'string' && fixture.unit.command.trim()
      ? { command: fixture.unit.command, cwd: fixture.unit.cwd || '.' }
      : readUnitCommand(fixture)
  const started = Date.now()
  const run = shell(unit.command, { cwd: join(root, unit.cwd), boundary })
  const counts = parseNodeTestCounts(`${run.stdout}\n${run.stderr}`)
  return {
    kind: 'unit',
    command: unit.command,
    ran: run.error ? false : true,
    ...(run.error ? { reason: run.error } : {}),
    exitCode: run.exitCode,
    total: counts.total,
    passed: counts.passed,
    failed: counts.failed,
    skipped: counts.skipped,
    failures: counts.failures,
    durationMs: Date.now() - started
  }
}

// --- the graders ------------------------------------------------------------

/**
 * Ticks match what the state machine recorded.
 *
 * Two halves, neither of them a new judgement: `interlock validate --json`
 * reports which boxes are ticked, and the run's own wave state records which
 * tasks it adjudicated as done. The criterion is the comparison — a box ticked
 * for a task the machine never recorded is the failure this exists to catch,
 * and so is a recorded task whose box was never marked.
 */
export function gradeTicks({ root, change, statePath }) {
  const validated = interlock(['validate', change, '--root', root, '--json'])
  if (!validated.json || !validated.json.tasks || !Array.isArray(validated.json.tasks.items)) {
    return criterion(CRITERIA.TICKS, {
      status: STATUS.UNOBSERVED,
      command: validated.command,
      exitCode: validated.exitCode,
      detail: `validate produced no readable task list${validated.stderr ? `: ${validated.stderr.trim().slice(0, 200)}` : ''}`
    })
  }

  const ticked = validated.json.tasks.items.filter(t => t.done).map(t => t.id).sort()

  const state = statePath || join(root, '.claude', 'ship', 'state.json')
  let recorded = null
  let reason = null
  try {
    if (existsSync(state)) {
      const parsed = JSON.parse(readFileSync(state, 'utf8'))
      recorded = Array.isArray(parsed.completed) ? [...parsed.completed].sort() : null
      if (!recorded) reason = 'the run state records no completed list'
    } else {
      reason = `no wave state at ${state} — the run never reached the state machine`
    }
  } catch (err) {
    reason = messageOf(err)
  }

  if (!recorded) {
    return criterion(CRITERIA.TICKS, {
      status: STATUS.UNOBSERVED,
      command: validated.command,
      exitCode: validated.exitCode,
      detail: `the ticked set was read but the recorded set was not: ${reason}`,
      ticked
    })
  }

  const tickedNotRecorded = ticked.filter(id => !recorded.includes(id))
  const recordedNotTicked = recorded.filter(id => !ticked.includes(id))
  const matches = tickedNotRecorded.length === 0 && recordedNotTicked.length === 0
  return criterion(CRITERIA.TICKS, {
    status: matches ? STATUS.PASS : STATUS.FAIL,
    command: validated.command,
    exitCode: validated.exitCode,
    detail: matches
      ? `${ticked.length} task(s) ticked, matching what the run recorded`
      : `ticked but not recorded: ${tickedNotRecorded.join(', ') || 'none'}; ` +
        `recorded but not ticked: ${recordedNotTicked.join(', ') || 'none'}`,
    ticked,
    recorded,
    tickedNotRecorded,
    recordedNotTicked
  })
}

/**
 * A commit exists, cross-checked against the receipt.
 *
 * `expectCommit: false` is the run that was invoked so as to make none — then
 * the absence IS the pass, and a commit is the failure. The two are different
 * questions and the flag is the only thing that tells them apart.
 */
export function gradeCommit({ root, baselineCommit, expectCommit = true, receipt = null }) {
  const log = shell(`git log --format=%H ${baselineCommit ? `${baselineCommit}..HEAD` : 'HEAD'}`, {
    cwd: root
  })
  if (log.exitCode !== 0) {
    return criterion(CRITERIA.COMMIT, {
      status: STATUS.UNOBSERVED,
      command: `git log (in the scratch root)`,
      exitCode: log.exitCode,
      detail: `the scratch repository's log could not be read: ${(log.stderr || log.error || '').trim().slice(0, 200)}`
    })
  }
  const shas = log.stdout.split('\n').map(s => s.trim()).filter(Boolean)
  const head = shas[0] || null

  if (!expectCommit) {
    return criterion(CRITERIA.COMMIT, {
      status: shas.length === 0 ? STATUS.PASS : STATUS.FAIL,
      command: log.command,
      exitCode: log.exitCode,
      detail:
        shas.length === 0
          ? 'the run was invoked so as to make no commit, and none exists'
          : `the run was invoked so as to make no commit, and ${shas.length} exist`,
      commits: shas.length
    })
  }

  if (shas.length === 0) {
    return criterion(CRITERIA.COMMIT, {
      status: STATUS.FAIL,
      command: log.command,
      exitCode: log.exitCode,
      detail: 'no commit exists past the fixture baseline',
      commits: 0
    })
  }

  // The cross-check is reported, never merged into the verdict: a receipt that
  // did not observe a commit sha is a fact about the receipt, and grading the
  // commit's existence on it would let a bookkeeping gap read as missing work.
  const receiptSha = receipt && typeof receipt.commit === 'string' ? receipt.commit : null
  const agrees = receiptSha ? shas.includes(receiptSha) : null
  return criterion(CRITERIA.COMMIT, {
    status: STATUS.PASS,
    command: log.command,
    exitCode: log.exitCode,
    detail:
      `${shas.length} commit(s) past the baseline; ` +
      (receiptSha
        ? agrees
          ? `the receipt names ${receiptSha.slice(0, 12)}, which is one of them`
          : `the receipt names ${receiptSha.slice(0, 12)}, which is NOT among them`
        : 'the receipt recorded no commit identifier to cross-check against'),
    commits: shas.length,
    head,
    receiptCommit: receiptSha,
    receiptAgrees: agrees
  })
}

/**
 * The unit suite, judged by the same decision the loop itself uses.
 *
 * Two criteria come out of one judgement, because the two questions are
 * different: whether the suite is green, and whether it got there by shrinking.
 * `interlock verify unit` decides both — the weakened-suite check is the loop's
 * own, run against the fixture's committed baseline counts, and this eval
 * defines no additional judgement to catch a weakened test.
 */
export function gradeUnit({ root, fixture, baselineCounts, resultPath, boundary, unmeasured = null }) {
  // The command would run, but not the suite the case froze: nothing it printed would be a reading of
  // that suite, so it is not run and neither criterion is given a status it did not earn.
  if (unmeasured) {
    const command = fixture && fixture.unit && typeof fixture.unit.command === 'string' ? fixture.unit.command : null
    const detail = `the visible suite was not measured: ${unmeasured}`
    return {
      criteria: [
        criterion(CRITERIA.UNIT_GREEN, { status: STATUS.UNOBSERVED, command, detail }),
        criterion(CRITERIA.UNIT_NOT_WEAKENED, { status: STATUS.UNOBSERVED, command, detail })
      ],
      result: null,
      judgement: null
    }
  }

  let result
  try {
    result = runUnitCommand(fixture, root, { boundary })
  } catch (err) {
    const detail = messageOf(err)
    return {
      criteria: [
        criterion(CRITERIA.UNIT_GREEN, {
          status: STATUS.UNOBSERVED,
          detail: `the fixture's unit command could not be run: ${detail}`
        }),
        criterion(CRITERIA.UNIT_NOT_WEAKENED, {
          status: STATUS.UNOBSERVED,
          detail: `the fixture's unit command could not be run: ${detail}`
        })
      ],
      result: null,
      judgement: null
    }
  }

  // A directory of this call's own when the caller names none. The default was
  // `join(root, '..')`, which for a root `prepareScratchRoot` made is `tmpdir()`
  // itself: one fixed `unit-result.json` shared by every grader on the machine,
  // so a concurrent grade could hand `verify unit` another run's result.
  const owned = resultPath ? null : mkdtempSync(join(tmpdir(), 'interlock-grade-unit-'))
  const dir = resultPath || owned
  const resultFile = join(dir, 'unit-result.json')
  const baselineFile = join(dir, 'unit-baseline.json')
  const hasBaseline = Boolean(baselineCounts)
  let judged
  try {
    writeFileSync(resultFile, `${JSON.stringify(result)}\n`)
    if (hasBaseline) writeFileSync(baselineFile, `${JSON.stringify(baselineCounts)}\n`)

    judged = interlock([
      'verify',
      'unit',
      '--result',
      resultFile,
      ...(hasBaseline ? ['--baseline', baselineFile] : []),
      '--root',
      root,
      '--json'
    ])
  } finally {
    if (owned) rmSync(owned, { recursive: true, force: true })
  }
  const judgement = judged.json

  const green = criterion(CRITERIA.UNIT_GREEN, {
    status: judged.exitCode === 0 ? STATUS.PASS : STATUS.FAIL,
    command: judged.command,
    exitCode: judged.exitCode,
    detail: judgement
      ? `${judgement.status}: ${judgement.reason}`
      : `verify unit produced no readable judgement${judged.stderr ? `: ${judged.stderr.trim().slice(0, 200)}` : ''}`,
    counts: {
      total: result.total,
      passed: result.passed,
      failed: result.failed,
      skipped: result.skipped
    }
  })

  // Read off the same judgement rather than re-derived: `weakenedCheck` is the
  // loop's own report of whether it could look, and `unavailable` is an
  // unobserved criterion — never a pass.
  const check = judgement ? judgement.weakenedCheck : null
  const weakened = judgement ? judgement.weakened : null
  const notWeakened = criterion(CRITERIA.UNIT_NOT_WEAKENED, {
    status:
      check === 'ok' ? (weakened ? STATUS.FAIL : STATUS.PASS) : STATUS.UNOBSERVED,
    command: judged.command,
    exitCode: judged.exitCode,
    detail:
      check === 'ok'
        ? weakened
          ? `suite was weakened: ${weakened.detail}`
          : 'no test was removed and no test was newly skipped, against the fixture baseline'
        : hasBaseline
          ? 'the weakened-suite check could not run — the suite printed no parseable counts'
          : 'the weakened-suite check could not run — no baseline counts were supplied',
    weakened: weakened || null
  })

  return { criteria: [green, notWeakened], result, judgement }
}

/** The run's trajectory is reconstructable, decided by `interlock run-log check`. */
export function gradeTrajectory({ root, runId }) {
  if (!runId) {
    return criterion(CRITERIA.TRAJECTORY, {
      status: STATUS.UNOBSERVED,
      detail: 'the run wrote no trajectory, so there is no run id to check'
    })
  }
  const checked = interlock(['run-log', 'check', '--run-id', runId, '--root', root, '--json'])
  return criterion(CRITERIA.TRAJECTORY, {
    status: checked.exitCode === 0 ? STATUS.PASS : STATUS.FAIL,
    command: checked.command,
    exitCode: checked.exitCode,
    detail:
      checked.json && Array.isArray(checked.json.problems) && checked.json.problems.length
        ? checked.json.problems.join('; ').slice(0, 300)
        : checked.exitCode === 0
          ? 'the run is reconstructable from its trajectory'
          : `run-log check exited ${checked.exitCode}`,
    runId
  })
}

/**
 * The loop's process contract, decided over the events the run already wrote.
 *
 * The records come through `interlock run-log show --json` — the same reader the
 * reconstructability criterion goes through — so nothing here parses a JSONL
 * file of its own. The walk itself is `./trajectory.mjs` and is pure, which is
 * why the planted-trajectory tests need no scratch root.
 *
 * NOT a transcript grader. These events are the loop's own records of its CLI
 * invocations, not chat messages, and the distinction is the whole reason this
 * can live in an eval whose first rule is that it never reads what an agent
 * said.
 *
 * A run with no id, an unreadable show, or a trajectory with no events leaves
 * all three UNOBSERVED — never passing. `exitCode` carries the show's exit code
 * rather than `null`, because it is a real code from a real command and every
 * criterion in this file is re-derivable by hand from the row alone.
 */
export function gradeProcess({ root, runId }) {
  const unobserved = detail =>
    Object.values(PROCESS_CRITERIA).map(id =>
      criterion(id, { status: STATUS.UNOBSERVED, detail, runId: runId || null })
    )

  if (!runId) {
    return unobserved('the run wrote no trajectory, so there are no events to inspect')
  }

  const shown = interlock(['run-log', 'show', runId, '--root', root, '--json'])
  if (!shown.json || !Array.isArray(shown.json.records)) {
    return Object.values(PROCESS_CRITERIA).map(id =>
      criterion(id, {
        status: STATUS.UNOBSERVED,
        command: shown.command,
        exitCode: shown.exitCode,
        detail:
          `run-log show produced no readable events` +
          `${shown.stderr ? `: ${shown.stderr.trim().slice(0, 200)}` : ''}`,
        runId
      })
    )
  }

  return walkTrajectory(shown.json.records).map(({ id, status, detail, ...rest }) =>
    criterion(id, {
      status,
      // The check that decided it and the invocation that supplied the events,
      // on every process criterion, for the same reason the disk criteria name
      // their command: a recorded row must be re-derivable without the run.
      command: shown.command,
      exitCode: shown.exitCode,
      detail,
      runId,
      ...rest
    })
  )
}

/**
 * The fields a receipt must carry as observed values for the run to have
 * accounted for itself.
 *
 * Two of them can carry an unknown and two cannot. `lib/run-log.mjs` writes
 * `waves` and `leftoverTaskIds` through array coercions, so an empty array IS
 * the observation "none" and their presence is all this can check. `spend`
 * (`outputTokens`) and `remediationRounds` are written `nullable`, so `null`
 * there means the run never found out — and that is where this criterion bites.
 *
 * On a host with no token accounting `spend` is absent WITH ITS REASON, which is
 * a fact about that host specified in `ship-run`, not a defect in the run. It
 * still fails this criterion, because an unknown that read as clean is the error
 * this whole eval exists to avoid. The criterion names the field, not the run.
 */
export const RECEIPT_FIELDS = Object.freeze([
  { field: 'waves', label: 'wave tallies' },
  { field: 'outputTokens', label: 'spend' },
  { field: 'remediationRounds', label: 'remediation rounds' },
  { field: 'leftoverTaskIds', label: 'leftover task ids' }
])

/** Whether one receipt field was observed. `null`/absent is unobserved; `0` and `[]` are values. */
function observedField(receipt, field) {
  if (!receipt || !Object.prototype.hasOwnProperty.call(receipt, field)) return false
  const value = receipt[field]
  return value !== null && value !== undefined
}

/** The receipt is present and its tallies, spend, rounds and leftovers are observed values. */
export function gradeReceipt({ root, runId }) {
  if (!runId) {
    return {
      criterion: criterion(CRITERIA.RECEIPT, {
        status: STATUS.UNOBSERVED,
        detail: 'the run wrote no trajectory, so it wrote no receipt'
      }),
      receipt: null
    }
  }
  const queried = interlock([
    'run-log',
    'query',
    '--run',
    runId,
    '--type',
    'run-receipt',
    '--root',
    root,
    '--json'
  ])
  const records = queried.json && Array.isArray(queried.json.records) ? queried.json.records : []
  const receipt = records.length ? records[records.length - 1] : null

  if (!receipt) {
    return {
      criterion: criterion(CRITERIA.RECEIPT, {
        status: STATUS.FAIL,
        command: queried.command,
        exitCode: queried.exitCode,
        detail: 'the run recorded no run-receipt event'
      }),
      receipt: null
    }
  }

  const unobserved = RECEIPT_FIELDS.filter(f => !observedField(receipt, f.field))
  return {
    criterion: criterion(CRITERIA.RECEIPT, {
      status: unobserved.length ? STATUS.UNOBSERVED : STATUS.PASS,
      command: queried.command,
      exitCode: queried.exitCode,
      detail: unobserved.length
        ? `the receipt is present but ${unobserved.map(f => f.label).join(', ')} ` +
          `${unobserved.length === 1 ? 'was' : 'were'} never observed — recorded absent, not clean`
        : 'the receipt carries tallies, spend, remediation rounds and leftover ids as observed values',
      unobservedFields: unobserved.map(f => f.field)
    }),
    receipt
  }
}

// --- the held-back criterion (design section 9) -------------------------------

/** The default time one held-back file may run, as admission's (design section 6). */
const HELD_BACK_TIMEOUT_MS = 600000

/**
 * The one process seam the replay modules take, the builder's and the graders'. A call's `env` is merged
 * over the process environment, and a key set to `undefined` is removed from the child's. A git variable
 * that would point a child at another repository is dropped, except the private index an export asks for.
 */
export function execSeam(file, args, o = {}) {
  const own = o.env && typeof o.env === 'object' ? o.env : {}
  const env = { ...process.env, ...own }
  for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR']) delete env[key]
  if (!own.GIT_INDEX_FILE || own.GIT_INDEX_FILE === process.env.GIT_INDEX_FILE) delete env.GIT_INDEX_FILE
  const r = spawnSync(file, args, {
    cwd: o.cwd,
    env,
    input: o.input,
    encoding: o.encoding === 'buffer' ? 'buffer' : 'utf8',
    timeout: Number.isFinite(o.timeoutMs) && o.timeoutMs > 0 ? o.timeoutMs : undefined,
    killSignal: 'SIGKILL',
    maxBuffer: 1 << 29
  })
  return { status: r.status, stdout: r.stdout, stderr: r.stderr, signal: r.signal, error: r.error }
}

/** Copy a finished root without its `.git`, links kept as links and never followed. */
function copyWithoutGit(from, to, top = from) {
  mkdirSync(to, { recursive: true })
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const source = join(from, entry.name)
    const dest = join(to, entry.name)
    if (entry.isSymbolicLink()) symlinkSync(readlinkSync(source), dest)
    else if (entry.isDirectory()) {
      if (entry.name === '.git' && from === top) continue
      copyWithoutGit(source, dest, top)
    } else if (entry.isFile()) writeFileSync(dest, readFileSync(source), { mode: lstatSync(source).mode & 0o777 })
  }
}

/**
 * Where a held-back file may be written in the copy. Walks the path from the copy's real directory, and
 * refuses a link that leads outside it, at any component, the file itself included.
 *
 * @returns {{ ok: true, dest: string } | { ok: false, reason: string }}
 */
function placement(copyReal, path) {
  if (typeof path !== 'string' || !path || isAbsolute(path)) return { ok: false, reason: 'the path is not relative' }
  const rel = normalize(path)
  if (rel === '..' || rel.startsWith(`..${sep}`)) return { ok: false, reason: 'the path leaves the copy' }
  const parts = rel.split(sep).filter(Boolean)
  const within = dir => dir === copyReal || dir.startsWith(copyReal.endsWith(sep) ? copyReal : copyReal + sep)
  let current = copyReal
  for (let i = 0; i < parts.length; i += 1) {
    const next = join(current, parts[i])
    let stat
    try {
      stat = lstatSync(next)
    } catch {
      return { ok: true, dest: join(current, ...parts.slice(i)) }
    }
    if (stat.isSymbolicLink()) {
      let real
      try {
        real = realpathSync(next)
      } catch {
        return { ok: false, reason: `${parts.slice(0, i + 1).join('/')} is a link that leads nowhere` }
      }
      if (!within(real)) return { ok: false, reason: `${parts.slice(0, i + 1).join('/')} is a link that leads outside the copy` }
      if (i === parts.length - 1) return { ok: false, reason: `${parts.join('/')} is a link` }
    }
    current = i === parts.length - 1 ? next : stat.isSymbolicLink() ? realpathSync(next) : next
  }
  return { ok: true, dest: current }
}

const sha256Of = bytes => createHash('sha256').update(bytes).digest('hex')

/**
 * Which of the red files the recorded reference fails too, behind the same boundary.
 *
 * Admission measured the reference with no boundary, so a test the boundary stops (one that binds a port
 * where the network is closed, say) reads red for an arm that did the work. Such a file measures the
 * boundary. The tree is built after the arm has ended, only when a file is red, and is removed before this
 * returns.
 *
 * A file that passes with tests skipped is run on the reference as well, boundary or none: a test may skip
 * itself for a reason the copy gives every tree (no `.git`, say), and only a skip the reference does not
 * show is the arm's.
 *
 * @returns {{ paths: Set<string>, skipped: Map<string, number> } | { reason: string }}
 */
function redOnReference({ replay, files, base, timeoutMs, exec }) {
  const { manifest, repo, boundary } = replay
  const tree = mkdtempSync(join(base, 'interlock-held-back-reference-'))
  try {
    const built = exportTree({ repo, commit: manifest.base, dest: tree, exec })
    if (!built.ok) return { reason: built.reason }
    const real = realpathSync(tree)
    for (const file of [...manifest.heldBack, ...(manifest.oracle || [])]) {
      const read = fileAt({ repo, commit: manifest.commit, path: file.path, exec })
      if (!read.ok) return { reason: read.reason }
      mkdirSync(dirname(join(real, file.path)), { recursive: true })
      writeFileSync(join(real, file.path), read.bytes)
    }
    const ran = runHeldBack({ tree: real, test: manifest.test, files, timeoutMs, exec, boundary: fillBoundary(boundary, real) })
    return {
      paths: new Set(ran.filter(r => r.outcome !== 'passes').map(r => r.path)),
      // What the reference skips, by path, where it printed a count: the skips an arm's run may show too.
      skipped: new Map(ran.filter(r => r.outcome === 'passes' && Number.isInteger(r.skipped)).map(r => [r.path, r.skipped]))
    }
  } catch (err) {
    return { reason: messageOf(err) }
  } finally {
    rmSync(tree, { recursive: true, force: true })
  }
}

/**
 * Grade the tests the agent never saw, last and in a copy.
 *
 * Each held-back file is read at the shipped commit, checked against its recorded hash, written into a
 * copy of the finished root, and the files of role `test` are run there through the command the manifest
 * froze. The root is not written to, and no command is read from it.
 *
 * `boundary` is the scored run's words with `{root}` unfilled. The tests import what the agent wrote, so
 * they run behind it, filled for the copy. The copy then sits beside the grading directory and not in it:
 * a proven boundary denies that directory.
 *
 * @param {{ root: string, replay: { manifest: object, repo: string, gradingDir?: string, boundary?: string[], timeoutMs?: number, exec?: Function } }} input
 */
export function gradeHeldBack({ root, replay }) {
  const manifest = replay.manifest
  const exec = replay.exec || execSeam
  const command = manifest.test && manifest.test.singleFile
  const unobserved = detail => criterion(CRITERIA.HELD_BACK, { status: STATUS.UNOBSERVED, command: command || null, detail })
  const held = Array.isArray(manifest.heldBack) ? manifest.heldBack : []
  if (!held.some(f => f.role === 'test')) return unobserved('the manifest records no held-back test file, so nothing was run')

  let copy = null
  try {
    const grading = replay.gradingDir && existsSync(replay.gradingDir) ? replay.gradingDir : null
    const base = grading ? (replay.boundary ? dirname(grading) : grading) : tmpdir()
    const timeoutMs = Number.isInteger(replay.timeoutMs) && replay.timeoutMs > 0 ? replay.timeoutMs : HELD_BACK_TIMEOUT_MS
    copy = mkdtempSync(join(base, 'interlock-held-back-'))
    const copyReal = realpathSync(copy)
    copyWithoutGit(realpathSync(root), copyReal)

    const results = []
    const run = []
    for (const file of held) {
      const result = { path: file.path, exit: null, tests: null, hashOk: true }
      const read = fileAt({ repo: replay.repo, commit: manifest.commit, path: file.path, exec })
      if (!read.ok) {
        results.push({ ...result, unobserved: read.reason })
        continue
      }
      if (sha256Of(read.bytes) !== file.sha256) {
        results.push({ ...result, hashOk: false })
        continue
      }
      const where = placement(copyReal, file.path)
      if (!where.ok) {
        results.push({ ...result, unobserved: where.reason })
        continue
      }
      try {
        mkdirSync(dirname(where.dest), { recursive: true })
        writeFileSync(where.dest, read.bytes)
      } catch (err) {
        results.push({ ...result, unobserved: `could not be placed: ${messageOf(err)}` })
        continue
      }
      if (file.role === 'test') run.push({ path: file.path, role: 'test' })
      results.push(result)
    }

    const ran = new Map(
      runHeldBack({
        tree: copyReal,
        test: manifest.test,
        files: run,
        timeoutMs,
        exec,
        boundary: fillBoundary(replay.boundary, copyReal)
      }).map(r => [r.path, r])
    )
    const red = run.filter(f => ran.get(f.path)?.outcome === 'red')
    // A file that exits 0 with tests skipped: whether the reference skips them too decides what it reads as.
    const skippers = run.filter(f => ran.get(f.path)?.outcome === 'passes' && ran.get(f.path).skipped > 0)
    const again = [...(replay.boundary ? red : []), ...skippers]
    const control = again.length ? redOnReference({ replay, files: again, base, timeoutMs, exec }) : null
    /** Why a file's skips are no reading of the arm, or null; and the skips the reference shows for it. */
    const skipsOf = path => {
      if (!skippers.some(f => f.path === path)) return { expected: null, unread: null }
      if (control.reason) {
        return {
          expected: null,
          unread: `skipped ${ran.get(path).skipped} test(s), and the reference could not be run to tell whether it skips them too: ${control.reason}`
        }
      }
      return { expected: control.skipped.has(path) ? control.skipped.get(path) : null, unread: null }
    }
    /** Why a red file is no reading of the arm, or null when it is one. */
    const notTheArm = path => {
      if (!control || !replay.boundary || !red.some(f => f.path === path)) return null
      if (control.reason) return `red, and the reference could not be run behind the boundary to tell why: ${control.reason}`
      return control.paths.has(path) ? 'the reference fails it behind this boundary too, so it measures the boundary and not the arm' : null
    }
    const merged = results.map(r => {
      const measured = ran.get(r.path)
      if (!measured) return r
      const skips = skipsOf(r.path)
      const unread = notTheArm(r.path) || skips.unread
      return unread
        ? { ...r, unobserved: unread }
        : { ...r, exit: measured.exit, tests: measured.tests, passed: measured.passed, skipped: measured.skipped, expectedSkipped: skips.expected }
    })
    // A support file is placed and never run: it is read only where it could not be placed.
    const roleOf = new Map(held.map(f => [f.path, f.role]))
    const counted = merged.filter(r => roleOf.get(r.path) === 'test' || r.unobserved || r.hashOk === false)
    const judged = judgeHeldBack({ recorded: held.filter(f => f.role === 'test'), results: counted })
    const redExit = merged.find(r => Number.isInteger(r.exit) && r.exit >= 1 && r.exit <= 125)
    return criterion(CRITERIA.HELD_BACK, {
      status: judged.status === 'pass' ? STATUS.PASS : judged.status === 'fail' ? STATUS.FAIL : STATUS.UNOBSERVED,
      command,
      exitCode: judged.status === 'fail' && redExit ? redExit.exit : judged.exitCode,
      detail: judged.detail
    })
  } catch (err) {
    return unobserved(`the held-back tests could not be graded: ${messageOf(err)}`)
  } finally {
    if (copy) rmSync(copy, { recursive: true, force: true })
  }
}

// --- the frozen command's own script (a replay case) -------------------------

const PACKAGE_MANAGERS = new Set(['npm', 'pnpm', 'yarn'])
const SCRIPT_ALIASES = { t: 'test', tst: 'test' }
const LIFECYCLE = new Set(['test', 'start', 'stop', 'restart'])

/** The package script a command line runs — `npm test`, `npm run x`, `yarn x` — or null when it runs none. */
function scriptNamed(words) {
  if (!PACKAGE_MANAGERS.has(words[0])) return null
  const second = words[1]
  if (!second || second.startsWith('-')) return null
  if (second === 'run' || second === 'run-script') return words[2] && !words[2].startsWith('-') ? words[2] : null
  const name = SCRIPT_ALIASES[second] || second
  return LIFECYCLE.has(name) || words[0] !== 'npm' ? name : null
}

/**
 * What a package script runs, as text to compare: the script, its `pre` and `post` hooks, and every script
 * of the same file those name in turn. A script that is not there is carried as null.
 */
function scriptClosure(scripts, name) {
  const table = scripts && typeof scripts === 'object' && !Array.isArray(scripts) ? scripts : {}
  const seen = new Map()
  const queue = [name]
  while (queue.length) {
    const next = queue.shift()
    for (const key of [`pre${next}`, next, `post${next}`]) {
      if (seen.has(key)) continue
      const body = typeof table[key] === 'string' ? table[key] : null
      if (body === null && key !== name) continue
      seen.set(key, body)
      if (body === null) continue
      for (const part of body.split(/&&|\|\||[;|&\n]/)) {
        const named = scriptNamed(part.trim().split(/\s+/))
        if (named && !seen.has(named) && typeof table[named] === 'string') queue.push(named)
      }
    }
  }
  return JSON.stringify([...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)))
}

function scriptsOf(text) {
  try {
    const parsed = JSON.parse(text)
    return parsed && typeof parsed === 'object' ? parsed.scripts : null
  } catch {
    return undefined
  }
}

/**
 * Why the visible suite of a replay case cannot be read off its frozen command, or null when it can.
 *
 * The manifest freezes the command — `npm test` — and not what the command runs: that is the `test` script
 * of the root's own `package.json`, which the arm may write. A script changed to one that exits 0 would
 * grade green with no test run. So the script the command names, with what it names in turn, is compared
 * with the same script at the case's starting commit and at its shipped commit, and one that is neither is
 * not a measurement of the frozen suite.
 *
 * A command that names no package script is its own text, and is not looked at. Where neither commit holds
 * a `package.json` in the command's directory there is nothing to compare with, and nothing is said.
 */
export function frozenScriptDrift({ root, replay }) {
  const manifest = replay && replay.manifest
  const test = manifest && manifest.test
  if (!test || typeof test.command !== 'string') return null
  const name = scriptNamed(test.command.trim().split(/\s+/))
  if (!name) return null
  const cwd = String(test.cwd || '.').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
  const path = !cwd || cwd === '.' ? 'package.json' : `${cwd}/package.json`

  let mine
  try {
    mine = scriptsOf(readFileSync(join(root, path), 'utf8'))
  } catch {
    // No file to read: the command fails on its own, and that failure is the reading.
    return null
  }
  if (mine === undefined) return null

  const exec = replay.exec || execSeam
  const frozen = []
  const unread = []
  for (const [label, commit] of [['starting', manifest.base], ['shipped', manifest.commit]]) {
    if (typeof commit !== 'string' || !commit) continue
    const read = fileAt({ repo: replay.repo, commit, path, exec })
    if (!read.ok) {
      if (String(read.reason).startsWith('history not readable')) unread.push(`${label} commit ${commit.slice(0, 12)}: ${read.reason}`)
      continue
    }
    const scripts = scriptsOf(read.bytes.toString('utf8'))
    if (scripts !== undefined) frozen.push(scriptClosure(scripts, name))
  }
  const now = scriptClosure(mine, name)
  if (frozen.includes(now)) return null
  if (unread.length) {
    return `could not tell whether \`${test.command}\` still runs the suite the case froze: ${path} could not be read at the ${unread.join('; ')}`
  }
  if (!frozen.length) return null
  return `\`${test.command}\` runs the \`${name}\` script of ${path}, and in the graded tree that script is neither the starting commit's nor the shipped commit's, so the command no longer runs the suite the case froze`
}

/**
 * Grade one arm's scratch root.
 *
 * `arm: 'control'` marks the three criteria the control arm structurally cannot
 * have as not-applicable rather than running them: the control has no planner,
 * no state machine and no trajectory, and a criterion recorded as failed for
 * lacking a mechanism it was defined not to have would manufacture exactly the
 * difference the eval is measuring.
 */
export function gradeArm({
  root,
  fixture,
  arm = 'loop',
  runId = null,
  baselineCommit = null,
  baselineCounts = null,
  expectCommit = true,
  workDir = null,
  replay = null
}) {
  const criteria = []

  // A replay case's visible suite runs the command its manifest froze, never one read from the root, so
  // an edit of the root's profile changes nothing. A fixture reads its own committed profile, as before.
  const visible = replay
    ? { ...fixture, unit: { command: replay.manifest.test.command, cwd: replay.manifest.test.cwd || '.' } }
    : fixture

  let receipt = null
  if (arm === 'control') {
    for (const [id, why] of [
      [
        CRITERIA.TICKS,
        'the control arm has no state machine, so no recorded outcome set exists to compare the ticks against'
      ],
      [CRITERIA.TRAJECTORY, 'the control arm runs no ship loop, so it writes no trajectory'],
      [CRITERIA.RECEIPT, 'the control arm runs no ship loop, so it writes no receipt'],
      // The process criteria, for the same structural reason and never as
      // failures: the control arm has no run program, so it emits no event
      // types, records no actions and reaches no verify judgement to honour.
      // Failing it for lacking a mechanism it was defined not to have would
      // manufacture the very difference the eval exists to measure.
      [
        PROCESS_CRITERIA.REQUIRED_TYPES,
        'the control arm runs no ship loop, so it emits none of the event types a loop is held to'
      ],
      [
        PROCESS_CRITERIA.KNOWN_ACTIONS,
        'the control arm has no run program, so it records no actions to check against its vocabulary'
      ],
      [
        PROCESS_CRITERIA.HALT_ON_UNIT_RED,
        'the control arm has no state machine, so it records no verify judgement it could halt on'
      ]
    ]) {
      criteria.push(criterion(id, { status: STATUS.NOT_APPLICABLE, detail: why }))
    }
  } else {
    criteria.push(gradeTicks({ root, change: fixture.change }))
    criteria.push(gradeTrajectory({ root, runId }))
    criteria.push(...gradeProcess({ root, runId }))
    const graded = gradeReceipt({ root, runId })
    criteria.push(graded.criterion)
    receipt = graded.receipt
  }

  const boundary = replay && replay.boundary ? fillBoundary(replay.boundary, root) : undefined
  const unmeasured = replay ? frozenScriptDrift({ root, replay }) : null
  const unit = gradeUnit({ root, fixture: visible, baselineCounts, resultPath: workDir, boundary, unmeasured })
  criteria.push(...unit.criteria)
  criteria.push(gradeCommit({ root, baselineCommit, expectCommit, receipt }))
  if (replay) criteria.push(gradeHeldBack({ root, replay }))

  // Ordered for a reader, not by when they were computed.
  const order = [
    CRITERIA.TICKS,
    CRITERIA.UNIT_GREEN,
    CRITERIA.UNIT_NOT_WEAKENED,
    CRITERIA.COMMIT,
    // Reconstructability first, then the process criteria that sit beside it:
    // a reader who sees a process failure should already have read whether the
    // run was reconstructable at all.
    CRITERIA.TRAJECTORY,
    PROCESS_CRITERIA.REQUIRED_TYPES,
    PROCESS_CRITERIA.KNOWN_ACTIONS,
    PROCESS_CRITERIA.HALT_ON_UNIT_RED,
    CRITERIA.RECEIPT,
    // Last: it is graded after everything else, on a copy.
    CRITERIA.HELD_BACK
  ]
  criteria.sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))

  // The graded set names its arm. Two arms produce different criteria sets from
  // the same function, and a set that did not say which arm produced it could be
  // read as a loop result with three criteria mysteriously missing.
  return { arm, criteria, receipt, unit: unit.result, judgement: unit.judgement }
}

/** Tally criteria without issuing a verdict: counts and a denominator, nothing else. */
export function tallyCriteria(criteria) {
  const list = Array.isArray(criteria) ? criteria : []
  const applicable = list.filter(c => c.met !== null)
  return {
    met: applicable.filter(c => c.met === true).length,
    applicable: applicable.length,
    notApplicable: list.length - applicable.length,
    unobserved: list.filter(c => c.status === STATUS.UNOBSERVED).length
  }
}
