#!/usr/bin/env node
// The outcome eval's runner.
//
// It copies a fixture to a scratch root outside this repository, runs the real
// ship loop there against a real model, and then grades what is on disk using
// only decisions the CLI already makes. It grades an OUTCOME — files, ticks, a
// commit, a green suite — which is the thing no eval in this repository graded
// before it. Nothing here reads a transcript, and nothing here defines a new
// judgement.
//
// It draws no conclusion. One run per fixture per arm is a weak signal by
// construction: the row is the deliverable and the committed history is the
// answer. Nothing gates on a result, so a noisy row costs nothing but its price.
//
// The isolation rule is structural rather than a convention (design D3). Every
// run copies a fixture into a fresh directory under the system temporary
// directory and hands that to the loop as `--root`. All run state — the ship
// work directory, the trajectory, the learning corpus, the git repository the
// commit lands in — lives there, and nothing is copied back. The runner REFUSES
// a root inside this repository rather than trusting itself to have passed the
// right one, because this repository's corpora were purged once already after
// exactly that kind of pollution, and a record written by a fixture run is
// indistinguishable from a record written by a real one.

import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { applyStartingState, readFixture, readFixtures, listFixtureIds } from './fixtures.mjs'
import { AGENT_IDENTITY } from './agent/main.mjs'
import { DEFAULT_MODEL, MODEL_ENV } from './agent/model.mjs'
import {
  CRITERIA,
  REPLAY_CRITERIA,
  SHARED_CRITERIA,
  execSeam,
  gradeArm,
  interlock,
  runUnitCommand,
  tallyCriteria
} from './graders.mjs'
import { isCaseId, rowIdentity, validateManifest } from './replay-case.mjs'
import { fillBoundary, noGitPointers, packageHolds, proveBoundary as proveBoundaryReal, readBoundary } from './replay-boundary.mjs'
import { agentRoot, fileAt } from './replay-git.mjs'
import {
  HOST_ID,
  agentsSpawnedIn,
  priceUsage,
  readAgentUsage,
  runControlArm,
  runLoopArm
} from './arms.mjs'
import { appendShipOutcome } from '../../lib/eval-history.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

/** The repository that carries the fixtures — the one a run must never touch. */
export const REPO_ROOT = resolve(HERE, '..', '..')

/** The committed agent, used unless the operator names another. */
export const COMMITTED_AGENT_PATH = join(HERE, 'agent', 'main.mjs')

/** Where the ACP host reads an operator-supplied agent command. */
export const ACP_COMMAND_ENV = 'INTERLOCK_ACP_COMMAND'

/**
 * Resolve a path to its real form where it exists, and to its nearest existing
 * ancestor's real form where it does not — so a root that has yet to be created
 * is still judged by where it would land.
 */
function realish(path) {
  let current = resolve(path)
  const seen = new Set()
  while (!existsSync(current) && !seen.has(current)) {
    seen.add(current)
    const parent = dirname(current)
    if (parent === current) return current
    current = parent
  }
  return existsSync(current) ? realpathSync(current) : current
}

/**
 * Refuse a scratch root that resolves inside the repository under test.
 *
 * Returns the resolved root on success; throws with the reason otherwise.
 * Stated, never silent: the caller prints the reason and records no result,
 * because a run that polluted the corpora would be worse than one that never
 * happened.
 *
 * @param {string} root
 * @param {string} [repoRoot]
 * @returns {string}
 */
export function assertScratchRootOutsideRepo(root, repoRoot = REPO_ROOT) {
  if (typeof root !== 'string' || !root.trim()) {
    throw new Error('a scratch root is required')
  }
  const resolved = realish(root)
  const repo = realish(repoRoot)
  if (resolved === repo || resolved.startsWith(repo + sep)) {
    throw new Error(
      `refusing to run a fixture against ${resolved}: it resolves inside ${repo}, the repository ` +
        `under test. Every artefact a run produces — run state, trajectories, outcome records, ` +
        `work files, commits — would land in this repository's own corpora, where a fixture's ` +
        `record is indistinguishable from a real run's. Pass a root under the system temporary ` +
        `directory instead.`
    )
  }
  return resolved
}

/**
 * Which agent drives the run, and where it came from.
 *
 * The committed agent is the default because it is the only one the repository
 * can test, install in a zero-dependency CI job, and version-key a result
 * against. `INTERLOCK_ACP_COMMAND` is honoured when set, because the host
 * already reads that variable and an operator who set it meant it — but the
 * choice is recorded either way, so a row produced by an unpinned external
 * agent can never be compared against one produced by the committed agent
 * without a reader seeing the difference.
 *
 * @param {object} [env]
 * @returns {{ command: string, source: 'operator'|'committed', identity: string }}
 */
export function selectAgent(env = process.env) {
  const override = env[ACP_COMMAND_ENV]
  if (typeof override === 'string' && override.trim()) {
    return {
      command: override.trim(),
      source: 'operator',
      // An external command is not version-keyed: the repository cannot know
      // what it is. Recording the command string is the most that can honestly
      // be said about it, and it is deliberately not dressed up as an identity
      // the way the committed agent's is.
      identity: `operator-supplied:${override.trim()}`
    }
  }
  return {
    command: `${process.execPath} ${COMMITTED_AGENT_PATH}`,
    source: 'committed',
    identity: AGENT_IDENTITY
  }
}

/**
 * Run a command, returning its result. Never throws for a non-zero exit. An inherited git variable that
 * points at another repository is dropped, so `git init` and the commit land in `cwd` and nowhere else.
 */
function run(command, args, opts = {}) {
  return spawnSync(command, args, { encoding: 'utf8', ...opts, env: { ...(opts.env || process.env), ...noGitPointers() } })
}

/**
 * Copy a fixture into a fresh scratch root and initialize a repository there.
 *
 * The repository matters: the loop's commit step needs somewhere to commit, and
 * the graders read the scratch repository's log. Committing the starting state
 * is what makes the diff a run produces legible — and what gives the unit
 * grader a committed baseline to check a weakened suite against.
 *
 * @param {{ id: string, startDir: string }} fixture
 * @param {object} [options]
 * @param {string} [options.tmpBase] where the scratch root is created
 * @param {string} [options.repoRoot]
 * @returns {{ root: string, commit: string }}
 */
export function prepareScratchRoot(fixture, { tmpBase = tmpdir(), repoRoot = REPO_ROOT } = {}) {
  // Checked before the directory is made, and again after: the first catches an
  // operator pointing `--tmp-base` at the repository, the second catches a
  // symlink that made a safe-looking base land inside it anyway.
  assertScratchRootOutsideRepo(tmpBase, repoRoot)
  const root = mkdtempSync(join(realish(tmpBase), `interlock-eval-${fixture.id}-`))
  try {
    assertScratchRootOutsideRepo(root, repoRoot)
    applyStartingState(fixture, root)

    const git = (...args) => run('git', args, { cwd: root })
    const init = git('-c', 'init.defaultBranch=main', 'init', '-q')
    if (init.status !== 0) {
      throw new Error(`git init failed in the scratch root: ${init.stderr || init.error}`)
    }
    git('add', '-A')
    const committed = git(
      '-c',
      'user.name=Interlock Outcome Eval',
      '-c',
      'user.email=eval@interlock.invalid',
      'commit',
      '-q',
      '-m',
      `fixture ${fixture.id}: starting state`
    )
    if (committed.status !== 0) {
      throw new Error(`git commit failed in the scratch root: ${committed.stderr || committed.error}`)
    }
    const head = git('rev-parse', 'HEAD')
    return { root, commit: head.stdout.trim() }
  } catch (err) {
    rmSync(root, { recursive: true, force: true })
    throw err
  }
}

/** Remove a scratch root. Safe to call twice. */
export function removeScratchRoot(root) {
  if (!root) return
  rmSync(root, { recursive: true, force: true })
}

// --- what the run is measured against ---------------------------------------

/**
 * The published ceiling and price table, read from `interlock limits --json`.
 *
 * Read from the CLI rather than imported, deliberately: the scheduled job reads
 * the same field the same way, and a runner that imported the module while the
 * job parsed the CLI would be two readers of one number that could come apart
 * (design D6). The number appears in neither this file nor the workflow.
 */
export function readPublishedLimits() {
  const limits = interlock(['limits', '--json'])
  const evals = limits.json && limits.json.evals ? limits.json.evals : null
  const prices = limits.json && limits.json.prices ? limits.json.prices : null
  if (!evals || !Number.isFinite(Number(evals.shipEvalCostUsd))) {
    return {
      ceilingUsd: null,
      prices,
      reason:
        'interlock limits --json reported no evals.shipEvalCostUsd — the sweep runs unbounded ' +
        'rather than under a ceiling this file invented'
    }
  }
  return { ceilingUsd: Number(evals.shipEvalCostUsd), prices, reason: null }
}

/** The version under test, read from the package the plugin ships as. */
export function versionUnderTest(repoRoot = REPO_ROOT) {
  try {
    return JSON.parse(readFileSync(join(repoRoot, 'package.json'), 'utf8')).version || 'unknown'
  } catch {
    return 'unknown'
  }
}

/**
 * Which model a row should name.
 *
 * An operator-supplied agent chooses its own model and cannot be asked which; a
 * row that named this repository's default anyway would be a claim the eval
 * never observed, and would pair in a comparison with rows that mean something
 * else.
 */
export function modelUnderTest(agent, env = process.env) {
  if (agent.source !== 'committed') {
    return 'unknown (an operator-supplied agent chooses its own model)'
  }
  return env[MODEL_ENV] || DEFAULT_MODEL
}

/**
 * Can this eval produce a signal at all?
 *
 * A run that could not happen and a run that went badly are different outcomes,
 * and only one of them is a measurement. Checked before anything is spent.
 */
export function preflight(agent, { env = process.env } = {}) {
  if (agent.source === 'committed') {
    if (!existsSync(COMMITTED_AGENT_PATH)) {
      return { ok: false, reason: `the committed eval agent is missing at ${COMMITTED_AGENT_PATH}` }
    }
    if (!env.ANTHROPIC_API_KEY) {
      return {
        ok: false,
        reason:
          'no model credential is available (ANTHROPIC_API_KEY is unset), so the eval agent cannot ' +
          'reach a model'
      }
    }
  }
  return { ok: true, reason: null }
}

/**
 * A fixture's own solvability check, run offline before anything is spent.
 *
 * `npm test` proves every fixture solvable by applying its reference
 * implementation; this is the cheap half of that, repeated here so a rotted
 * fixture is reported as no signal rather than spending money to produce what
 * would read as a loop failure.
 */
export function checkFixtureSolvable(fixture, root) {
  const validated = interlock(['validate', fixture.change, '--root', root, '--json'])
  const report = validated.json
  if (!report || report.ready !== true) {
    return {
      ok: false,
      reason:
        `${fixture.id}: interlock validate does not report ${fixture.change} implementable ` +
        `(${report && Array.isArray(report.problems) ? report.problems.join('; ') : 'no readable report'})`,
      baselineCounts: null
    }
  }
  const before = runUnitCommand(fixture, root)
  if (before.exitCode === 0) {
    return {
      ok: false,
      reason:
        `${fixture.id}: the starting suite is already green, so a run that changed nothing would ` +
        `grade as a success`,
      baselineCounts: null
    }
  }
  // The committed baseline the weakened-suite check is measured against: the
  // counts the fixture's own suite reports before anything has touched it.
  return {
    ok: true,
    reason: null,
    baselineCounts: {
      kind: 'unit',
      command: before.command,
      exitCode: before.exitCode,
      total: before.total,
      passed: before.passed,
      failed: before.failed,
      skipped: before.skipped
    }
  }
}

// --- one arm, end to end -----------------------------------------------------

/**
 * The measures block.
 *
 * Every figure is a value-with-reason pair, and an unmeasured one is recorded
 * absent WITH THAT REASON rather than as zero. The two token fields stay
 * separate: `receiptOutputTokens` is the loop's own accounting (absent on this
 * host, by the host's own written refusal to estimate), `agentOutputTokens` is
 * what the eval's agent read off its own API responses. Nothing here
 * reconstructs a figure by arithmetic over agent counts or any other proxy.
 */
export function measuresFor({ armResult, receipt, usage, priced }) {
  const receiptTokens =
    receipt && receipt.outputTokens !== null && receipt.outputTokens !== undefined
      ? { value: receipt.outputTokens, reason: null }
      : {
          value: null,
          reason: receipt
            ? 'the host running the loop has no token accounting and refuses to estimate one'
            : 'the run wrote no receipt'
        }

  return {
    agentsSpawned: armResult.agentsSpawned || { value: null, reason: 'no agent count was recorded' },
    wallClockMs: { value: armResult.wallClockMs, reason: null },
    remediationRounds:
      receipt && receipt.remediationRounds !== null && receipt.remediationRounds !== undefined
        ? { value: receipt.remediationRounds, reason: null }
        : {
            value: null,
            reason: receipt
              ? 'the receipt did not observe a remediation count'
              : 'the run wrote no receipt, and this arm has no other record of a remediation round'
          },
    agentInputTokens:
      usage.inputTokens === null
        ? { value: null, reason: usage.reason }
        : { value: usage.inputTokens, reason: null },
    agentOutputTokens:
      usage.outputTokens === null
        ? { value: null, reason: usage.reason }
        : { value: usage.outputTokens, reason: null },
    receiptOutputTokens: receiptTokens,
    spendUsd: priced.usd === null ? { value: null, reason: priced.reason } : { value: priced.usd, reason: null }
  }
}

/**
 * Prepare, run and grade one arm of one fixture.
 *
 * Returns either a graded result or a no-signal one. A no-signal result records
 * no criteria and writes no history row: an eval that could not run has not
 * measured a regression, and recording one would be the loudest possible lie
 * this apparatus can tell.
 */
export async function runArm({
  fixture,
  replay,
  arm,
  agent,
  model,
  prices,
  tmpBase,
  keep,
  env = process.env,
  timeoutMs,
  onLog = () => {},
  boundary = null,
  proveBoundary = proveBoundaryReal,
  armFns = {}
}) {
  if (replay) {
    return runReplayArm({
      replay,
      arm,
      agent,
      model,
      prices,
      tmpBase,
      keep,
      env,
      timeoutMs,
      onLog,
      boundary,
      proveBoundary,
      armFns
    })
  }
  const runLoop = armFns.loop || runLoopArm
  const runControl = armFns.control || runControlArm
  const usageBase = mkdtempSync(join(realish(tmpBase || tmpdir()), `interlock-eval-usage-`))
  const usageFile = join(usageBase, 'usage.jsonl')
  let prepared = null

  try {
    prepared = prepareScratchRoot(fixture, { tmpBase })
    const { root, commit } = prepared

    const solvable = checkFixtureSolvable(fixture, root)
    if (!solvable.ok) {
      return { fixture: fixture.id, arm, signal: 'none', reason: solvable.reason, root: keep ? root : null }
    }

    onLog(`  ${fixture.id} / ${arm}: running against ${root}`)
    const armResult =
      arm === 'control'
        ? await runControl({ fixture, root, agent, usageFile, env, timeoutMs, onLog })
        : await runLoop({ fixture, root, agent, usageFile, env, timeoutMs })

    // The usage object goes to the pricer exactly as `readAgentUsage` summed it
    // — cache reads and the tier-keyed write record included — and the model
    // string exactly as recorded. No second conversion here: `priceUsage` is the
    // one place tokens become dollars, and a usage missing a cache count comes
    // back unpriced with its reason rather than priced on input and output alone.
    const usage = readAgentUsage(usageFile)
    const priced = priceUsage(usage, model, prices)
    // An off-rate arm stays unpriced. Its standard-rate floor rides along for
    // the sweep's ceiling only, and `sweepArms` takes it off before the result
    // is kept, so no output shows it as the arm's spend.
    const floor = typeof priced.floorUsd === 'number' ? { spendFloorUsd: priced.floorUsd } : {}

    // No signal, decided after the fact and only where it is honestly the
    // apparatus: the arm could not reach an agent at all, or the eval's own
    // agent recorded no model request. Either way nothing about the loop was
    // observed, so nothing about the loop is recorded.
    if (!armResult.ran) {
      return {
        fixture: fixture.id,
        arm,
        signal: 'none',
        reason: armResult.reason || 'the arm did not run',
        spendUsd: priced.usd,
        ...floor,
        root: keep ? root : null
      }
    }
    if (agent.source === 'committed' && usage.requests === null) {
      return {
        fixture: fixture.id,
        arm,
        signal: 'none',
        reason:
          `the eval's agent recorded no model request (${usage.reason}) — the model was never ` +
          `reached, so nothing about the loop was measured`,
        spendUsd: priced.usd,
        ...floor,
        root: keep ? root : null
      }
    }

    const graded = gradeArm({
      root,
      fixture,
      arm,
      runId: armResult.runId,
      baselineCommit: commit,
      baselineCounts: solvable.baselineCounts,
      expectCommit: true,
      workDir: usageBase
    })

    return {
      fixture: fixture.id,
      arm,
      signal: 'graded',
      reason: null,
      command: armResult.command,
      exitCode: armResult.exitCode,
      runId: armResult.runId,
      criteria: graded.criteria,
      tally: tallyCriteria(graded.criteria),
      measures: measuresFor({ armResult, receipt: graded.receipt, usage, priced }),
      spendUsd: priced.usd,
      ...floor,
      root: keep ? root : null
    }
  } catch (err) {
    return {
      fixture: fixture.id,
      arm,
      signal: 'none',
      reason: `the arm could not be prepared or graded: ${(err && err.message) || err}`,
      root: null
    }
  } finally {
    if (!keep) {
      if (prepared) removeScratchRoot(prepared.root)
      rmSync(usageBase, { recursive: true, force: true })
    }
  }
}

// --- a replay case, end to end (design sections 9 and 15) ---------------------

/** The command that shows which Interlock a loop arm's agents would call, run behind the boundary. */
const LOOP_VERSION_COMMAND = 'interlock --version'

const sha256Of = bytes => createHash('sha256').update(bytes).digest('hex')

/** The fixture-shaped object a replay case is carried as: its identity, its change, its frozen command. */
export function replayFixture(manifest) {
  return {
    id: rowIdentity(manifest.id, manifest.revision),
    change: manifest.change,
    startDir: null,
    unit: { command: manifest.test.command, cwd: manifest.test.cwd || '.' }
  }
}

/** A testing profile for a root whose base commit has none, from the command the manifest froze. */
function frozenProfile(manifest) {
  return `${JSON.stringify(
    {
      version: 1,
      runner: 'node:test',
      unit: { command: manifest.test.command, cwd: manifest.test.cwd, single_file: manifest.test.singleFile },
      e2e: null
    },
    null,
    2
  )}\n`
}

/**
 * A replay case's readiness, run offline before anything is spent: the case is admitted, and
 * `interlock validate` reads its change ready. The visible suite is then run for its counts and may be
 * green or red: red is proven already, by admission, on the tests the agent does not see. It runs behind
 * the boundary, as the graded run of the same suite does, so the two counts are measured alike.
 */
export function checkReplayReady(manifest, fixture, root, { boundary } = {}) {
  const tests = (manifest.heldBack || []).filter(f => f.role === 'test').map(f => f.path)
  const a = manifest.admitted
  const admitted =
    a &&
    a.base &&
    Array.isArray(a.base.red) &&
    a.base.red.length > 0 &&
    a.reference &&
    Array.isArray(a.reference.passes) &&
    tests.length > 0 &&
    tests.every(path => a.reference.passes.includes(path))
  if (!admitted) {
    return { ok: false, reason: `${fixture.id}: the case is not admitted, so a run of it proves nothing`, baselineCounts: null }
  }
  const validated = interlock(['validate', fixture.change, '--root', root, '--json'])
  const report = validated.json
  if (!report || report.ready !== true) {
    return {
      ok: false,
      reason:
        `${fixture.id}: interlock validate does not report ${fixture.change} implementable ` +
        `(${report && Array.isArray(report.problems) ? report.problems.join('; ') : 'no readable report'})`,
      baselineCounts: null
    }
  }
  const before = runUnitCommand(fixture, root, { boundary })
  return {
    ok: true,
    reason: null,
    baselineCounts: {
      kind: 'unit',
      command: before.command,
      exitCode: before.exitCode,
      total: before.total,
      passed: before.passed,
      failed: before.failed,
      skipped: before.skipped
    }
  }
}

/** What this package ships, from its own `package.json` `files`: `null` with a reason when unreadable. */
function shippedFiles() {
  try {
    const files = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')).files
    return Array.isArray(files) ? { files } : { reason: 'package.json lists no files' }
  } catch (err) {
    return { reason: `package.json could not be read: ${(err && err.message) || err}` }
  }
}

/** The words a boundary check answered with, as one sentence. */
function refusalOf(verdict) {
  if (Array.isArray(verdict.failed) && verdict.failed.length) {
    return verdict.failed.map(f => `${f.probe}: ${f.reason}`).join('; ')
  }
  return `${verdict.probe || 'a probe'}: ${verdict.reason || 'it failed'}`
}

/**
 * Prepare, run and grade one arm of one replay case, behind a boundary proven for that arm.
 *
 * The same shape of answer as a fixture's: a graded result, or a no-signal one that writes no row.
 */
async function runReplayArm({
  replay,
  arm,
  agent,
  model,
  prices,
  tmpBase,
  keep,
  env,
  timeoutMs,
  onLog,
  boundary,
  proveBoundary,
  armFns
}) {
  const { manifest, repo } = replay
  const fixture = replayFixture(manifest)
  const none = (reason, extra = {}) => ({ fixture: fixture.id, arm, signal: 'none', reason, ...extra })

  if (manifest.kind !== 'shipped-change') return none(`${fixture.id} has no change to ship, so there is nothing to run`)
  if (agent.source !== 'committed') {
    return none(
      `${fixture.id}: an operator-supplied agent is refused for a scored replay: its commands do not pass through the boundary`
    )
  }
  if (!Array.isArray(boundary) || boundary.length === 0) {
    return none(`${fixture.id}: a scored replay needs a boundary (--boundary <file>), and none was given`)
  }
  if (arm === 'loop') {
    const shipped = shippedFiles()
    if (!shipped.files) return none(`the loop arm could not check what its own package holds: ${shipped.reason}`)
    const paths = (manifest.oracle || []).map(f => f.path)
    const { held, total } = packageHolds(paths, shipped.files)
    if (held.length) {
      return none(`the loop's own package holds a later version of ${held.length} of ${total} reference files`)
    }
  }

  const runLoop = armFns.loop || runLoopArm
  const runControl = armFns.control || runControlArm
  const base = realish(tmpBase || tmpdir())
  const usageBase = mkdtempSync(join(base, 'interlock-eval-usage-'))
  const usageFile = join(usageBase, 'usage.jsonl')
  const gradingDir = mkdtempSync(join(base, 'interlock-eval-grade-'))
  let root = null

  try {
    assertScratchRootOutsideRepo(base, REPO_ROOT)
    assertScratchRootOutsideRepo(base, repo)
    root = mkdtempSync(join(base, `interlock-eval-replay-`))
    const built = agentRoot({ repo, manifest, root, profile: frozenProfile(manifest), exec: execSeam })
    if (!built.ok) return none(`${fixture.id}: the root could not be built: ${built.reason}`, { root: null })
    const head = execSeam('git', ['rev-parse', 'HEAD'], { cwd: root })
    const commit = String(head.stdout || '').trim()

    const words = fillBoundary(boundary, root)
    const verdict = await proveBoundary({
      arm,
      root,
      words,
      gradingDir,
      source: repo,
      version: versionUnderTest(),
      versionCommand: arm === 'loop' ? LOOP_VERSION_COMMAND : null
    })
    if (!verdict || verdict.ok !== true) {
      return none(`the boundary was not proven for the ${arm} arm, so it did not start: ${refusalOf(verdict || {})}`, {
        root: keep ? root : null
      })
    }
    if (verdict.skipped && verdict.skipped.length) for (const note of verdict.skipped) onLog(`  ${fixture.id} / ${arm}: ${note}`)

    const ready = checkReplayReady(manifest, fixture, root, { boundary: words })
    if (!ready.ok) return none(ready.reason, { root: keep ? root : null })

    onLog(`  ${fixture.id} / ${arm}: running against ${root}`)
    const start = { fixture, root, agent, usageFile, env, timeoutMs, boundary: words }
    const armResult = arm === 'control' ? await runControl({ ...start, onLog }) : await runLoop(start)

    const usage = readAgentUsage(usageFile)
    const priced = priceUsage(usage, model, prices)
    const floor = typeof priced.floorUsd === 'number' ? { spendFloorUsd: priced.floorUsd } : {}

    if (!armResult.ran) {
      return none(armResult.reason || 'the arm did not run', { spendUsd: priced.usd, ...floor, root: keep ? root : null })
    }
    if (agent.source === 'committed' && usage.requests === null) {
      return none(
        `the eval's agent recorded no model request (${usage.reason}) — the model was never ` +
          `reached, so nothing about the loop was measured`,
        { spendUsd: priced.usd, ...floor, root: keep ? root : null }
      )
    }

    const graded = gradeArm({
      root,
      fixture,
      arm,
      runId: armResult.runId,
      baselineCommit: commit,
      baselineCounts: ready.baselineCounts,
      expectCommit: true,
      workDir: usageBase,
      replay: { manifest, repo, gradingDir, boundary }
    })

    return {
      fixture: fixture.id,
      arm,
      signal: 'graded',
      reason: null,
      command: armResult.command,
      exitCode: armResult.exitCode,
      runId: armResult.runId,
      criteria: graded.criteria,
      tally: tallyCriteria(graded.criteria),
      measures: measuresFor({ armResult, receipt: graded.receipt, usage, priced }),
      spendUsd: priced.usd,
      ...floor,
      root: keep ? root : null
    }
  } catch (err) {
    return none(`the arm could not be prepared or graded: ${(err && err.message) || err}`, { root: null })
  } finally {
    rmSync(gradingDir, { recursive: true, force: true })
    if (!keep) {
      if (root) removeScratchRoot(root)
      rmSync(usageBase, { recursive: true, force: true })
    }
  }
}

/**
 * Whether the published ceiling stops the next arm from starting.
 *
 * A BOUNDARY DECISION, and only that. It is never consulted mid-run: a run
 * killed halfway cannot be graded, and recording it would book a failure the
 * loop did not earn. A sweep stopped here is PARTIAL — the fixtures that did not
 * run are named as not run, never as failures (design D6).
 *
 * An unavailable ceiling does not stop anything, and neither does unmeasured
 * spend. Both are the eval failing to know its own cost, which is a reason to
 * say so rather than a reason to refuse to run.
 *
 * One exception bounds the costliest arms: an arm left unpriced only because a
 * request ran at another rate (or past a first rate card) still has a
 * standard-rate floor, and `floorUsd` — the sum of those floors over
 * `floorArms` arms — counts toward the ceiling beside the measured spend.
 */
export function ceilingStop({ spentUsd, ceilingUsd, fixture, arm, floorUsd = 0, floorArms = 0 }) {
  if (ceilingUsd === null || ceilingUsd === undefined) return { stop: false, reason: null }
  const floor = typeof floorUsd === 'number' && Number.isFinite(floorUsd) && floorUsd > 0 ? floorUsd : 0
  if (!(spentUsd + floor >= ceilingUsd)) return { stop: false, reason: null }
  const round4 = value => Math.round(value * 10000) / 10000
  return {
    stop: true,
    reason:
      `the published ceiling (evals.shipEvalCostUsd = $${ceilingUsd}) was reached after ` +
      `$${round4(spentUsd)} of measured spend` +
      (floor > 0
        ? ` and $${round4(floor)} counted at the standard rate as a floor for ${floorArms} off-rate arm(s)`
        : '') +
      `; ${fixture}/${arm} and everything after it did not run ` +
      `and is not recorded as a failure`
  }
}

/**
 * The sweep's arm loop, fixture by fixture and arm by arm, with the ceiling
 * checked before each arm starts.
 *
 * `runOne(fixture, arm)` runs one arm; `main` passes `runArm`, and a test passes
 * a stub, so the ceiling is exercised with no model. A priced arm adds its
 * dollars to `spentUsd`. An unpriced arm clears `spendMeasured`; when it brought
 * a standard-rate floor, the floor is added to `ceilingFloorUsd` and the arm to
 * `ceilingFloorArms`, both read by the ceiling only. The floor is taken off the
 * result before it is kept: the arm's own figure stays `spendUsd: null`.
 */
export async function sweepArms({ sweep, fixtures, arms, ceilingUsd, runOne }) {
  outer: for (const fixture of fixtures) {
    for (const arm of arms) {
      // The ceiling stops the NEXT arm from starting. It never kills one in
      // flight: a half-killed run cannot be graded, and recording it would
      // book a failure the loop did not earn (design D6).
      const stop = ceilingStop({
        spentUsd: sweep.spentUsd,
        floorUsd: sweep.ceilingFloorUsd,
        floorArms: sweep.ceilingFloorArms,
        ceilingUsd,
        fixture: fixture.id,
        arm
      })
      if (stop.stop) {
        sweep.partial = true
        sweep.partialReason = stop.reason
        break outer
      }
      const { spendFloorUsd, ...result } = await runOne(fixture, arm)
      sweep.results.push(result)
      if (typeof result.spendUsd === 'number') sweep.spentUsd += result.spendUsd
      else {
        sweep.spendMeasured = false
        if (typeof spendFloorUsd === 'number') {
          sweep.ceilingFloorUsd += spendFloorUsd
          sweep.ceilingFloorArms += 1
        }
      }
    }
  }
  return sweep
}

// --- the arm-to-arm difference ----------------------------------------------

/**
 * The per-fixture difference between the arms.
 *
 * Over the criteria BOTH arms can be graded on, and over every measure. Values
 * and denominators; no verdict, no label, no threshold. The asymmetry — the
 * control arm has no state machine, so three criteria do not apply to it — is
 * stated here rather than averaged away, because averaging over an inapplicable
 * criterion would manufacture the difference the eval exists to measure.
 *
 * An arm that could not run makes the difference UNAVAILABLE rather than
 * computed against a missing arm.
 */
export function differenceFor(loop, control) {
  const unavailable = which => ({
    available: false,
    reason: `the ${which} arm produced no graded result, so there is nothing to difference against`,
    criteria: [],
    measures: []
  })
  if (!loop || loop.signal !== 'graded') return unavailable('loop')
  if (!control || control.signal !== 'graded') return unavailable('control')

  const statusOf = (result, id) => {
    const found = (result.criteria || []).find(c => c.id === id)
    return found ? found.status : 'absent'
  }
  const carriesHeldBack = result => (result.criteria || []).some(c => c.id === CRITERIA.HELD_BACK)
  const differenced = carriesHeldBack(loop) || carriesHeldBack(control) ? REPLAY_CRITERIA : SHARED_CRITERIA
  const criteria = differenced.map(id => ({
    criterion: id,
    loop: statusOf(loop, id),
    control: statusOf(control, id)
  }))

  const measures = Object.keys(loop.measures || {}).map(field => {
    const a = loop.measures[field]
    const b = control.measures[field]
    const both = a && b && a.value !== null && b.value !== null
    return {
      measure: field,
      loop: a ? a.value : null,
      control: b ? b.value : null,
      difference: both ? Math.round((a.value - b.value) * 10000) / 10000 : null,
      reason: both ? null : 'one arm did not measure this figure, so no difference is computed'
    }
  })

  return {
    available: true,
    reason: null,
    over:
      'the criteria both arms can be graded on, and every measure. The tick, trajectory, ' +
      'receipt and process criteria are not applicable to the control arm and are excluded ' +
      'rather than counted against it.',
    criteria,
    measures,
    note: 'values and denominators only — no arm is labelled better, acceptable, degraded or passing'
  }
}

// --- recording -----------------------------------------------------------

/**
 * Append one row per graded result.
 *
 * A no-signal result writes nothing. The record is a measurement log, and a row
 * for a run that never happened would be read as one that did.
 *
 * @returns {{recorded: number, path: string|null, failures: string[]}}
 */
export function recordResults({ results, historyRoot, identity }) {
  let recorded = 0
  let path = null
  const failures = []
  for (const result of results) {
    if (result.signal !== 'graded') continue
    const written = appendShipOutcome(historyRoot, {
      ...identity,
      fixture: result.fixture,
      arm: result.arm,
      criteria: result.criteria,
      tally: result.tally,
      measures: result.measures
    })
    if (written.written) {
      recorded++
      path = written.path
    } else {
      failures.push(`${result.fixture}/${result.arm}: ${written.reason}`)
    }
  }
  return { recorded, path, failures }
}

/**
 * The eval run's exit status.
 *
 * Non-zero on a failed append, and that is the only thing here that is fatal. A
 * metered run whose result nobody can read has defeated the reason the run
 * exists, and silence would be indistinguishable from a run that was never
 * scheduled — so this record belongs to the fatal class, unlike the outcome
 * corpus and the review metrics, which report a lost line and never touch an
 * exit code (design D7).
 *
 * A GRADED FAILURE IS NOT AN ERROR. A fixture the loop failed to ship exits
 * zero: the eval measured something, and turning a measurement into a non-zero
 * status is the first step toward something gating on it.
 */
export function sweepExitCode(sweep) {
  return sweep && Array.isArray(sweep.failures) && sweep.failures.length ? 1 : 0
}

// --- the command ------------------------------------------------------------

const USAGE = `interlock outcome eval — ship a committed fixture and grade what is on disk

Usage:
  node evals/ship/run.mjs [flags]
  node evals/ship/run.mjs --grade-root <dir> --change <name> --baseline-commit <sha> \\
      --fixture-id <id> [--run-id <id>] [--baseline-counts <file>] [--history-root <d>] \\
      [--no-history] [--json]

Flags:
  --fixture <id>     only this fixture (repeatable); default: every fixture, or none when --case is given
  --case <id>        a replay case built from what already shipped (repeatable); needs --boundary
                     unless --prepare-only. A later-fix case has no change to ship and is refused
  --boundary <file>  a JSON list of words put before \`sh -c <command>\` for every command of the
                     agent, \`{root}\` replaced by the arm's root; proven before each arm starts
  --replay-dir <d>   where the cases are (cases/ and retired/; default: evals/ship/replay)
  --repo <dir>       the repository a case's commits are read from (default: this one)
  --arm <name>       loop | control | both  (default: both)
  --tmp-base <dir>   where scratch roots are created (default: the system temp dir)
  --keep             leave the scratch roots on disk and print their paths
  --json             print one JSON object instead of prose
  --no-history       grade and print, but append no row to the committed record
  --history-root <d> where the record is appended (default: this repository)
  --timeout-ms <n>   per-agent transport budget
  --prepare-only     prepare and discard each scratch root; no model call, no spend. With --case it
                     builds the case's root and checks every held-back and reference hash
  --grade-root <d>   grade an existing run in place with the loop arm's graders and append
                     one interactive-session row; no agent, no credential, no spend
  --change <name>    --grade-root: the change the run shipped
  --baseline-commit <sha>
                     --grade-root: the commit the run started from
  --fixture-id <id>  --grade-root: the identity the row is keyed on (e.g. kettle@demo-ship)
  --run-id <id>      --grade-root: the run to grade (default: the change's newest run by recorded start time)
  --baseline-counts <file>
                     --grade-root: JSON of the suite's counts before the run; without it the
                     not-weakened criterion is recorded unobserved, never met
  --help

METERED. Every arm but --prepare-only makes real model calls, bounded by the
ceiling \`interlock limits --json\` publishes as evals.shipEvalCostUsd. The
ceiling is enforced at fixture and arm boundaries only: it stops the next arm
from starting and never kills one in flight, because a half-killed run cannot be
graded and would be recorded as a failure it did not earn.

Exit codes:
  0  the sweep ran and every result it produced was recorded
  1  a result could not be recorded, a fixture or case was named that does not exist, a
     scored replay was asked for with no boundary or with an operator's own agent, or
     --grade-root refused (a run that recorded no version is never appended)
  2  --grade-root was invoked without a flag it requires
`

function parseArgv(argv) {
  const flags = { fixture: [], case: [] }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--fixture') flags.fixture.push(argv[++i])
    else if (arg === '--case') flags.case.push(argv[++i])
    else if (arg === '--boundary') flags.boundary = argv[++i]
    else if (arg === '--replay-dir') flags.replayDir = argv[++i]
    else if (arg === '--repo') flags.repo = argv[++i]
    else if (arg === '--arm') flags.arm = argv[++i]
    else if (arg === '--tmp-base') flags.tmpBase = argv[++i]
    else if (arg === '--history-root') flags.historyRoot = argv[++i]
    else if (arg === '--timeout-ms') flags.timeoutMs = Number.parseInt(argv[++i], 10)
    else if (arg === '--keep') flags.keep = true
    else if (arg === '--json') flags.json = true
    else if (arg === '--no-history') flags.noHistory = true
    else if (arg === '--prepare-only') flags.prepareOnly = true
    else if (arg === '--grade-root') flags.gradeRoot = argv[++i]
    else if (arg === '--change') flags.change = argv[++i]
    else if (arg === '--baseline-commit') flags.baselineCommit = argv[++i]
    else if (arg === '--fixture-id') flags.fixtureId = argv[++i]
    else if (arg === '--run-id') flags.runId = argv[++i]
    else if (arg === '--baseline-counts') flags.baselineCounts = argv[++i]
    else if (arg === '--help' || arg === '-h') flags.help = true
    else throw new Error(`unknown flag: ${arg}`)
  }
  return flags
}

/** The model-free path: prepare each scratch root, prove it landed outside, discard it. */
function prepareOnly(fixtures, flags, agent, replayed = { prepared: [], failed: false }) {
  const prepared = []
  let failed = replayed.failed
  for (const fixture of fixtures) {
    try {
      const { root, commit } = prepareScratchRoot(fixture, { tmpBase: flags.tmpBase })
      prepared.push({ fixture: fixture.id, change: fixture.change, root, baseline: commit })
      if (!flags.keep) removeScratchRoot(root)
    } catch (err) {
      failed = true
      prepared.push({ fixture: fixture.id, error: (err && err.message) || String(err) })
    }
  }
  const report = {
    schema: 'interlock.ship-eval-preparation/1',
    repoRoot: REPO_ROOT,
    agent,
    kept: Boolean(flags.keep),
    fixtures: prepared,
    ...(replayed.prepared.length ? { cases: replayed.prepared } : {})
  }
  if (flags.json) {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`)
  } else {
    process.stdout.write(`agent: ${agent.identity} (${agent.source})\n`)
    for (const entry of prepared) {
      if (entry.error) process.stdout.write(`  ${entry.fixture}: FAILED — ${entry.error}\n`)
      else {
        process.stdout.write(
          `  ${entry.fixture}: ${entry.change} prepared at ${entry.root}` +
            `${flags.keep ? '' : ' (removed)'}\n`
        )
      }
    }
    for (const entry of replayed.prepared) {
      if (entry.error) process.stdout.write(`  case ${entry.case}: FAILED — ${entry.error}\n`)
      else {
        process.stdout.write(
          `  case ${entry.case}: ${entry.change} prepared at ${entry.root}${flags.keep ? '' : ' (removed)'}\n`
        )
      }
    }
  }
  return failed ? 1 : 0
}

// --- the replay path of the command ------------------------------------------

/** Where the committed cases live unless `--replay-dir` names another place. */
const DEFAULT_REPLAY_DIR = join(HERE, 'replay')

/**
 * Read the cases `--case` names. A case that is not there, a later-fix case (it has no change to ship)
 * and a manifest that does not read are each refused with the reason, before anything is prepared.
 *
 * @returns {{ cases: object[] } | { refused: string }}
 */
function loadCases(ids, replayDir) {
  const cases = []
  for (const id of ids) {
    // Checked before it is joined into a path: an id holds no separator and no dot, so the file is under cases/.
    if (!isCaseId(id)) return { refused: `${id} is not a case id: letters, digits, _ and -` }
    const file = join(replayDir, 'cases', `${id}.json`)
    let manifest
    try {
      manifest = JSON.parse(readFileSync(file, 'utf8'))
    } catch (err) {
      return {
        refused:
          err && err.code === 'ENOENT'
            ? `no such case: ${id} (looked for ${file})`
            : `the case ${id} could not be read from ${file}: ${(err && err.message) || err}`
      }
    }
    if (manifest && manifest.kind === 'later-fix') {
      return { refused: `${id} is a later-fix case: it has no change to ship, and is built for the export` }
    }
    const checked = validateManifest(manifest)
    if (!checked.ok) return { refused: `the case ${id} is not a valid manifest: ${checked.problems.join('; ')}` }
    cases.push(manifest)
  }
  return { cases }
}

/**
 * The model-free path for replay cases: build each root, check the hash of every held-back and
 * reference file at the shipped commit, discard the root. No test command runs and no boundary is needed.
 */
function prepareCases(cases, flags, repo) {
  const prepared = []
  let failed = false
  for (const manifest of cases) {
    const entry = { case: manifest.id, revision: manifest.revision, change: manifest.change }
    let root = null
    try {
      const base = realish(flags.tmpBase || tmpdir())
      assertScratchRootOutsideRepo(base, REPO_ROOT)
      assertScratchRootOutsideRepo(base, repo)
      root = mkdtempSync(join(base, 'interlock-eval-replay-'))
      const built = agentRoot({ repo, manifest, root, profile: frozenProfile(manifest), exec: execSeam })
      if (!built.ok) {
        const named = built.reason.startsWith('history not readable')
          ? `${built.reason} (base ${manifest.base}, commit ${manifest.commit})`
          : built.reason
        throw new Error(named)
      }
      const wrong = []
      for (const file of [...(manifest.heldBack || []), ...(manifest.oracle || [])]) {
        const read = fileAt({ repo, commit: manifest.commit, path: file.path, exec: execSeam })
        if (!read.ok) wrong.push(`${file.path}: ${read.reason}`)
        else if (sha256Of(read.bytes) !== file.sha256) wrong.push(`${file.path}: the content read is not the one recorded`)
      }
      if (wrong.length) throw new Error(`${wrong.length} file(s) cannot be checked: ${wrong.join('; ')}`)
      prepared.push({ ...entry, root, baseline: manifest.base, kept: Boolean(flags.keep) })
      if (flags.keep) root = null
    } catch (err) {
      failed = true
      prepared.push({ ...entry, error: (err && err.message) || String(err) })
    } finally {
      if (root) removeScratchRoot(root)
    }
  }
  return { prepared, failed }
}

export function formatSweep(sweep) {
  const lines = []
  lines.push(
    `INTERLOCK OUTCOME EVAL — ${sweep.version} on the ${sweep.host} host, model ${sweep.model}, ` +
      `agent ${sweep.evalAgent}`
  )
  lines.push(
    `  ceiling ${sweep.ceilingUsd === null ? 'unavailable' : `$${sweep.ceilingUsd}`} ` +
      `(evals.shipEvalCostUsd), price table ${sweep.priceTable}` +
      (sweep.partial ? `  — PARTIAL: ${sweep.partialReason}` : '')
  )
  if (sweep.ceilingFloorArms > 0) {
    lines.push(`  ceiling counts ${sweep.ceilingFloorArms} off-rate arm(s) at the standard rate, a floor`)
  }
  lines.push('')
  for (const result of sweep.results) {
    if (result.signal !== 'graded') {
      lines.push(`  ${result.fixture} / ${result.arm}: NO SIGNAL — ${result.reason}`)
      continue
    }
    const t = result.tally
    lines.push(
      `  ${result.fixture} / ${result.arm}: ${t.met} of ${t.applicable} applicable criteria met` +
        (t.notApplicable ? `, ${t.notApplicable} not applicable` : '') +
        (t.unobserved ? `, ${t.unobserved} unobserved` : '')
    )
    for (const c of result.criteria) {
      lines.push(
        `      ${String(c.status).padEnd(10)} ${c.id}` +
          (c.exitCode === null ? '' : `  (exit ${c.exitCode})`) +
          (c.detail ? `\n                 ${c.detail}` : '')
      )
    }
    for (const [field, m] of Object.entries(result.measures)) {
      lines.push(
        `      measure    ${field}: ${m.value === null ? `absent — ${m.reason}` : m.value}`
      )
    }
  }
  for (const entry of sweep.differences) {
    lines.push('')
    lines.push(`  ${entry.fixture}: loop vs control`)
    if (!entry.difference.available) {
      lines.push(`      unavailable — ${entry.difference.reason}`)
      continue
    }
    for (const c of entry.difference.criteria) {
      lines.push(`      ${c.criterion}: loop ${c.loop}, control ${c.control}`)
    }
    for (const m of entry.difference.measures) {
      lines.push(
        `      ${m.measure}: loop ${m.loop === null ? 'absent' : m.loop}, ` +
          `control ${m.control === null ? 'absent' : m.control}` +
          (m.difference === null ? `  (no difference: ${m.reason})` : `  (difference ${m.difference})`)
      )
    }
    lines.push(`      ${entry.difference.note}`)
  }
  lines.push('')
  lines.push(
    `  ${sweep.recorded} row(s) appended to ${sweep.historyPath || 'nowhere (--no-history)'}. ` +
      `Nothing reads them but a human and \`interlock report\`.`
  )
  return lines.join('\n') + '\n'
}

// --- grading an interactive run in place (design D30) ------------------------

/** The host a run recorded, from its receipt first and its start event second. */
function recordedHost(receipt, start) {
  for (const source of [receipt, start]) {
    const host = source && source.host
    if (host && typeof host === 'object' && typeof host.id === 'string' && host.id) return host.id
    if (typeof host === 'string' && host) return host
  }
  return null
}

/**
 * The model a run recorded: the receipt's when it names one, else the single
 * model every recorded agent spawn named. Several models, or none, is `unknown`
 * rather than a pick — a row naming one of them would be a claim nothing observed.
 */
function recordedModel(receipt, spawns) {
  if (receipt && typeof receipt.model === 'string' && receipt.model) return receipt.model
  const models = new Set(
    spawns.map(s => (typeof s.model === 'string' && s.model ? s.model : null)).filter(Boolean)
  )
  return models.size === 1 ? [...models][0] : 'unknown'
}

/**
 * The version a run recorded, and which release it names (design D30, D17): the
 * plugin's, falling back to the CLI's only when no plugin version was recorded.
 *
 * The two events spell it differently. `run-start` records nested blocks
 * (`plugin: {version, root}`, `cli: {version, path}`); `run-receipt` records flat
 * keys (`pluginVersion`, `cliVersion`), and only when it knew them. Neither event
 * records a flat key on the start nor a nested block on the receipt, so each is
 * read in the shape it is written in. Where both events name one release, the
 * receipt's wins: it is the later record of the same run.
 *
 * @returns {{version: string, source: 'plugin'|'cli'} | null}
 */
function recordedVersion(receipt, start) {
  const text = value => (typeof value === 'string' && value ? value : null)
  const nested = (event, key) => (event && event[key] && typeof event[key] === 'object' ? text(event[key].version) : null)
  const flat = (event, key) => (event ? text(event[key]) : null)
  const plugin = flat(receipt, 'pluginVersion') || nested(start, 'plugin')
  if (plugin) return { version: plugin, source: 'plugin' }
  const cli = flat(receipt, 'cliVersion') || nested(start, 'cli')
  if (cli) return { version: cli, source: 'cli' }
  return null
}

/**
 * The newest run in a `run-log list` answer, chosen here rather than trusted to
 * the order that module happens to return: by the run's own recorded start time,
 * the later wins; a run with no parseable start time loses to any run that has
 * one; equal start times fall to the run id, so the pick is the same every time.
 *
 * @returns {{run: object|null, tied: string[]}} `tied` lists every run id that
 *   shares the winner's start time (including the winner), so the caller can say
 *   the pick was an id-order tie-break rather than a time difference.
 */
function newestRun(runs) {
  const stamp = run => {
    const t = Date.parse(run && run.startedAt)
    return Number.isFinite(t) ? t : null
  }
  const named = runs.filter(run => run && typeof run.runId === 'string' && run.runId)
  const order = (a, b) => {
    const ta = stamp(a)
    const tb = stamp(b)
    if (ta !== tb) {
      if (ta === null) return -1
      if (tb === null) return 1
      return ta - tb
    }
    return a.runId < b.runId ? -1 : a.runId > b.runId ? 1 : 0
  }
  const sorted = named.slice().sort(order)
  const run = sorted.length ? sorted[sorted.length - 1] : null
  const tied = run ? sorted.filter(r => stamp(r) === stamp(run)).map(r => r.runId) : []
  return { run, tied }
}

/**
 * Grade a run that already happened — an interactive /interlock:ship session —
 * with the loop arm's graders, and append one row saying what produced it.
 *
 * Spawns no agent and reads no credential. A run that recorded no version is
 * refused before anything is graded or written: a row keyed on a guessed version
 * would pair with rows that mean something else.
 */
function gradeRootCommand(flags) {
  const emit = (report, prose) => {
    process.stdout.write(flags.json ? `${JSON.stringify(report, null, 2)}\n` : prose)
  }
  const refuse = (reason, code = 1) => {
    emit(
      { schema: 'interlock.ship-eval-grade-root/1', graded: false, appended: false, reason },
      `interlock outcome eval: ${reason}\n`
    )
    process.stderr.write(`interlock outcome eval --grade-root: ${reason}\n`)
    return code
  }

  const missing = [
    ['--change', flags.change],
    ['--baseline-commit', flags.baselineCommit],
    ['--fixture-id', flags.fixtureId]
  ]
    .filter(([, value]) => typeof value !== 'string' || !value.trim())
    .map(([name]) => name)
  if (typeof flags.gradeRoot !== 'string' || !flags.gradeRoot.trim()) missing.unshift('--grade-root <dir>')
  if (missing.length) return refuse(`--grade-root also requires ${missing.join(', ')}`, 2)

  const root = resolve(flags.gradeRoot)
  let isDir = false
  try {
    isDir = statSync(root).isDirectory()
  } catch {
    isDir = false
  }
  if (!isDir) return refuse(`${root} is not a directory, so there is no run to grade`)

  let baselineCounts = null
  if (flags.baselineCounts !== undefined) {
    try {
      baselineCounts = JSON.parse(readFileSync(flags.baselineCounts, 'utf8'))
    } catch (err) {
      return refuse(`--baseline-counts ${flags.baselineCounts} could not be read as JSON: ${(err && err.message) || err}`)
    }
    if (!baselineCounts || typeof baselineCounts !== 'object') {
      return refuse(`--baseline-counts ${flags.baselineCounts} is not a JSON object`)
    }
  }

  let runId = flags.runId
  let runPick = 'flag'
  if (!runId) {
    const listed = interlock(['run-log', 'list', '--change', flags.change, '--root', root, '--json'])
    const runs = listed.json && Array.isArray(listed.json.runs) ? listed.json.runs : []
    const { run: newest, tied } = newestRun(runs)
    if (!newest) {
      return refuse(`no run of ${flags.change} is recorded under ${root} (.claude/ship/runs)`)
    }
    runId = newest.runId
    runPick = 'newest'
    if (tied.length > 1) {
      process.stderr.write(
        `interlock outcome eval --grade-root: ${tied.length} runs of ${flags.change} share the newest start time ` +
          `(${tied.join(', ')}); picked ${runId} by id order — pass --run-id to choose\n`
      )
    }
  }

  const query = type => {
    const q = interlock(['run-log', 'query', '--run', runId, '--type', type, '--root', root, '--json'])
    return q.json && Array.isArray(q.json.records) ? q.json.records : []
  }
  const starts = query('run-start')
  const receipts = query('run-receipt')
  const start = starts.length ? starts[0] : null
  const recorded = receipts.length ? receipts[receipts.length - 1] : null
  if (!start && !recorded) {
    return refuse(`run ${runId} has no trajectory under ${root}, so there is nothing to grade`)
  }

  const recordedRelease = recordedVersion(recorded, start)
  if (!recordedRelease) {
    return refuse(
      `run ${runId} carries no version: neither its receipt nor its start event records a plugin or ` +
        `CLI version, so there is nothing to key the row on — nothing was graded or appended`
    )
  }

  const version = recordedRelease.version
  const work = mkdtempSync(join(tmpdir(), 'interlock-grade-root-'))
  try {
    // The fixture is the root's own: its testing profile names the unit command,
    // and a root without one grades the unit criteria unobserved, never guessed.
    const fixture = { id: flags.fixtureId, change: flags.change, startDir: root }
    const graded = gradeArm({
      root,
      fixture,
      arm: 'loop',
      runId,
      baselineCommit: flags.baselineCommit,
      baselineCounts,
      expectCommit: true,
      workDir: work
    })
    const tally = tallyCriteria(graded.criteria)

    const measures = measuresFor({
      armResult: { agentsSpawned: agentsSpawnedIn(root, runId), wallClockMs: null },
      receipt: graded.receipt,
      usage: {
        inputTokens: null,
        outputTokens: null,
        reason: 'an interactive session ran no eval agent, so no agent usage was read'
      },
      priced: { usd: null, reason: 'an interactive session is not metered by this eval' }
    })
    measures.wallClockMs = {
      value: null,
      reason: 'an interactive session has no single measured wall clock'
    }

    const row = {
      version,
      host: recordedHost(graded.receipt, start) || 'unknown',
      model: recordedModel(graded.receipt, query('agent-spawn')),
      evalAgent: 'interactive-session',
      node: process.version
    }

    const report = {
      schema: 'interlock.ship-eval-grade-root/1',
      graded: true,
      root,
      change: flags.change,
      runId,
      runPick,
      versionSource: recordedRelease.source,
      fixture: flags.fixtureId,
      arm: 'loop',
      ...row,
      criteria: graded.criteria,
      tally,
      measures,
      appended: false,
      historyPath: null,
      reason: null
    }

    let failed = false
    if (!flags.noHistory) {
      const written = appendShipOutcome(flags.historyRoot || REPO_ROOT, {
        ...row,
        fixture: flags.fixtureId,
        arm: 'loop',
        criteria: graded.criteria,
        tally,
        measures
      })
      report.appended = written.written
      report.historyPath = written.path
      if (!written.written) {
        failed = true
        report.reason = written.reason
      }
    }

    const lines = [
      `INTERLOCK OUTCOME EVAL — ${row.version} on the ${row.host} host, model ${row.model}, ` +
        `agent ${row.evalAgent}`,
      `  ${flags.fixtureId} / loop: run ${runId} (${runPick === 'flag' ? 'named by --run-id' : 'the newest of the change'}) graded in place at ${root}`,
      recordedRelease.source === 'cli'
        ? `  version ${version} is the CLI's: the run recorded no plugin version, so the row is keyed on the CLI release`
        : `  version ${version} is the plugin's`,
      `  ${tally.met} of ${tally.applicable} applicable criteria met` +
        (tally.notApplicable ? `, ${tally.notApplicable} not applicable` : '') +
        (tally.unobserved ? `, ${tally.unobserved} unobserved` : '')
    ]
    for (const c of graded.criteria) {
      lines.push(
        `      ${String(c.status).padEnd(10)} ${c.id}` +
          (c.exitCode === null ? '' : `  (exit ${c.exitCode})`) +
          (c.detail ? `\n                 ${c.detail}` : '')
      )
    }
    lines.push(
      report.appended
        ? `  1 row appended to ${report.historyPath}.`
        : flags.noHistory
          ? '  nothing appended (--no-history).'
          : `  NOT APPENDED: ${report.reason}`
    )
    emit(report, lines.join('\n') + '\n')
    if (failed) process.stderr.write(`interlock outcome eval --grade-root: the row could not be appended: ${report.reason}\n`)
    return failed ? 1 : 0
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

async function main(argv) {
  const flags = parseArgv(argv)
  if (flags.help) {
    process.stdout.write(USAGE)
    return 0
  }

  if (flags.gradeRoot !== undefined) return gradeRootCommand(flags)

  const known = new Set(listFixtureIds())
  for (const id of flags.fixture) {
    if (!known.has(id)) {
      process.stderr.write(`no such fixture: ${id} (known: ${[...known].join(', ')})\n`)
      return 1
    }
  }
  // Naming a case without a fixture runs the case alone; with neither, every hand-built fixture, as before.
  const fixtures = flags.fixture.length
    ? flags.fixture.map(readFixture)
    : flags.case.length
      ? []
      : readFixtures()

  const arms =
    flags.arm === undefined || flags.arm === 'both' ? ['loop', 'control'] : [String(flags.arm)]
  for (const arm of arms) {
    if (arm !== 'loop' && arm !== 'control') {
      process.stderr.write(`unknown arm: ${arm} (expected loop, control or both)\n`)
      return 1
    }
  }

  const agent = selectAgent()

  // A replay case is refused here, before a root is made or a model reached: an unknown or later-fix
  // case, a scored run with no boundary, and an agent whose commands cannot pass through one.
  const repo = flags.repo ? resolve(flags.repo) : REPO_ROOT
  let cases = []
  let boundary = null
  if (flags.case.length) {
    const loaded = loadCases(flags.case, flags.replayDir ? resolve(flags.replayDir) : DEFAULT_REPLAY_DIR)
    if (loaded.refused) {
      process.stderr.write(`${loaded.refused}\n`)
      return 1
    }
    cases = loaded.cases
    if (!flags.prepareOnly) {
      if (typeof flags.boundary !== 'string' || !flags.boundary.trim()) {
        process.stderr.write(
          'a scored replay needs a boundary: pass --boundary <file>, a JSON list of words put before ' +
            '`sh -c <command>`. Nothing was prepared.\n'
        )
        return 1
      }
      if (agent.source !== 'committed') {
        process.stderr.write(
          'an operator-supplied agent is refused for a scored replay: its commands do not pass through ' +
            'the boundary. Nothing was prepared.\n'
        )
        return 1
      }
      const read = readBoundary(flags.boundary, '{root}')
      if (read.refused) {
        process.stderr.write(`${read.refused}\n`)
        return 1
      }
      boundary = read.words
    }
  }

  if (flags.prepareOnly) {
    return prepareOnly(fixtures, flags, agent, cases.length ? prepareCases(cases, flags, repo) : undefined)
  }

  // What the sweep runs: each hand-built fixture, then each replay case under its row identity.
  const items = [
    ...fixtures,
    ...cases.map(manifest => ({ id: rowIdentity(manifest.id, manifest.revision), replay: { manifest, repo } }))
  ]

  const { ceilingUsd, prices, reason: ceilingReason } = readPublishedLimits()
  const model = modelUnderTest(agent)
  const version = versionUnderTest()
  const historyRoot = flags.historyRoot || REPO_ROOT

  const sweep = {
    schema: 'interlock.ship-eval-sweep/1',
    version,
    host: HOST_ID,
    model,
    evalAgent: agent.identity,
    agentSource: agent.source,
    node: process.version,
    ceilingUsd,
    ceilingReason,
    priceTable: prices && prices.id ? prices.id : 'unavailable',
    partial: false,
    partialReason: null,
    spentUsd: 0,
    spendMeasured: true,
    // Standard-rate floors of off-rate arms, counted by the ceiling only and
    // never added to `spentUsd` or shown as an arm's spend.
    ceilingFloorUsd: 0,
    ceilingFloorArms: 0,
    results: [],
    differences: [],
    recorded: 0,
    historyPath: null,
    failures: []
  }

  const ready = preflight(agent)
  if (!ready.ok) {
    // No signal for the whole sweep, and no row for any of it. Distinct from a
    // graded failure and reported as such.
    for (const fixture of items) {
      for (const arm of arms) {
        sweep.results.push({ fixture: fixture.id, arm, signal: 'none', reason: ready.reason })
      }
    }
  } else {
    const log = line => {
      if (!flags.json) process.stdout.write(`${line}\n`)
    }
    await sweepArms({
      sweep,
      fixtures: items,
      arms,
      ceilingUsd,
      runOne: (item, arm) =>
        runArm({
          ...(item.replay ? { replay: item.replay, boundary } : { fixture: item }),
          arm,
          agent,
          model,
          prices,
          tmpBase: flags.tmpBase,
          keep: flags.keep,
          timeoutMs: Number.isInteger(flags.timeoutMs) ? flags.timeoutMs : undefined,
          onLog: log
        })
    })
  }

  sweep.spentUsd = Math.round(sweep.spentUsd * 10000) / 10000
  sweep.ceilingFloorUsd = Math.round(sweep.ceilingFloorUsd * 10000) / 10000

  for (const fixture of items) {
    const loop = sweep.results.find(r => r.fixture === fixture.id && r.arm === 'loop')
    const control = sweep.results.find(r => r.fixture === fixture.id && r.arm === 'control')
    if (!loop && !control) continue
    sweep.differences.push({ fixture: fixture.id, difference: differenceFor(loop, control) })
  }

  if (!flags.noHistory) {
    const written = recordResults({
      results: sweep.results,
      historyRoot,
      identity: {
        version,
        host: HOST_ID,
        model,
        evalAgent: agent.identity,
        priceTable: sweep.priceTable,
        node: process.version
      }
    })
    sweep.recorded = written.recorded
    sweep.historyPath = written.path
    sweep.failures = written.failures
  }

  if (flags.json) {
    process.stdout.write(`${JSON.stringify(sweep, null, 2)}\n`)
  } else {
    process.stdout.write(formatSweep(sweep))
  }

  // A metered run whose result nobody can read has defeated the reason the run
  // exists, and silence would be indistinguishable from a run that was never
  // scheduled. So a failed append exits non-zero and names the reason — and
  // affects nothing else: no ship run is in this path, and no reader of the
  // record changes its exit status because of it.
  if (sweep.failures.length) {
    process.stderr.write(
      `interlock outcome eval: ${sweep.failures.length} result(s) could not be appended to the ` +
        `committed record:\n  ${sweep.failures.join('\n  ')}\n`
    )
  }
  return sweepExitCode(sweep)
}

if (process.argv[1] && process.argv[1].endsWith('run.mjs')) {
  main(process.argv.slice(2)).then(
    code => process.exit(code),
    err => {
      process.stderr.write(`${(err && err.message) || err}\n`)
      process.exit(1)
    }
  )
}
