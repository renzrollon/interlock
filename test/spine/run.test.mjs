// The run program, driven end to end against a real temp repository.
//
// This is the test the two-driver arrangement never had. Loop policy used to
// live in `workflows/ship.js` and `cli/interlock-ship-acp`, and what covered it
// was a harness that stubbed every agent and a parity test that compared the two
// drivers' prompts after the fact — so a branch either driver took wrong was
// caught only if someone had thought to pin that exact sentence.
//
// The loop is a program now, and a program can be run. Every assertion below
// drives `interlock run` with canned agent results and checks what came back:
// which step, which spawns, which briefing, which continuation. No model, no
// network, no host.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { cpus, tmpdir } from 'node:os'
import { basename, join, dirname, sep } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EFFORT, LIMITS, REVIEW_DEPTH } from '../../lib/limits.mjs'
// Namespace imports, so a missing export is reported by the test that reads it
// instead of failing the whole file at link time.
import * as limitsModule from '../../lib/limits.mjs'
import * as wavesModule from '../../lib/waves.mjs'
import { findingId } from '../../lib/findings.mjs'
import { serializeLedger } from '../../lib/ledger.mjs'
import { resolveRouting } from '../../lib/routing.mjs'
import { RED_SECTION_MARKER } from '../../lib/artifacts.mjs'
import { SHIP_BANNER_PREFIXES, recordBase } from '../../lib/depends.mjs'
import { SKIP_VERIFY_RED } from '../../lib/waves.mjs'
import { assembleImplementerPrompt } from '../../lib/prompts/implementer.mjs'
import {
  BRIEFING_HEADER,
  BRIEFINGS_DIR,
  LAST_STEP_PATH,
  RELAY_STEP_FIELDS,
  decideHostEnvironment,
  VERIFY_TIMINGS_PATH,
  briefingHash,
  laneOutcomes,
  relayStep,
  runClassified,
  runClose,
  runRecordBatch,
  runRemediated,
  runReviewed,
  writeBriefing
} from '../../lib/run.mjs'
import { stagePath, writeStage } from '../../lib/ship-stage.mjs'
import {
  SUBAGENT_MODEL_DEFAULT_ONLY_MIN_VERSION,
  SUBAGENT_MODEL_FORCE_MIN_VERSION,
  observeClaudeEnv
} from '../../lib/host/claude-env.mjs'
import { nextStep } from '../../lib/waves.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = join(ROOT, 'cli', 'interlock')

// --- a repository to run against --------------------------------------------

function file(root, path, body) {
  const dest = join(root, path)
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, typeof body === 'string' ? body : JSON.stringify(body, null, 2) + '\n')
  return dest
}

/**
 * A temp repo holding one ready change and an initialised git tree.
 *
 * git is real rather than faked: `record-batch` reads the observed changed-path
 * set from it to audit handoff evidence, and the merge base for an isolated
 * batch is `git rev-parse HEAD`. A fake would only prove the fake works.
 */
function repo(name = 'add-thing', over = {}) {
  const root = mkdtempSync(join(tmpdir(), 'interlock-run-'))
  const base = `openspec/changes/${name}`
  file(root, `${base}/proposal.md`, '# Add thing\n\nWhy: because.\n')
  file(root, `${base}/design.md`, '# Design\n\nD1: use the existing helper.\n')
  // An empty ledger: every builder made from this one starts runs with no
  // `OPEN DECISIONS:` banner.
  file(root, `${base}/decisions.md`, serializeLedger(name, []))
  file(
    root,
    `${base}/tasks.md`,
    over.tasks ?? '# Tasks\n\n- [ ] 1.1 Add the thing to docs/guide.md\n- [ ] 1.2 Note it in README.md\n'
  )
  file(root, 'README.md', 'hello\n')
  execFileSync('git', ['init', '-q', '.'], { cwd: root })
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: root })
  execFileSync('git', ['config', 'user.name', 'test'], { cwd: root })
  execFileSync('git', ['config', 'commit.gpgsign', 'false'], { cwd: root })
  execFileSync('git', ['add', '-A'], { cwd: root })
  execFileSync('git', ['commit', '-qm', 'init'], { cwd: root })
  return { root, change: name }
}

/** Run one `interlock` command in the repo and return its parsed step. */
function run(root, argv, { results, expectExit = 0, env } = {}) {
  const full = [...argv]
  if (results !== undefined) {
    file(root, '.claude/ship/results.json', results)
    full.push('--results', '.claude/ship/results.json')
  }
  full.push('--json')
  let stdout = ''
  let code = 0
  try {
    stdout = execFileSync(process.execPath, [BIN, ...full], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      // Push configuration reaches the close the same way it reaches a real
      // run: through the child's environment, never through a file in the tree.
      env: env ? { ...process.env, ...env } : process.env
    })
  } catch (err) {
    code = err.status === undefined ? 1 : err.status
    stdout = err.stdout || ''
    if (expectExit === 0) {
      throw new Error(
        `interlock ${full.join(' ')} exited ${code}\nstdout: ${stdout}\nstderr: ${err.stderr || ''}`
      )
    }
  }
  assert.equal(code, expectExit, `interlock ${full.join(' ')} exit code`)
  return { step: stdout.trim() ? JSON.parse(stdout) : null, code }
}

/**
 * Like `run`, but keeps stderr — which is where a `ctx.warn` lands, and the
 * only place a degradation that is deliberately NOT an exit code can be read.
 */
function runCapturing(root, argv, { results, expectExit = 0 } = {}) {
  const full = [...argv]
  if (results !== undefined) {
    file(root, '.claude/ship/results.json', results)
    full.push('--results', '.claude/ship/results.json')
  }
  full.push('--json')
  const r = spawnSync(process.execPath, [BIN, ...full], { cwd: root, encoding: 'utf8' })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  assert.equal(r.status, expectExit, `interlock ${full.join(' ')} exit code\nstderr: ${r.stderr}`)
  return {
    step: r.stdout.trim() ? JSON.parse(r.stdout) : null,
    code: r.status,
    stderr: r.stderr || ''
  }
}

const CLASSIFIED = {
  tasks: [
    {
      id: '1.1',
      group: 1,
      description: 'Add the thing to docs/guide.md',
      tier: 2,
      model: 'sonnet',
      isTestTask: false,
      paths: ['docs/guide.md']
    },
    {
      id: '1.2',
      group: 1,
      description: 'Note it in README.md',
      tier: 2,
      model: 'sonnet',
      isTestTask: false,
      paths: ['README.md']
    }
  ]
}

/** The result an implementer lane reports when every task in it went fine. */
function laneOk(ids) {
  return {
    tasks: ids.map(id => ({
      id,
      outcome: 'ok',
      filesChanged: ['README.md'],
      handoff: {
        schema: 'interlock.wave-handoff/1',
        taskId: id,
        status: 'ok',
        summary: 'done',
        evidence: ['README.md:1'],
        next: 'nothing',
        blocker: null
      }
    }))
  }
}

/** Drive start → classify → classified and return the first dispatchable step. */
function toFirstBatch(root, change, startFlags = []) {
  const started = run(root, ['run', 'start', '--change', change, ...startFlags]).step
  assert.equal(started.action, 'classify')
  file(root, '.claude/ship/classified.json', CLASSIFIED)
  return run(root, [...started.then.argv]).step
}

function cleanup(root) {
  rmSync(root, { recursive: true, force: true })
}

// --- the whole lean loop ----------------------------------------------------

test('a lean run walks start → classify → batch → verify → commit → close', () => {
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    assert.equal(started.action, 'classify')
    assert.equal(started.spawns.length, 1, 'classification is one agent')
    assert.equal(started.spawns[0].label, 'plan-waves')
    assert.deepEqual(started.then.argv, ['run', 'classified', '--classified', '.claude/ship/classified.json'])

    file(root, '.claude/ship/classified.json', CLASSIFIED)
    const batch = run(root, [...started.then.argv]).step
    assert.equal(batch.action, 'run-batch')
    assert.ok(batch.spawns.length >= 1, 'a batch dispatches at least one lane')
    assert.deepEqual(batch.then.argv, ['run', 'record-batch'])

    const ids = batch.lanes.flat().map(t => t.id)
    const recorded = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) =>
        laneOk(batch.lanes[i].map(t => t.id))
      )
    }).step

    // Both tasks recorded ok, so both boxes are ticked — from what the run
    // recorded, never from what the agent claimed.
    const tasks = readFileSync(join(root, `openspec/changes/${change}/tasks.md`), 'utf8')
    for (const id of ids) {
      assert.match(tasks, new RegExp(`- \\[x\\] ${id.replace('.', '\\.')}`), `${id} was not ticked`)
    }

    // No test profile in this repo, so the final verification has no detectable
    // command and skips — with the reason said out loud rather than passed over.
    assert.equal(recorded.action, 'verify-final')
    assert.equal(recorded.skipped, true)
    assert.ok(
      (recorded.banners || []).some(b => b.startsWith('VERIFICATION SKIPPED:')),
      'a skipped verification is a banner, never silence'
    )

    const judged = run(root, [...recorded.then.argv]).step
    assert.equal(judged.action, 'commit')
    assert.equal(judged.spawns.length, 1)
    assert.deepEqual(judged.then.argv, ['run', 'close'])

    const closed = run(root, [...judged.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.equal(closed.action, 'complete')
    assert.equal(closed.exitCode, 0)
    assert.equal(closed.then, null, 'a terminal step names no continuation')
    assert.match(closed.summary, /SHIP COMPLETE — add-thing/)
    assert.match(closed.summary, /commit: abc1234/)
  } finally {
    cleanup(root)
  }
})

test('a stage marker the implement or commit agent could not write is a banner, never silence', () => {
  // hooks/stage-guard: "the failure is recorded on the run trajectory as a
  // non-fatal warning". The implement, fix-tests and commit agents can only
  // report it as the note the stage line asks for.
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    assert.equal(batch.action, 'run-batch')
    const results = batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    results[0].tasks[0].note = 'stage-marker write failed: EACCES on .claude/ship'
    const recorded = run(root, [...batch.then.argv], { results }).step
    const marker = b => b.startsWith('STAGE MARKER NOT PUBLISHED: stage-marker write failed: EACCES')
    assert.equal((recorded.banners || []).filter(marker).length, 1, 'one banner for the one lane that failed')
    assert.notEqual(recorded.action, 'halt', 'the marker is a guard input, not a gate')

    const judged = run(root, [...recorded.then.argv]).step
    assert.equal(judged.action, 'commit')
    const closed = run(root, [...judged.then.argv], {
      results: [{ ok: true, sha: 'abc1234', note: 'stage-marker write failed: disk full' }]
    }).step
    assert.equal(closed.exitCode, 0)
    assert.match(closed.summary, /STAGE MARKER NOT PUBLISHED: stage-marker write failed: disk full/)
  } finally {
    cleanup(root)
  }
})

test('a note that is not about the stage marker raises no stage-marker banner', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    const results = batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    results[0].tasks[0].note = 'kept the old helper'
    const recorded = run(root, [...batch.then.argv], { results }).step
    assert.ok(!(recorded.banners || []).some(b => b.startsWith('STAGE MARKER NOT PUBLISHED')))
  } finally {
    cleanup(root)
  }
})

// --- step numbers and the inputs that answer them (spec: ship/run-program) ---

const shipFile = (root, name) => JSON.parse(readFileSync(join(root, '.claude/ship', name), 'utf8'))

test('every step carries the next seq in its root, across runs, and the close keeps its own copy', () => {
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    file(root, '.claude/ship/classified.json', CLASSIFIED)
    const batch = run(root, [...started.then.argv]).step
    const recorded = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    const judged = run(root, [...recorded.then.argv]).step
    assert.deepEqual([started.seq, batch.seq, recorded.seq, judged.seq], [1, 2, 3, 4])
    assert.equal(manifestOf(root).seqStart, 1)

    const closed = run(root, [...judged.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.equal(closed.seq, 5)
    assert.equal(shipFile(root, 'last-close.json').seq, 5, 'the close is recoverable from its own copy')
    assert.equal(shipFile(root, 'last-step.json').seq, 4, 'the close leaves the step a halt points at')

    const again = run(root, ['run', 'start', '--change', change]).step
    assert.equal(again.seq, 6, 'a new run continues the count, so an old file answers none of its steps')
    assert.equal(manifestOf(root).seqStart, 6)
  } finally {
    cleanup(root)
  }
})

test('a --results envelope written for an earlier step is refused before anything is recorded', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    assert.equal(batch.seq, 2)
    const ids = batch.lanes.map(lane => lane.map(t => t.id))
    const payload = ids.map(laneOk)
    const tasksPath = join(root, `openspec/changes/${change}/tasks.md`)
    const trajectory = join(root, '.claude/ship/runs', `${manifestOf(root).runId}.jsonl`)
    const before = ['.claude/ship/state.json', '.claude/ship/run.json'].map(p => readFileSync(join(root, p), 'utf8'))
    const tasksBefore = readFileSync(tasksPath, 'utf8')
    const trajectoryBefore = readFileSync(trajectory, 'utf8')

    const stale = runCapturing(root, ['run', 'record-batch'], {
      results: { answers: 1, value: payload },
      expectExit: 1
    })
    assert.equal(stale.step, null, 'a refusal prints no step')
    assert.match(
      stale.stderr,
      /stale input: --results \.claude\/ship\/results\.json answers step 1, the run is at step 2/
    )
    assert.deepEqual(
      ['.claude/ship/state.json', '.claude/ship/run.json'].map(p => readFileSync(join(root, p), 'utf8')),
      before,
      'the refusal changed the run state or the manifest'
    )
    assert.equal(readFileSync(tasksPath, 'utf8'), tasksBefore)
    assert.equal(readFileSync(trajectory, 'utf8'), trajectoryBefore)

    const recorded = run(root, ['run', 'record-batch'], { results: { answers: 2, value: payload } }).step
    assert.equal(recorded.seq, 3)
    assert.deepEqual(recorded.recorded.ok.sort(), ids.flat().sort())
    assert.match(readFileSync(tasksPath, 'utf8'), /- \[x\] 1\.1/)
  } finally {
    cleanup(root)
  }
})

test('a bare --results input is read as before, with no check against seq', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    const recorded = run(root, ['run', 'record-batch'], {
      results: batch.lanes.map(lane => laneOk(lane.map(t => t.id)))
    }).step
    assert.equal(recorded.recorded.failed.length, 0)
  } finally {
    cleanup(root)
  }
})

test('the close takes an envelope from any step of its run and refuses one from before it', () => {
  const { root, change } = repo()
  try {
    toFirstBatch(root, change)
    assert.equal(manifestOf(root).seq, 2)
    file(root, '.claude/ship/host-banners.json', { answers: 0, value: ['HOST NOTE: stale'] })
    const stale = runCapturing(root, ['run', 'close', '--host-banners', '.claude/ship/host-banners.json'], {
      expectExit: 1
    })
    assert.match(stale.stderr, /--host-banners \.claude\/ship\/host-banners\.json answers step 0, this run's steps are 1–2/)

    file(root, '.claude/ship/host-banners.json', { answers: 1, value: ['HOST NOTE: one behind'] })
    const { step } = run(root, ['run', 'close', '--host-banners', '.claude/ship/host-banners.json'])
    assert.match(step.summary, /HOST NOTE: one behind/, 'a driver one step behind the CLI can still close')
    assert.equal(step.seq, 3)
  } finally {
    cleanup(root)
  }
})

// --- every continuation names a real subcommand -----------------------------

test('every then.argv a run emits names a subcommand cli/interlock dispatches', () => {
  // Read the dispatch table the way test/workflows.test.mjs reads it: from the
  // source, so a step naming an argv nobody implements fails here rather than
  // at 2am inside an unattended run.
  const source = readFileSync(BIN, 'utf8')
  const subcommands = new Set(
    [...source.matchAll(/sub === '([a-z-]+)'/g)].map(m => m[1])
  )
  assert.ok(subcommands.size > 5, 'the dispatch table could not be read')

  const { root, change } = repo()
  try {
    const emitted = []
    const started = run(root, ['run', 'start', '--change', change]).step
    emitted.push(started.then.argv)
    file(root, '.claude/ship/classified.json', CLASSIFIED)
    const batch = run(root, [...started.then.argv]).step
    emitted.push(batch.then.argv)
    const recorded = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    emitted.push(recorded.then.argv)
    const judged = run(root, [...recorded.then.argv]).step
    emitted.push(judged.then.argv)

    for (const argv of emitted) {
      assert.equal(argv[0], 'run', `a continuation left the run family: ${argv.join(' ')}`)
      assert.ok(
        subcommands.has(argv[1]),
        `the program emitted \`interlock ${argv.join(' ')}\`, and cli/interlock dispatches no ` +
          `"${argv[1]}" subcommand`
      )
    }
  } finally {
    cleanup(root)
  }
})

// --- briefings (design D2) --------------------------------------------------

test('every spawn carries a briefing file whose first-line hash matches its text', () => {
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    file(root, '.claude/ship/classified.json', CLASSIFIED)
    const batch = run(root, [...started.then.argv]).step

    for (const step of [started, batch]) {
      for (const s of step.spawns) {
        const body = readFileSync(join(root, s.promptPath), 'utf8')
        const [header, ...rest] = body.split('\n')
        assert.equal(
          header,
          BRIEFING_HEADER(s.label, s.promptSha256),
          `${s.label}'s briefing does not declare its own label and hash on line one`
        )
        const text = rest.join('\n')
        assert.equal(text, s.prompt, `${s.label}'s file and its step disagree about the briefing`)
        assert.equal(
          briefingHash(text),
          s.promptSha256,
          `${s.label}'s declared hash is not the hash of its text — a host that verified it ` +
            `would fail every task closed`
        )
      }
    }
  } finally {
    cleanup(root)
  }
})

test('an implementer briefing is the assembled implementer prompt for its lane', () => {
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    file(root, '.claude/ship/classified.json', CLASSIFIED)
    const batch = run(root, [...started.then.argv]).step
    const lane = batch.lanes[0]
    const tasks = CLASSIFIED.tasks.filter(t => lane.some(l => l.id === t.id))
    const expected = assembleImplementerPrompt({
      change,
      lane: tasks,
      previousHandoffs: [],
      isolateWaves: false,
      solo: batch.mode === 'solo'
    })
    assert.ok(
      batch.spawns[0].prompt.includes(expected),
      'the lane briefing is not the assembled implementer prompt — the CLI is wording its own'
    )
  } finally {
    cleanup(root)
  }
})

test('a lane spawn declares the worker agent, its tools, and its lane model and effort', () => {
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    file(root, '.claude/ship/classified.json', CLASSIFIED)
    const batch = run(root, [...started.then.argv]).step
    const s = batch.spawns[0]
    assert.equal(s.type, 'interlock:worker')
    assert.deepEqual(s.tools, ['Read', 'Write', 'Edit', 'Grep', 'Glob', 'Bash'])
    assert.equal(s.model, 'sonnet', 'a two-task cohesion lane below the opus floor dispatches on sonnet')
    assert.equal(s.effort, 'low', 'and at its hardest task\'s tier effort')
    assert.equal(s.schema.type, 'object', 'a spawn always names the schema its result must satisfy')
  } finally {
    cleanup(root)
  }
})

test('a single-task lane still requests its clamped model', () => {
  const { root, change } = repo('add-thing', {
    tasks: '# Tasks\n\n- [ ] 1.1 A\n- [ ] 1.2 B\n'
  })
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    file(root, '.claude/ship/classified.json', {
      tasks: [
        { id: '1.1', group: 1, description: 'A', tier: 4, model: 'sonnet', isTestTask: false, paths: ['src/a.ts'] },
        { id: '1.2', group: 1, description: 'B', tier: 1, model: 'haiku', isTestTask: false, paths: ['src/b.ts'] }
      ]
    })
    const batch = run(root, [...started.then.argv]).step
    const byLabel = Object.fromEntries(batch.spawns.map(s => [s.label, s.model]))
    assert.equal(byLabel['1.1'], 'sonnet')
    assert.equal(byLabel['1.2'], 'haiku')
  } finally {
    cleanup(root)
  }
})

test('a lane spawn is shown under a title but keyed, briefed and recorded by its label', () => {
  const { root, change } = repo('add-thing', {
    tasks: '# Tasks\n\n- [ ] 1.1 A\n- [ ] 1.2 B\n'
  })
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    file(root, '.claude/ship/classified.json', {
      tasks: [
        { id: '1.1', group: 1, description: 'Add the relaunch guard', tier: 4, model: 'sonnet', isTestTask: false, paths: ['src/a.ts'] },
        { id: '1.2', group: 1, description: 'B', tier: 1, model: 'haiku', isTestTask: false, paths: ['src/b.ts'] }
      ]
    })
    const batch = run(root, [...started.then.argv]).step
    const lane = batch.spawns.find(s => s.label === '1.1')
    assert.equal(lane.title, 'task 1.1 · Add the relaunch guard')
    assert.ok(lane.promptPath.endsWith('/1.1.md'), `the briefing file is named by the label, not the title: ${lane.promptPath}`)
    const header = readFileSync(join(root, lane.promptPath), 'utf8').split('\n')[0]
    assert.equal(header, BRIEFING_HEADER('1.1', lane.promptSha256))
  } finally {
    cleanup(root)
  }
})

test('a briefing stays inside the briefings directory whatever its label carries', () => {
  // A lane's label is built from planner-returned task ids, and nothing
  // upstream checks their shape.
  const root = mkdtempSync(join(tmpdir(), 'interlock-briefing-name-'))
  try {
    for (const label of ['1.1', '1.1+2', 'plan-waves', 'remediate-1']) {
      assert.equal(writeBriefing(root, label, 'x').promptPath, join(BRIEFINGS_DIR, `${label}.md`), `${label} was renamed`)
    }
    const hostile = ['../../escape', '/abs/escape', '..', '.hidden', 'a/b', 'a\\b']
    const written = hostile.map(label => writeBriefing(root, label, label).promptPath)
    for (const [i, path] of written.entries()) {
      assert.equal(dirname(join(root, path)), join(root, BRIEFINGS_DIR), `${hostile[i]} was written at ${path}`)
      assert.ok(!basename(path).startsWith('.'), `${hostile[i]} was written as a hidden file: ${path}`)
    }
    assert.equal(new Set(written).size, written.length, `two labels that clean alike shared one file: ${written.join(', ')}`)
    assert.ok(!existsSync(join(root, 'escape.md')), 'a label climbed out of the briefings directory')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a four-task lane with no result costs one failure and ticks nothing', () => {
  const ids = ['1.1', '1.2', '1.3', '1.4']
  const lane = ids.map(id => ({
    id,
    group: 1,
    description: id,
    tier: 2,
    model: 'sonnet',
    isTestTask: false,
    paths: [`src/${id}.ts`]
  }))
  const outcomes = laneOutcomes(lane, null)
  assert.equal(outcomes[0].outcome, 'failed')
  assert.equal(outcomes[0].error, 'agent returned no result')
  assert.deepEqual(
    outcomes.slice(1).map(o => o.outcome),
    ['not-attempted', 'not-attempted', 'not-attempted']
  )

  const { root, change } = repo('add-thing', {
    tasks: `# Tasks\n\n${ids.map(id => `- [ ] ${id} Do ${id}`).join('\n')}\n`
  })
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    file(root, '.claude/ship/classified.json', { tasks: lane })
    const batch = run(root, [...started.then.argv]).step
    assert.equal(batch.lanes[0].length, 4)
    run(root, [...batch.then.argv], { results: [null] })
    const state = JSON.parse(readFileSync(join(root, '.claude/ship/state.json'), 'utf8'))
    assert.equal(state.failures.length, 1)
    assert.equal(state.failures[0].error, 'agent returned no result')
    assert.deepEqual(state.completed, [])
    assert.equal(state.halt, null, 'one lost agent is under the halt threshold')
    const tasks = readFileSync(join(root, `openspec/changes/${change}/tasks.md`), 'utf8')
    assert.doesNotMatch(tasks, /- \[x\]/)
  } finally {
    cleanup(root)
  }
})

test('a lane result that omits an outcome still fails every task', () => {
  const lane = [
    { id: '1.1', tier: 2, model: 'sonnet' },
    { id: '1.2', tier: 2, model: 'sonnet' }
  ]
  const outcomes = laneOutcomes(lane, { tasks: [{ id: '1.1', outcome: 'ok' }] })
  assert.ok(outcomes.every(o => o.outcome === 'failed'))
  assert.equal(outcomes.length, 2)
})

// --- the flags, decided by the CLI ------------------------------------------

test('--apply-only closes at done rather than verifying or committing', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change, ['--apply-only'])
    const recorded = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    assert.equal(recorded.action, 'close')
    assert.deepEqual(recorded.then.argv, ['run', 'close'])
    assert.equal(recorded.spawns.length, 0, 'apply-only spawns nothing after the waves')

    const closed = run(root, ['run', 'close']).step
    assert.match(closed.summary, /--apply-only: stopped after the waves/)
  } finally {
    cleanup(root)
  }
})

test('--no-commit closes after the final judge instead of spawning a committer', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change, ['--no-commit'])
    const recorded = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    const judged = run(root, [...recorded.then.argv]).step
    assert.equal(judged.action, 'close')
    assert.equal(judged.spawns.length, 0)
    const closed = run(root, [...judged.then.argv]).step
    assert.match(closed.summary, /--no-commit: everything ran, the commit is yours/)
  } finally {
    cleanup(root)
  }
})

// --- the strict tail (emit-strict-tail-from-cli) ----------------------------
//
// Every assertion below drives the real program: the review "agent" is this
// file writing findings.json and verdicts.json, and every count, round and
// halt comes back from `interlock run` adjudicating those files. Nothing here
// asserts a number an agent reported about itself, because the program never
// reads one.

/**
 * A findings/verdicts pair the CLI adjudicates to the shape asked for.
 *
 * Evidence cites `README.md:1`, which the lane result reports as changed and
 * which the repo's own git status therefore carries: a dismissal whose
 * citation is NOT in the observed diff is rejected by the evidence gate and
 * the finding survives — so a fixture citing a path nothing touched would
 * silently invert every count below.
 */
function reviewFiles({ blockers = 0, warnings = 0, dismissed = 0, dimension = 'language' } = {}) {
  const raised = []
  const verdicts = []
  const add = (title, severity, isReal) => {
    raised.push({ severity, file: 'README.md', line: 1, title, description: `${title} here`, suggestion: 'fix it' })
    for (const i of [1, 2]) {
      verdicts.push({
        findingTitle: title,
        file: 'README.md',
        isReal,
        confidence: 0.9,
        reasoning: `skeptic ${i}`,
        evidence: 'README.md:1',
        refinedSeverity: isReal ? severity : 'dismiss',
        qualityScore: 4,
        severityScore: isReal ? 4 : 1
      })
    }
  }
  for (let i = 0; i < blockers; i++) add(`blocker ${i + 1}`, 'blocker', true)
  for (let i = 0; i < warnings; i++) add(`warning ${i + 1}`, 'warning', true)
  for (let i = 0; i < dismissed; i++) add(`dismissed ${i + 1}`, 'warning', false)
  return { findings: [{ dimension, findings: raised }], verdicts }
}

/** Write what a FIXING ROUND rewrites: the two work files a round's worker owns. */
function writeReview(root, shape) {
  const { findings, verdicts } = reviewFiles(shape)
  file(root, '.claude/ship/findings.json', findings)
  file(root, '.claude/ship/verdicts.json', verdicts)
}

// --- the first review is a fan-out (fan-out-the-strict-ship-review) ----------
//
// One reviewer per selected dimension writes `<DIMENSIONS_DIR>/<dimension>.json`
// and one skeptic per prompt writes `<SKEPTICS_DIR>/<label>.json`, where the
// label is `skeptic-<F-id>-<role>`. `run found` folds the first, `run reviewed`
// the second. A fixing round is not fanned out: its worker still rewrites the
// two work files, which `writeReview` above writes.

const DIMENSIONS_DIR = '.claude/ship/review/dimensions'
const SKEPTICS_DIR = '.claude/ship/review/skeptics'
const SKEPTIC_ROLES = ['refute', 'second-opinion']

/** The label of the skeptic spawn that judges one finding in one role. */
const skepticLabel = (finding, role) => `skeptic-${findingId(finding)}-${role}`

/**
 * Write the answer files the first review's agents would have written, from a
 * findings list (`[{ dimension, findings }]`, a ledger's `coverage` kept when it
 * has one) and the flat verdict list a pair of skeptics would have returned.
 *
 * Every selected dimension answers, under its own name: the ledgers of that
 * name, or an empty one that ran and found nothing. A ledger under a dimension
 * the run did not select is a fixture defect, so it fails here by name. Each
 * finding's verdicts go to its two skeptics' files by position, the first to
 * `refute` and the second to `second-opinion`.
 *
 * @param {{ omitDimensions?: string[], omitSkeptics?: string[] }} [opts]
 *   dimensions or skeptic labels that write nothing
 */
function writeFanoutFiles(root, ledgers, verdicts, { omitDimensions = [], omitSkeptics = [] } = {}) {
  const selected = manifestOf(root).reviewDimensions.selected
  for (const ledger of ledgers) {
    assert.ok(selected.includes(ledger.dimension), `fixture: ${ledger.dimension} was not selected (${selected.join(', ')})`)
  }
  for (const dimension of selected) {
    if (omitDimensions.includes(dimension)) continue
    const mine = ledgers.filter(l => l.dimension === dimension)
    const coverage = mine.find(l => l.coverage)?.coverage
    file(root, `${DIMENSIONS_DIR}/${dimension}.json`, {
      dimension,
      findings: mine.flatMap(l => l.findings),
      ...(coverage ? { coverage } : {})
    })
  }
  const byFinding = new Map()
  for (const v of verdicts) {
    const id = findingId({ file: v.file, title: v.findingTitle })
    byFinding.set(id, [...(byFinding.get(id) || []), v])
  }
  for (const [id, list] of byFinding) {
    SKEPTIC_ROLES.forEach((role, r) => {
      const label = `skeptic-${id}-${role}`
      if (!omitSkeptics.includes(label)) file(root, `${SKEPTICS_DIR}/${label}.json`, list.filter((_, i) => i % 2 === r))
    })
  }
}

/** Write what the first review's reviewers and skeptics would have written for `shape`. */
function writeFanout(root, shape, opts) {
  const { findings, verdicts } = reviewFiles(shape)
  writeFanoutFiles(root, findings, verdicts, opts)
}

/**
 * Follow a review step to its adjudication: `run found` with a result per
 * reviewer, then `run reviewed` with a result per skeptic when `run found`
 * emitted a skeptics step. What comes back is the last call's, so a caller reads
 * the remediation, the final verification or the halt the adjudication chose.
 */
function finishReview(root, review, { env } = {}) {
  const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })), env })
  if (found.step.action !== 'skeptics') return found
  return run(root, [...found.step.then.argv], { results: found.step.spawns.map(() => ({ ok: true })), env })
}

/**
 * Drive start → classify → batch → record-batch under the given flags.
 *
 * The lane result claims `README.md` was changed, so the stub writes it. The
 * claim used to be free — nothing read it — and it stopped being free when the
 * tail started adjudicating against the run's OBSERVED diff: a dismissal citing
 * `README.md:1` is REJECTED unless git actually reports that path, and the
 * finding survives. An implementer that implements nothing is not the fixture
 * these assertions need.
 */
function toTail(root, change, startFlags) {
  const batch = toFirstBatch(root, change, startFlags)
  writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
  return run(root, [...batch.then.argv], {
    results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
  }).step
}

test('a strict run emits review, remediation, the verdict, verification, handoff, commit, close', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--strict'])
    assert.equal(review.action, 'review')
    // One spawn per selected dimension, each its own reviewer in its own context
    // (spec: ship/run-program, "emit the review, remediation and handoff steps").
    const selected = manifestOf(root).reviewDimensions.selected
    assert.deepEqual(
      review.spawns.map(sp => sp.label),
      selected.map(dimension => `review-${dimension}`),
      'one reviewer per selected dimension, labelled by it'
    )
    assert.ok(selected.length >= REVIEW_DEPTH.strict.dimensions.length, 'the published always-on set is selected')
    for (const sp of review.spawns) assert.equal(sp.kind, 'review', sp.label)
    assert.deepEqual(review.then.argv, ['run', 'found'], 'the review continues to the fold, not to the adjudication')

    // One blocker raised: `run found` folds the reviewers' answers and emits the
    // skeptics step; `run reviewed` folds the skeptics' verdicts and plans round
    // one, which has something to fix.
    writeFanout(root, { blockers: 1 })
    const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    assert.equal(found.action, 'skeptics')
    assert.deepEqual(found.then.argv, ['run', 'reviewed'])
    const round1 = run(root, [...found.then.argv], { results: found.spawns.map(() => ({ ok: true })) }).step
    assert.equal(round1.action, 'remediate')
    assert.equal(round1.round, 1)
    assert.deepEqual(round1.then.argv, ['run', 'remediated', '--round', '1'])

    // The fixer cleared it. Nothing is left to spend the rest of the budget on,
    // so the next step is the verdict rather than another fixing round.
    writeReview(root, {})
    const verdict = run(root, [...round1.then.argv], { results: [{ ok: true }] }).step
    assert.equal(verdict.action, 'verdict')
    assert.equal(verdict.round, LIMITS.remediationRounds + 1)

    const verified = run(root, [...verdict.then.argv], { results: [{ ok: true }] }).step
    assert.equal(verified.action, 'verify-final')

    const handoff = run(root, [...verified.then.argv]).step
    assert.equal(handoff.action, 'handoff')
    assert.equal(handoff.spawns.length, 1)
    assert.deepEqual(handoff.then.argv, ['run', 'commit'])

    const commit = run(root, [...handoff.then.argv], {
      results: [{ ok: true, manualTestPlan: false, skipReason: 'backend only', scenariosChecked: 0 }]
    }).step
    assert.equal(commit.action, 'commit')
    assert.deepEqual(commit.then.argv, ['run', 'close'])

    const closed = run(root, [...commit.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.equal(closed.action, 'complete')
    assert.equal(closed.exitCode, 0)
    assert.doesNotMatch(closed.summary, /LEAN SHIP/, 'a strict run skipped nothing')
    assert.match(closed.summary, /review: 1 raised/)
    assert.match(closed.summary, /remediation:/)
  } finally {
    cleanup(root)
  }
})

test('each reviewer\'s briefing inlines its own dimension\'s criteria and the policy prose, and no other dimension\'s', () => {
  const { root, change } = repo()
  try {
    file(
      root,
      'REVIEW.md',
      '# Review policy\n\n## What "Important" means\n\nIn this repo, a naming nit is a suggestion.\n'
    )
    const review = toTail(root, change, ['--review'])
    const selected = manifestOf(root).reviewDimensions.selected
    for (const name of REVIEW_DEPTH.strict.dimensions) {
      assert.ok(selected.includes(name), `${name} is on the published always-on set`)
    }
    assert.equal(review.spawns.length, selected.length)
    for (const spawn of review.spawns) {
      const name = spawn.label.replace(/^review-/, '')
      const briefing = readFileSync(join(root, spawn.promptPath), 'utf8')
      assert.match(briefing, new RegExp(`^# Dimension: ${name}$`, 'm'), `${name}'s briefing opens its own rubric`)
      // The criteria themselves, not just the heading: a heading with nothing
      // under it is exactly the failure inlining exists to remove.
      const rubric = readFileSync(join(ROOT, 'skills', 'review-code', 'dimensions', `${name}.md`), 'utf8').trim()
      assert.ok(briefing.includes(rubric), `the ${name} criteria were not inlined`)
      for (const other of selected.filter(d => d !== name)) {
        assert.doesNotMatch(briefing, new RegExp(`^# Dimension: ${other}$`, 'm'), `${name}'s briefing carries ${other}'s criteria`)
      }
      assert.match(briefing, /In this repo, a naming nit is a suggestion\./)
      assert.match(briefing, /REPOSITORY REVIEW POLICY/)
      // It names the one file it writes, and only that one.
      assert.ok(briefing.includes(`${DIMENSIONS_DIR}/${name}.json`), `${name}'s briefing does not name its answer file`)
      assert.ok(
        !briefing.includes(`${DIMENSIONS_DIR}/${selected.find(d => d !== name)}.json`),
        `${name}'s briefing names another reviewer's answer file`
      )
      // And the agent is not asked to run the command that used to adjudicate it.
      assert.doesNotMatch(briefing, /interlock (review|remediate|surface|conformance)\b/)
    }
  } finally {
    cleanup(root)
  }
})

test('a dimension whose criteria cannot be read is named in the briefing and bannered', () => {
  // The rubrics are the PLUGIN's files, not the target repo's, so the only way
  // to reach the unreadable case is to make one unreadable. Done against a COPY
  // of the plugin rather than by deleting the shipped file: `node --test` runs
  // test files in parallel, and a rubric that vanishes for 300ms would be a
  // race every other suite could lose.
  const { root, change } = repo()
  const plugin = mkdtempSync(join(tmpdir(), 'interlock-plugin-'))
  try {
    cpSync(join(ROOT, 'package.json'), join(plugin, 'package.json'))
    for (const dir of ['cli', 'lib']) cpSync(join(ROOT, dir), join(plugin, dir), { recursive: true })
    cpSync(
      join(ROOT, 'skills', 'review-code', 'dimensions'),
      join(plugin, 'skills', 'review-code', 'dimensions'),
      { recursive: true, filter: src => !src.endsWith(`${sep}qa.md`) }
    )

    const batch = toFirstBatch(root, change, ['--review'])
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
    file(
      root,
      '.claude/ship/results.json',
      batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    )
    const step = JSON.parse(
      execFileSync(
        process.execPath,
        [join(plugin, 'cli', 'interlock'), 'run', 'record-batch', '--results', '.claude/ship/results.json', '--json'],
        { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      )
    )

    assert.equal(step.action, 'review')
    // The reviewer is still dispatched: a synthesized header, and the sentence
    // that it works from the name alone.
    const qa = step.spawns.find(sp => sp.label === 'review-qa')
    assert.ok(qa, `no review-qa spawn: ${step.spawns.map(sp => sp.label)}`)
    const briefing = readFileSync(join(root, qa.promptPath), 'utf8')
    assert.match(briefing, /^# Dimension: qa$/m)
    assert.match(briefing, /works from the dimension name alone/)
    assert.ok(
      (step.banners || []).some(b => b.startsWith('REVIEW RUBRIC UNAVAILABLE: qa')),
      `no REVIEW RUBRIC UNAVAILABLE banner for qa: ${JSON.stringify(step.banners)}`
    )
    // The other reviewers are unaffected: one unreadable file degrades one of them.
    const language = readFileSync(join(root, step.spawns.find(sp => sp.label === 'review-language').promptPath), 'utf8')
    assert.doesNotMatch(language, /works from the dimension name alone/)
    assert.match(language, /^# Dimension: language$/m)
  } finally {
    rmSync(plugin, { recursive: true, force: true })
    cleanup(root)
  }
})

test('blockers surviving the verdict halt the run, and no commit is ever emitted', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--strict'])
    writeFanout(root, { blockers: 1 })
    let step = finishReview(root, review).step

    // Every fixing round leaves the blocker standing, so the budget runs out.
    const actions = []
    while (step.action === 'remediate' || step.action === 'verdict') {
      actions.push(step.action)
      writeReview(root, { blockers: 1 })
      step = run(root, [...step.then.argv], { results: [{ ok: true }] }).step
    }
    assert.deepEqual(
      actions,
      [...Array(LIMITS.remediationRounds).fill('remediate'), 'verdict'],
      'rounds 1..cap fix, and the round after the cap is the verdict'
    )
    assert.equal(step.action, 'halt')
    assert.match(
      step.reason,
      /1 unresolved blocker/,
      `the halt must name the surviving count: ${step.reason}`
    )
    assert.deepEqual(step.then.argv, ['run', 'close', '--halt', step.reason])

    const closed = run(root, [...step.then.argv], { expectExit: 1 }).step
    assert.equal(closed.action, 'halt')
    assert.match(closed.summary, /SHIP HALTED/)
  } finally {
    cleanup(root)
  }
})

test('raising the remediation cap buys one more fixing round, with no driver change', async () => {
  // The property a literal silently breaks. Driven IN-PROCESS with the cap
  // raised on the live `LIMITS` object: patching lib/limits.mjs on disk would
  // be visible to every other test file `node --test` is running in parallel,
  // and a cap that flickers under other suites is a worse defect than the one
  // being tested for. Each test file is its own process, so a mutation here is
  // seen by this file alone and restored in `finally`.
  const { root, change } = repo()
  const cap = LIMITS.remediationRounds
  const ctx = {
    root,
    warn: () => {},
    // The only dep the tail path reaches for. Stubbed to the set the lane
    // actually wrote, which is what git would report.
    deps: { observedChangedPaths: () => ['README.md'] }
  }
  try {
    // Reach the review step through the CLI, so the manifest, the wave state
    // and the trajectory are the real ones.
    const review = toTail(root, change, ['--review'])
    assert.equal(review.action, 'review')

    // The fold is a second in-process entry point beside `runReviewed`. It is
    // imported here rather than at the top of the file so that a program without
    // it fails this test alone, not every test in the file.
    const { runFound } = await import('../../lib/run.mjs')

    LIMITS.remediationRounds = cap + 1
    writeFanout(root, { blockers: 1 })
    let step = runFound(ctx, { results: review.spawns.map(() => ({ ok: true })) })
    assert.equal(step.action, 'skeptics')
    step = runReviewed(ctx, { results: step.spawns.map(() => ({ ok: true })) })
    let fixRounds = 0
    while (step.action === 'remediate') {
      fixRounds += 1
      writeReview(root, { blockers: 1 })
      step = runRemediated(ctx, { round: step.round, results: [{ ok: true }] })
    }
    assert.equal(fixRounds, cap + 1, 'one more fixing round than the unraised cap allows')
    assert.equal(step.action, 'verdict')
    assert.equal(step.round, cap + 2, 'and the verdict round moved with the cap')
  } finally {
    LIMITS.remediationRounds = cap
    cleanup(root)
  }
})

test('a clean review skips remediation entirely and goes straight to final verification', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    writeFanout(root, { dismissed: 1 })
    const next = finishReview(root, review).step
    assert.equal(next.action, 'verify-final', 'nothing survived, so no round is worth spending')
  } finally {
    cleanup(root)
  }
})

test('--handoff alone emits the handoff step and never a review', () => {
  const { root, change } = repo()
  try {
    const step = toTail(root, change, ['--handoff'])
    assert.equal(step.action, 'verify-final', 'nothing to review, so the waves go straight to verification')

    const handoff = run(root, [...step.then.argv]).step
    assert.equal(handoff.action, 'handoff')
    const briefing = readFileSync(join(root, handoff.spawns[0].promptPath), 'utf8')
    assert.match(briefing, /manual test plan/i)
    // Conformance is off, so no scenario checklist is asked for.
    assert.doesNotMatch(briefing, /Spec conformance/)
    assert.equal(handoff.scenarios, null)
  } finally {
    cleanup(root)
  }
})

test('a reviewer cannot add a dimension: an answer file nobody was briefed for is never read', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    assert.ok(
      review.spawns.every(sp => /^review-/.test(sp.label) && sp.label !== 'review-security'),
      'a docs+README diff selects neither optional dimension'
    )
    // Every briefed reviewer finds nothing; an unbriefed one's file holds a blocker.
    writeFanout(root, {})
    file(root, `${DIMENSIONS_DIR}/security.json`, {
      dimension: 'security',
      findings: reviewFiles({ blockers: 1 }).findings[0].findings
    })
    const next = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    assert.equal(next.action, 'verify-final', 'nothing briefed raised anything, so nothing is judged or fixed')

    const manifest = manifestOf(root)
    assert.equal(manifest.reviewDimensions.added, undefined, 'the agent-added channel has no writer')
    assert.ok(!manifest.reviewDimensions.ran.includes('security'))
    assert.equal(manifest.review.counts.raised, 0, 'the unbriefed file\'s finding was not adjudicated')
  } finally {
    cleanup(root)
  }
})

test('an answer under another dimension\'s name is bannered as mismatched, recorded as not run, and not folded', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    // `language` raises a warning, so the skeptics step exists to carry the banners.
    writeFanout(root, { warnings: 1 })
    file(root, `${DIMENSIONS_DIR}/qa.json`, {
      dimension: 'language',
      findings: reviewFiles({ blockers: 1 }).findings[0].findings
    })
    const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    assert.equal(found.action, 'skeptics')
    assert.ok(
      (found.banners || []).some(b => b === 'REVIEW ANSWER MISMATCHED: qa wrote language'),
      `no mismatch banner: ${JSON.stringify(found.banners)}`
    )

    const dims = manifestOf(root).reviewDimensions
    assert.ok(!dims.ran.includes('qa'))
    assert.deepEqual(dims.notRun.map(d => d.name), ['qa'])
    assert.match(dims.notRun[0].reason, /language/)
    assert.equal(dims.completed, false)
    // Only the warning `language` raised is briefed to skeptics, not qa's blocker.
    assert.equal(found.spawns.length, 2, 'one pair, for the one folded finding')
  } finally {
    cleanup(root)
  }
})

test('run close records the autonomy outcome for a strict run and nothing for a lean one', () => {
  const ladder = root => JSON.parse(readFileSync(join(root, '.claude', 'autonomy.json'), 'utf8'))

  // Clean strict run: zero blockers.
  const clean = repo()
  try {
    const review = toTail(clean.root, clean.change, ['--strict'])
    writeFanout(clean.root, { dismissed: 1 })
    finishReview(clean.root, review)
    run(clean.root, ['run', 'close'], { results: [{ ok: true, sha: 'abc1234' }] })
    const entry = ladder(clean.root)['review-code']
    assert.equal(entry.runs, 1)
    assert.equal(entry.blockers_caught, 0)
  } finally {
    cleanup(clean.root)
  }

  // Halted strict run: what was adjudicated is still recorded.
  const halted = repo()
  try {
    const review = toTail(halted.root, halted.change, ['--strict'])
    writeFanout(halted.root, { blockers: 1 })
    finishReview(halted.root, review)
    run(halted.root, ['run', 'close', '--halt', 'unresolved blockers'], { expectExit: 1 })
    assert.equal(ladder(halted.root)['review-code'].blockers_caught, 1)
  } finally {
    cleanup(halted.root)
  }

  // Lean run: nothing at all.
  const lean = repo()
  try {
    toTail(lean.root, lean.change, [])
    run(lean.root, ['run', 'close'])
    assert.throws(() => ladder(lean.root), 'a lean run reviewed nothing and must write no ladder entry')
  } finally {
    cleanup(lean.root)
  }
})

test('a strict close whose ladder file is unreadable says so and still records the run once the file is moved aside', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--strict'])
    writeFanout(root, { dismissed: 1 })
    finishReview(root, review)
    file(root, '.claude/autonomy.json', '{ not json')
    const closed = run(root, ['run', 'close'], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.ok(
      closed.banners.some(b => b.startsWith('AUTONOMY RECORD UNREADABLE:') && b.includes('counters restarted')),
      `the ladder's own warning reaches the close: ${JSON.stringify(closed.banners)}`
    )
    assert.ok(!startsWithAny(closed.banners, 'AUTONOMY RECORD NOT WRITTEN'), 'it was written, after the move')
    assert.match(closed.summary, /AUTONOMY RECORD UNREADABLE/, 'and the summary says so')
    assert.deepEqual(manifestOf(root).autonomy, { path: 'review-code', blockers: 0 })
    const ladder = JSON.parse(readFileSync(join(root, '.claude', 'autonomy.json'), 'utf8'))
    assert.equal(ladder['review-code'].runs, 1)
    assert.ok(
      readdirSync(join(root, '.claude')).some(name => name.startsWith('autonomy.json.unreadable-')),
      'the unreadable file was kept aside, not destroyed'
    )
  } finally {
    cleanup(root)
  }
})

test('a strict close that could not write the ladder says AUTONOMY RECORD NOT WRITTEN and claims no record', {
  skip: typeof process.getuid === 'function' && process.getuid() === 0 ? 'root ignores directory modes' : false
}, () => {
  const { root, change } = repo()
  const dotClaude = join(root, '.claude')
  try {
    const review = toTail(root, change, ['--strict'])
    writeFanout(root, { dismissed: 1 })
    finishReview(root, review)
    file(root, '.claude/autonomy.json', '{ not json')
    for (const dir of ['learning', 'metrics', 'handoff']) mkdirSync(join(dotClaude, dir), { recursive: true })
    // `.claude` cannot take a new entry, so the unreadable file cannot be moved
    // aside; the ladder leaves it where it is and records nothing.
    chmodSync(dotClaude, 0o500)
    let closed
    try {
      closed = runAny(root, ['run', 'close'], { results: [{ ok: true, sha: 'abc1234' }] }).step
    } finally {
      chmodSync(dotClaude, 0o700)
    }
    assert.ok(closed, 'the close printed a step')
    assert.ok(
      closed.banners.some(b => b.startsWith('AUTONOMY RECORD UNREADABLE:') && b.includes('this run was not recorded')),
      `the ladder's warning reaches the close: ${JSON.stringify(closed.banners)}`
    )
    assert.ok(
      closed.banners.some(b => b.startsWith('AUTONOMY RECORD NOT WRITTEN:') && b.includes('could not be moved aside')),
      `and the close says nothing was written: ${JSON.stringify(closed.banners)}`
    )
    assert.equal(manifestOf(root).autonomy ?? null, null, 'the manifest does not claim a record that was not written')
    assert.equal(readFileSync(join(dotClaude, 'autonomy.json'), 'utf8'), '{ not json', 'the unreadable file was left alone')
  } finally {
    try {
      chmodSync(dotClaude, 0o700)
    } catch {
      // already restored
    }
    cleanup(root)
  }
})

test('the commit briefing of a strict run carries no autonomy instruction', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--strict'])
    writeFanout(root, { dismissed: 1 })
    const verified = finishReview(root, review).step
    const handoff = run(root, [...verified.then.argv]).step
    const commit = run(root, [...handoff.then.argv], { results: [{ ok: true }] }).step
    assert.equal(commit.action, 'commit')
    const briefing = readFileSync(join(root, commit.spawns[0].promptPath), 'utf8')
    assert.doesNotMatch(briefing, /autonomy|ladder|blockers/i)
  } finally {
    cleanup(root)
  }
})

test('a tail continuation called out of sequence is refused like any other', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    assert.deepEqual(review.then.argv, ['run', 'found'])
    // The verdict's continuation, called while the program is waiting for the
    // review's. Skipping ahead would adjudicate a round that never ran.
    const { code } = run(root, ['run', 'remediated', '--round', '1'], { expectExit: 1 })
    assert.equal(code, 1)
    // The adjudication's continuation, called while the program waits for the
    // fold: the skeptics step would never be emitted and no verdict file read.
    const skipped = runAny(root, ['run', 'reviewed'], { results: [{ ok: true }] })
    assert.equal(skipped.code, 1)
    assert.match(skipped.stderr + JSON.stringify(skipped.step), /out of sequence[\s\S]*run found/)
  } finally {
    cleanup(root)
  }
})

test('run reviewed without a run found record halts naming run found and reads no verdicts file an earlier run left', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    // An earlier run's work files and this run's skeptic files are all on disk;
    // the program was never told the reviewers' answers were folded.
    writeFanout(root, { blockers: 1 })
    writeReview(root, { blockers: 1 })
    setManifest(root, { lastThen: null })
    const halted = runAny(root, ['run', 'reviewed'], { results: [{ ok: true }] }).step
    assert.equal(halted.action, 'halt')
    assert.match(halted.reason, /run found/)
    assert.equal(manifestOf(root).review, undefined, 'nothing was adjudicated from the work files left behind')
    assert.equal(review.action, 'review')
  } finally {
    cleanup(root)
  }
})

// --- run found: the fold, and the skeptics step ------------------------------

/** `inherit` where the routing holds null, the way the wave banner prints it. */
const routingText = r => `${r.model ?? 'inherit'}/${r.effort ?? 'inherit'}`

test('run found folds the reviewers and emits one skeptic spawn per prompt, each writing its own verdict file', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    const reviewers = review.spawns.length
    const wave = resolveRouting('review-dimension', process.env, { depth: 'strict' })
    const judges = resolveRouting('review-skeptic', process.env)
    const waveRow = b => new RegExp(`^REVIEW WAVE: ${reviewers} reviewers \\(.+\\), \\d+ skeptics \\(.+\\)$`).test(String(b))
    // Nothing is counted before the fold, so the review step says 0 skeptics.
    assert.ok(
      (review.banners || []).includes(`REVIEW WAVE: ${reviewers} reviewers (${routingText(wave)}), 0 skeptics (${routingText(judges)})`),
      `no wave banner on the review step: ${JSON.stringify(review.banners)}`
    )

    writeFanout(root, { blockers: 1, warnings: 1 })
    const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    assert.equal(found.action, 'skeptics')
    assert.deepEqual(found.then.argv, ['run', 'reviewed'])

    const { findings } = reviewFiles({ blockers: 1, warnings: 1 })
    const raised = findings[0].findings.map(f => ({ file: f.file, title: f.title }))
    const expected = raised.flatMap(f => SKEPTIC_ROLES.map(role => skepticLabel(f, role)))
    assert.deepEqual(found.spawns.map(sp => sp.label).sort(), [...expected].sort(), 'a refuter and a second opinion per finding')
    for (const sp of found.spawns) {
      assert.equal(sp.kind, 'skeptic', sp.label)
      const briefing = readFileSync(join(root, sp.promptPath), 'utf8')
      // The one file it writes is named, and no other skeptic's is.
      assert.ok(briefing.includes(`${SKEPTICS_DIR}/${sp.label}.json`), `${sp.label}: its own verdict file is not named`)
      for (const other of expected.filter(l => l !== sp.label)) {
        assert.ok(!briefing.includes(`${SKEPTICS_DIR}/${other}.json`), `${sp.label} was told about ${other}'s file`)
      }
    }

    // Four skeptics are counted now, and the step says what they spend.
    assert.ok(
      (found.banners || []).includes(`REVIEW WAVE: ${reviewers} reviewers (${routingText(wave)}), 4 skeptics (${routingText(judges)})`),
      `no wave banner on the skeptics step: ${JSON.stringify(found.banners)}`
    )
    assert.ok((review.banners || []).some(waveRow) && (found.banners || []).some(waveRow))

    // The findings work file holds the readable ledgers, and the manifest says all of them ran.
    const folded = JSON.parse(readFileSync(join(root, '.claude/ship/findings.json'), 'utf8'))
    assert.equal(folded.length, manifestOf(root).reviewDimensions.selected.length)
    assert.deepEqual(manifestOf(root).reviewDimensions.notRun, [])
    assert.equal(manifestOf(root).reviewDimensions.completed, true)
  } finally {
    cleanup(root)
  }
})

test('run found never briefs a skeptic on a finding the review policy excludes, and the adjudication counts it dropped', () => {
  const { root, change } = domainRepo({ graph: false, reviewMd: '# Review policy\n\n## Do Not Report\n\n- docs/\n' })
  try {
    const review = toReview(root, change, ['--review'])
    const { findings, verdicts } = reviewFiles({ blockers: 1 })
    findings[0].findings.push({
      severity: 'blocker',
      file: 'docs/guide.md',
      line: 1,
      title: 'an excluded blocker',
      description: 'on an excluded path',
      suggestion: 'fix it'
    })
    writeFanoutFiles(root, findings, verdicts)
    const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    assert.equal(found.action, 'skeptics')
    assert.deepEqual(
      found.spawns.map(sp => sp.label).sort(),
      SKEPTIC_ROLES.map(role => skepticLabel({ file: 'README.md', title: 'blocker 1' }, role)).sort(),
      'only the finding on a reportable path is judged'
    )
    const excludedId = findingId({ file: 'docs/guide.md', title: 'an excluded blocker' })
    for (const sp of found.spawns) {
      const briefing = readFileSync(join(root, sp.promptPath), 'utf8')
      assert.ok(!briefing.includes(excludedId) && !briefing.includes('an excluded blocker'), `${sp.label} was briefed on it`)
    }
    run(root, [...found.then.argv], { results: found.spawns.map(() => ({ ok: true })) })
    const { counts } = manifestOf(root).review
    assert.equal(counts.droppedByPolicy, 1)
    assert.equal(counts.raised, 2)
  } finally {
    cleanup(root)
  }
})

test('a review that raised nothing to judge adjudicates at once: an empty verdict list and no skeptics step', () => {
  for (const [label, ledgers] of [
    ['nothing raised', []],
    [
      'only suggestions',
      [{ dimension: 'language', findings: [{ severity: 'suggestion', file: 'README.md', line: 1, title: 'a nit', description: 'x', suggestion: 'y' }] }]
    ]
  ]) {
    const { root, change } = repo()
    try {
      const review = toTail(root, change, ['--review'])
      writeFanoutFiles(root, ledgers, [])
      const next = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
      assert.notEqual(next.action, 'skeptics', label)
      assert.equal(next.action, 'verify-final', `${label}: the adjudication's continuation, as run reviewed would return it`)
      assert.deepEqual(JSON.parse(readFileSync(join(root, '.claude/ship/verdicts.json'), 'utf8')), [], label)
      assert.ok(manifestOf(root).review, `${label}: the review was adjudicated`)
    } finally {
      cleanup(root)
    }
  }
})

test('the skeptics step is bounded by the published cap, blockers first, with one per-review pair for the rest', async () => {
  const cap = LIMITS.maxSkepticSpawns
  const { runFound } = await import('../../lib/run.mjs')
  try {
    for (const [blockers, warnings] of [[3, 2], [4, 7]]) {
      const { root, change } = repo()
      try {
        const review = toTail(root, change, ['--review'])
        const ctx = { root, warn: () => {}, deps: { observedChangedPaths: () => ['README.md'] } }
        LIMITS.maxSkepticSpawns = 16
        writeFanout(root, { blockers, warnings })
        const step = runFound(ctx, { results: review.spawns.map(() => ({ ok: true })) })
        assert.equal(step.action, 'skeptics')
        const labels = step.spawns.map(sp => sp.label)
        const capReached = (step.banners || []).filter(b => String(b).startsWith('SKEPTIC CAP REACHED'))
        if (blockers + warnings <= 8) {
          assert.equal(labels.length, 2 * (blockers + warnings), 'two per finding under the cap')
          assert.deepEqual(capReached, [], 'nothing was bounded')
          continue
        }
        assert.equal(labels.length, 16, 'the cap, and no more')
        const { findings } = reviewFiles({ blockers, warnings })
        const judgedEach = findings[0].findings.slice(0, 7)
        const expected = [
          ...judgedEach.flatMap(f => SKEPTIC_ROLES.map(role => skepticLabel(f, role))),
          'skeptic-review-refute',
          'skeptic-review-second-opinion'
        ]
        assert.deepEqual([...labels].sort(), [...expected].sort(), 'a pair for each of the four blockers and the first three warnings, then one pair for the rest')
        assert.deepEqual(capReached, ['SKEPTIC CAP REACHED: 7 of 11 findings judged per finding, 4 judged per review'])
        const perReview = readFileSync(join(root, step.spawns.find(sp => sp.label === 'skeptic-review-refute').promptPath), 'utf8')
        for (const f of findings[0].findings.slice(7)) assert.ok(perReview.includes(f.title), `the shared pair is not briefed on ${f.title}`)
      } finally {
        cleanup(root)
      }
    }
  } finally {
    LIMITS.maxSkepticSpawns = cap
  }
})

// --- the review step's changed line ranges -----------------------------------

test('every reviewer is told the changed line ranges: hunks against the start commit, an untracked file whole', () => {
  const { root, change } = repo()
  try {
    file(root, 'big.txt', Array.from({ length: 12 }, (_, i) => `line ${i + 1}`).join('\n') + '\n')
    commitAll(root, 'a file with room for two hunks')
    const batch = toFirstBatch(root, change, ['--review'])
    const lines = Array.from({ length: 12 }, (_, i) => `line ${i + 1}`)
    lines[1] = 'changed 2'
    lines[8] = 'changed 9'
    writeFileSync(join(root, 'big.txt'), lines.join('\n') + '\n')
    file(root, 'fresh.txt', 'a\nb\nc\n')
    const review = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    assert.equal(review.action, 'review')
    for (const sp of review.spawns) {
      const briefing = readFileSync(join(root, sp.promptPath), 'utf8')
      assert.match(briefing, /^ {2}- big\.txt: 2, 9$/m, `${sp.label}: the tracked file's two hunks`)
      assert.match(briefing, /^ {2}- fresh\.txt: 1-3$/m, `${sp.label}: the untracked file as one whole-file range`)
    }
    assert.deepEqual((review.banners || []).filter(b => String(b).startsWith('REVIEW BASE NOT PINNED')), [])
  } finally {
    cleanup(root)
  }
})

test('a run with no start commit lists the observed paths with no ranges and says the base is not pinned', () => {
  const { root, change } = repo()
  try {
    const review = toReview(root, change, ['--review'], { startSha: null })
    assert.ok((review.banners || []).some(b => String(b).startsWith('REVIEW BASE NOT PINNED')), JSON.stringify(review.banners))
    for (const sp of review.spawns) {
      const briefing = readFileSync(join(root, sp.promptPath), 'utf8')
      assert.match(briefing, /^ {2}- README\.md: no changed lines/m, `${sp.label}: the path, with no ranges`)
      assert.doesNotMatch(briefing, /^ {2}- README\.md: \d/m, `${sp.label}: no range was invented`)
    }
  } finally {
    cleanup(root)
  }
})

// --- run reviewed: the verdicts a skeptic did not write ----------------------

/** A blocker both skeptics would dismiss: the only vote that survives a missing file would dismiss it. */
function dismissedBlocker() {
  const { findings, verdicts } = reviewFiles({ dismissed: 1 })
  for (const f of findings[0].findings) f.severity = 'blocker'
  return { findings, verdicts, id: findingId({ file: 'README.md', title: 'dismissed 1' }) }
}

test('a skeptic that wrote nothing, or not a list, sets aside its pair: the finding survives and the label is named', () => {
  for (const [label, damage] of [
    ['no file', (root, path) => rmSync(join(root, path))],
    ['not a list', (root, path) => file(root, path, { note: 'I could not decide' })]
  ]) {
    const { root, change } = repo()
    try {
      const review = toTail(root, change, ['--review'])
      const { findings, verdicts, id } = dismissedBlocker()
      writeFanoutFiles(root, findings, verdicts)
      const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
      assert.equal(found.action, 'skeptics', label)
      // The second opinion's dismissal is the one verdict that does arrive.
      const missing = `skeptic-${id}-refute`
      const stillThere = `skeptic-${id}-second-opinion`
      damage(root, `${SKEPTICS_DIR}/${missing}.json`)
      assert.ok(existsSync(join(root, SKEPTICS_DIR, `${stillThere}.json`)), `${label}: fixture: the other verdict is on disk`)

      const reviewed = run(root, [...found.then.argv], { results: found.spawns.map(() => ({ ok: true })) }).step
      const banners = [...(reviewed.banners || []), ...(manifestOf(root).banners || [])]
      assert.ok(banners.some(b => String(b).startsWith('SKEPTIC VERDICTS MISSING:') && String(b).includes(missing)), `${label}: ${JSON.stringify(banners)}`)
      assert.ok(!banners.some(b => String(b).startsWith('SKEPTIC VERDICTS MISSING:') && String(b).includes(stillThere)), `${label}: the answered skeptic is not named`)
      assert.equal(reviewed.action, 'remediate', `${label}: one dismissal is not a verdict`)
      assert.equal(manifestOf(root).review.counts.dismissed, 0, label)
      assert.equal(manifestOf(root).review.counts.blockers, 1, label)
      assert.deepEqual(JSON.parse(readFileSync(join(root, '.claude/ship/verdicts.json'), 'utf8')), [], `${label}: both of the pair's verdicts are set aside`)
    } finally {
      cleanup(root)
    }
  }
})

test('run reviewed concatenates every skeptic\'s list into the verdicts work file and says nothing is missing', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    const shape = { blockers: 1, warnings: 1 }
    writeFanout(root, shape)
    const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    const reviewed = run(root, [...found.then.argv], { results: found.spawns.map(() => ({ ok: true })) }).step
    const folded = JSON.parse(readFileSync(join(root, '.claude/ship/verdicts.json'), 'utf8'))
    assert.equal(folded.length, reviewFiles(shape).verdicts.length, 'every verdict of every readable file')
    assert.deepEqual(
      [...(reviewed.banners || []), ...(manifestOf(root).banners || [])].filter(b => String(b).startsWith('SKEPTIC VERDICTS MISSING')),
      []
    )
    assert.equal(reviewed.action, 'remediate')
  } finally {
    cleanup(root)
  }
})

test('a lean run reports what it skipped, so it cannot be mistaken for --strict', () => {
  const { root, change } = repo()
  try {
    toFirstBatch(root, change)
    const closed = run(root, ['run', 'close', '--halt', 'stopped for the test'], { expectExit: 1 }).step
    assert.match(closed.summary, /LEAN SHIP: skipped review, handoff, conformance/)
  } finally {
    cleanup(root)
  }
})

// --- the run-step cap (design D9) -------------------------------------------

test('the run-step cap halts the program and names maxRunSteps', () => {
  const { root, change } = repo()
  try {
    toFirstBatch(root, change)
    // Push the counter to the cap rather than taking 200 real steps: the budget
    // is a manifest field, and what is under test is that exceeding it halts and
    // says which cap it was.
    const manifestPath = join(root, '.claude/ship/run.json')
    const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
    manifest.steps = LIMITS.maxRunSteps
    manifest.lastThen = null
    writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + '\n')

    const halted = run(root, ['run', 'next']).step
    assert.equal(halted.action, 'halt')
    assert.match(halted.reason, /maxRunSteps/)
    assert.match(halted.reason, new RegExp(String(LIMITS.maxRunSteps)))
    assert.deepEqual(
      halted.then.argv.slice(0, 3),
      ['run', 'close', '--halt'],
      'a halt still closes — a run that stopped without a receipt explains nothing'
    )
  } finally {
    cleanup(root)
  }
})

// --- the sequence guard -----------------------------------------------------

test('a run subcommand called out of sequence is refused and names the expected call', () => {
  const { root, change } = repo()
  try {
    run(root, ['run', 'start', '--change', change])
    // The program asked for `run classified`; calling `run record-batch` would
    // record a batch against a run state that does not exist yet.
    let stderr = ''
    try {
      execFileSync(process.execPath, [BIN, 'run', 'record-batch', '--json'], {
        cwd: root,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe']
      })
      assert.fail('an out-of-sequence run subcommand must be refused')
    } catch (err) {
      stderr = err.stderr || ''
      assert.equal(err.status, 1)
    }
    assert.match(stderr, /out of sequence/)
    assert.match(stderr, /run classified/, 'the refusal names the call the program expected')
  } finally {
    cleanup(root)
  }
})

// --- record-batch: what it ticks, folds and says out loud (design D5) -------

test('record-batch neither ticks nor counts a failed lane, and says a lane stopped early', () => {
  const { root, change } = repo('add-thing', {
    tasks: '# Tasks\n\n- [ ] 1.1 First\n- [ ] 1.2 Second\n'
  })
  try {
    const batch = toFirstBatch(root, change)
    const lane = batch.lanes[0].map(t => t.id)
    // The first task failed and the rest of the lane was never attempted — the
    // one outcome that is neither a success nor a charge against the budget.
    const results = [
      {
        tasks: [
          { id: lane[0], outcome: 'failed', error: 'could not build' },
          ...lane.slice(1).map(id => ({ id, outcome: 'not-attempted' }))
        ]
      }
    ]
    const recorded = run(root, [...batch.then.argv], { results }).step

    const tasks = readFileSync(join(root, `openspec/changes/${change}/tasks.md`), 'utf8')
    assert.doesNotMatch(tasks, /- \[x\]/, 'nothing in a failed lane may be ticked')
    if (lane.length > 1) {
      assert.ok(
        (recorded.banners || []).some(b => b.startsWith('LANE STOPPED EARLY:')),
        'an unattempted task is reported, never silently dropped'
      )
    }
  } finally {
    cleanup(root)
  }
})

test('a tick that cannot mark a checkbox is reported rather than swallowed', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    // A read-only tasks.md: the work was done, the checkbox cannot be written.
    // Downstream, an unchecked box is indistinguishable from a failed task, so
    // the run has to say so.
    const tasksPath = join(root, `openspec/changes/${change}/tasks.md`)
    chmodSync(tasksPath, 0o444)
    const recorded = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    chmodSync(tasksPath, 0o644)
    assert.ok(
      (recorded.banners || []).some(b => b.startsWith('TASK TICK FAILED:')),
      `a failed tick must be a banner; got ${JSON.stringify(recorded.banners)}`
    )
  } finally {
    cleanup(root)
  }
})

const runs = root => join(root, '.claude', 'ship', 'runs')

// --- the trajectory is fatal, the outcome corpus is not (spec: ship-run) ----
//
// `.claude/ship/runs` is `fatal: true` in lib/doctor.mjs's STATE_DIRS, and
// `wave-state` in cli/interlock has always exited 1 when its append did not
// land. The live `interlock run` path used to warn and walk on — into the tick
// and into the commit — so a run nobody could reconstruct still ticked boxes
// and shipped. These tests are the difference, and the last of them is the
// other half of the rule: the learning corpus stays non-fatal on purpose.

test('a failed record-batch trajectory append halts before the tick and the commit', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    const results = batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))

    // In-process, so the write failure is injected exactly where the run reads
    // it, and so `ctx.warn` can be observed rather than inferred.
    const warnings = []
    const ctx = {
      root,
      warn: message => warnings.push(message),
      deps: {
        headCommit: () => null,
        observedChangedPaths: () => ['README.md'],
        runMergeLanes: () => ({ status: 'clean', cleanupWarnings: [] }),
        logWaveMutation: (_r, { state }) => ({ step: nextStep(state), ok: false }),
        logAgentSpawns: () => {}
      }
    }
    const step = runRecordBatch(ctx, { results })

    assert.equal(step.action, 'halt', 'a warning is not a gate')
    assert.match(step.reason, /trajectory append failed/)
    assert.match(step.reason, /record-batch/, 'the reason names the site, so the gap can be found')
    assert.deepEqual(step.then.argv, ['run', 'close', '--halt', step.reason], 'a halt still closes')
    assert.ok(warnings.length, 'the failure is still spoken — the halt is the part that is new')

    const tasks = readFileSync(join(root, `openspec/changes/${change}/tasks.md`), 'utf8')
    assert.doesNotMatch(tasks, /- \[x\]/, 'no box is ticked on a run nobody can reconstruct')
  } finally {
    cleanup(root)
  }
})

// The implementer lanes are the majority of every trajectory's agent-spawn
// rows, and they are the one set `logSpawns` deliberately does NOT write — they
// are logged here, through the same writer `wave-state next` uses. `bin/
// interlock` has always exited 1 on this boolean; these two pin that the live
// run path now owes the trajectory the same fatality, at both sites that dispatch.

test('a failed implementer agent-spawn append halts instead of dispatching an unrecorded wave', () => {
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    assert.equal(started.action, 'classify')
    file(root, '.claude/ship/classified.json', CLASSIFIED)

    const warnings = []
    const ctx = {
      root,
      warn: message => warnings.push(message),
      deps: {
        headCommit: () => null,
        observedChangedPaths: () => [],
        runMergeLanes: () => ({ status: 'clean', cleanupWarnings: [] }),
        logWaveMutation: (_r, { state }) => ({ step: nextStep(state), ok: true }),
        logAgentSpawns: () => false
      }
    }
    const step = runClassified(ctx, { classifiedPath: '.claude/ship/classified.json' })

    assert.equal(step.action, 'halt', 'a wave whose agents nobody recorded must not dispatch')
    assert.match(step.reason, /trajectory append failed: agent-spawn/)
    assert.equal(step.spawns.length, 0, 'and it dispatches nothing')
    assert.ok(warnings.length, 'the failure is spoken as well as fatal')
  } finally {
    cleanup(root)
  }
})

test('a failed implementer agent-spawn append at record-batch halts before the tick', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    const results = batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))

    const warnings = []
    const ctx = {
      root,
      warn: message => warnings.push(message),
      deps: {
        headCommit: () => null,
        observedChangedPaths: () => ['README.md'],
        runMergeLanes: () => ({ status: 'clean', cleanupWarnings: [] }),
        // The wave-action lands; only the lane spawns for the NEXT batch do not.
        logWaveMutation: (_r, { state }) => ({ step: nextStep(state), ok: true }),
        logAgentSpawns: () => false
      }
    }
    const step = runRecordBatch(ctx, { results })

    assert.equal(step.action, 'halt')
    assert.match(step.reason, /trajectory append failed: agent-spawn/)
    const tasks = readFileSync(join(root, `openspec/changes/${change}/tasks.md`), 'utf8')
    assert.doesNotMatch(tasks, /- \[x\]/, 'the tick is downstream of the halt, and must not have run')
    assert.ok(warnings.length)
  } finally {
    cleanup(root)
  }
})

test('a stubbed logAgentSpawns that reports nothing is not read as a failure', () => {
  // `=== false` and not a truthiness check: the dep is injected as `() => {}` in
  // half this file, and an undefined return is "said nothing", not "failed".
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    const step = runRecordBatch(
      {
        root,
        warn: () => {},
        deps: {
          headCommit: () => null,
          observedChangedPaths: () => ['README.md'],
          runMergeLanes: () => ({ status: 'clean', cleanupWarnings: [] }),
          logWaveMutation: (_r, { state }) => ({ step: nextStep(state), ok: true }),
          logAgentSpawns: () => {}
        }
      },
      { results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id))) }
    )
    assert.notEqual(step.action, 'halt', 'a dep that returns nothing must not halt the run')
  } finally {
    cleanup(root)
  }
})

test('a failed close trajectory append is a banner and moves the exit code', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    })

    // A regular file where the trajectory directory goes: every append fails,
    // whatever the uid running the suite — no chmod, so this holds under root.
    rmSync(runs(root), { recursive: true, force: true })
    writeFileSync(runs(root), 'not a directory\n')

    const closed = runCapturing(root, ['run', 'close'], {
      results: [{ ok: true, sha: 'abc1234' }],
      expectExit: 1
    })
    assert.ok(
      (closed.step.banners || []).some(b => b.startsWith('TRAJECTORY APPEND FAILED: run-receipt')),
      `the lost receipt is named; got ${JSON.stringify(closed.step.banners)}`
    )
    assert.ok(
      (closed.step.banners || []).some(b => b.startsWith('TRAJECTORY APPEND FAILED: run-complete')),
      'and so is the lost terminal event'
    )
  } finally {
    cleanup(root)
  }
})

test('an outcome-write failure is reported and never halts the close', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    })
    const runId = JSON.parse(readFileSync(join(root, '.claude/ship/run.json'), 'utf8')).runId

    // A directory where the corpus line goes: the append throws, `appendOutcome`
    // reports `written: false`, and the run's exit code is unaffected.
    mkdirSync(join(root, '.claude', 'learning', 'outcomes.jsonl'), { recursive: true })

    const closed = runCapturing(root, ['run', 'close'], { results: [{ ok: true, sha: 'abc1234' }] })
    assert.equal(closed.code, 0, 'losing a corpus line must not fail the run that produced it')
    assert.equal(closed.step.action, 'complete')
    assert.match(closed.stderr, /outcome not recorded/, 'reported rather than silent')

    const types = readFileSync(join(runs(root), `${runId}.jsonl`), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line).type)
    assert.ok(types.includes('run-complete'), 'the fatal corpus is untouched by the non-fatal one')
  } finally {
    cleanup(root)
  }
})

// --- close (design D10) -----------------------------------------------------

test('close exits 1 with a run-halt event on --halt, and 0 with run-complete otherwise', () => {
  for (const halt of [true, false]) {
    const { root, change } = repo()
    try {
      const batch = toFirstBatch(root, change)
      run(root, [...batch.then.argv], {
        results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
      })
      const runId = JSON.parse(readFileSync(join(root, '.claude/ship/run.json'), 'utf8')).runId
      assert.ok(runId, 'the run manifest must carry the run id the trajectory is keyed by')

      const { step } = halt
        ? run(root, ['run', 'close', '--halt', 'the test halted it'], { expectExit: 1 })
        : run(root, ['run', 'close'])
      assert.equal(step.action, halt ? 'halt' : 'complete')
      assert.equal(step.exitCode, halt ? 1 : 0)

      const trajectory = readFileSync(
        join(root, '.claude', 'ship', 'runs', `${runId}.jsonl`),
        'utf8'
      )
      const types = trajectory
        .split('\n')
        .filter(Boolean)
        .map(line => JSON.parse(line).type)
      assert.ok(types.includes('run-start'), 'a run records its start')
      assert.ok(types.includes('run-receipt'), 'and its receipt, on both paths')
      assert.ok(
        types.includes(halt ? 'run-halt' : 'run-complete'),
        `a ${halt ? 'halted' : 'completed'} run must write its terminal event`
      )
      if (halt) assert.match(step.summary, /SHIP HALTED — the test halted it/)
    } finally {
      cleanup(root)
    }
  }
})

test('a halt writes a resume card the summary names, and a clean close writes none', () => {
  for (const halt of [true, false]) {
    const { root, change } = repo()
    try {
      const batch = toFirstBatch(root, change)
      run(root, [...batch.then.argv], {
        results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
      })
      const runId = JSON.parse(readFileSync(join(root, '.claude/ship/run.json'), 'utf8')).runId

      const { step } = halt
        ? run(root, ['run', 'close', '--halt', 'the test halted it'], { expectExit: 1 })
        : run(root, ['run', 'close'])

      const card = join(root, '.claude', 'handoff', `ship-${change}-${runId}.md`)
      if (!halt) {
        // A clean close has nothing to resume, and its summary ends in the
        // archive reminder instead.
        assert.equal(existsSync(card), false, 'a completed run must not leave a resume card')
        assert.doesNotMatch(step.summary, /resume card:/)
        continue
      }

      assert.equal(existsSync(card), true, 'a halted run must leave one')
      assert.match(step.summary, new RegExp(`resume card: \\.claude/handoff/ship-${change}-${runId}\\.md`))

      // The card is the handoff, so it has to carry what a reader with none of
      // this session's context needs: why it stopped, which run to read, and
      // that nothing consumes the file itself.
      const text = readFileSync(card, 'utf8')
      assert.match(text, /# Ship halted — add-thing/)
      assert.match(text, /the test halted it/)
      assert.match(text, new RegExp(`interlock run-log show ${runId}`))
      assert.match(text, /\/interlock:ship add-thing/)
      assert.match(text, /record, not a trigger/)
      assert.match(text, /Do not start another ship run unless the user asks/)
    } finally {
      cleanup(root)
    }
  }
})

test('a resume card that cannot be written is bannered and never moves the exit code', () => {
  // The run already halted; the card is a pointer to records that were written
  // either way. Losing it is the outcome-corpus class of this repository's
  // deliberately different corpus-loss semantics, not the trajectory's.
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    })
    // A file where the directory has to go: the only way to make one write fail
    // without making the whole `.claude/` tree unwritable and taking the
    // trajectory down with it.
    writeFileSync(join(root, '.claude', 'handoff'), 'not a directory\n')

    const { step } = run(root, ['run', 'close', '--halt', 'the test halted it'], { expectExit: 1 })
    assert.equal(step.exitCode, 1, 'the halt exit code, not a second failure')
    assert.ok(
      step.banners.some(b => b.startsWith('RESUME CARD NOT WRITTEN: ')),
      `the close must say the card was lost: ${JSON.stringify(step.banners)}`
    )
    assert.match(step.summary, /RESUME CARD NOT WRITTEN: /)
    assert.doesNotMatch(step.summary, /resume card: \./)
  } finally {
    cleanup(root)
  }
})

// --- the host session identifier on run-start (D11) -------------------------

/** The `run-start` record of a run, read back off its trajectory. */
function runStartEvent(root) {
  const runId = JSON.parse(readFileSync(join(root, '.claude/ship/run.json'), 'utf8')).runId
  const lines = readFileSync(join(root, '.claude', 'ship', 'runs', `${runId}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
  return lines.find(r => r.type === 'run-start')
}

test('a run on the Workflow host records the session it ran under', () => {
  const { root, change } = repo()
  try {
    // Read from the CLI's own environment, never carried by a driver: the run
    // command is invoked with no session argument at all.
    run(root, ['run', 'start', '--change', change, '--host', 'workflow'], {
      env: { CLAUDE_CODE_SESSION_ID: 'sess-abc-123' }
    })
    file(root, '.claude/ship/classified.json', CLASSIFIED)
    run(root, ['run', 'classified', '--classified', '.claude/ship/classified.json'], {
      env: { CLAUDE_CODE_SESSION_ID: 'sess-abc-123' }
    })
    assert.equal(runStartEvent(root).sessionId, 'sess-abc-123')
  } finally {
    cleanup(root)
  }
})

test('an absent session identifier is recorded absent, never fabricated, and changes nothing', () => {
  for (const env of [{ CLAUDE_CODE_SESSION_ID: '' }, { CLAUDE_CODE_SESSION_ID: '   ' }]) {
    const { root, change } = repo()
    try {
      run(root, ['run', 'start', '--change', change, '--host', 'workflow'], { env })
      file(root, '.claude/ship/classified.json', CLASSIFIED)
      run(root, ['run', 'classified', '--classified', '.claude/ship/classified.json'], { env })

      const start = runStartEvent(root)
      const manifest = JSON.parse(readFileSync(join(root, '.claude/ship/run.json'), 'utf8'))
      assert.equal(start.sessionId, null, 'absent, not an empty string and not a placeholder')
      // No substitute is synthesised from anything else on the record.
      for (const substitute of [manifest.runId, String(process.pid), start.ts]) {
        assert.notEqual(start.sessionId, substitute)
      }

      // And the absence alone leaves the run reconstructable, at exit 0: a
      // closed run with no session identifier still checks clean.
      run(root, ['run', 'close'])
      const check = run(root, ['run-log', 'check', '--run-id', manifest.runId])
      assert.equal(check.code, 0)
    } finally {
      cleanup(root)
    }
  }
})

test('the runner records no session identifier: its agents are processes, not a session', () => {
  const { root, change } = repo()
  try {
    // A `claude` runner host launched from a shell that happens to be inside a
    // Claude Code session. Recording that session would join the trajectory to a
    // transcript that does not contain the run — the D11 hazard from the other
    // direction.
    run(root, ['run', 'start', '--change', change, '--host', 'claude'], {
      env: { CLAUDE_CODE_SESSION_ID: 'the-shell-that-launched-the-runner' }
    })
    file(root, '.claude/ship/classified.json', CLASSIFIED)
    run(root, ['run', 'classified', '--classified', '.claude/ship/classified.json'], {
      env: { CLAUDE_CODE_SESSION_ID: 'the-shell-that-launched-the-runner' }
    })
    assert.equal(runStartEvent(root).sessionId, null)
  } finally {
    cleanup(root)
  }
})

test('close folds host-only banners into the summary so "no degradation" stays truthful', () => {
  const { root, change } = repo()
  try {
    toFirstBatch(root, change)
    file(root, '.claude/ship/host-banners.json', ['HOST NOTE: the transport degraded'])
    const { step } = run(root, [
      'run',
      'close',
      '--host-banners',
      '.claude/ship/host-banners.json'
    ])
    assert.match(step.summary, /HOST NOTE: the transport degraded/)
    assert.doesNotMatch(
      step.summary,
      /No degradation banners/,
      'a run with a host banner is not a clean run'
    )
  } finally {
    cleanup(root)
  }
})

test('a run with nothing to report says so rather than staying silent', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    })
    // The skipped final verification is itself a banner, so this run has one.
    // What is asserted is the shape: the block is always printed, and silence is
    // never how a clean run and a degraded one look the same.
    const { step } = run(root, ['run', 'close'])
    assert.ok(
      /No degradation banners/.test(step.summary) || (step.banners || []).length > 0,
      'the summary must either name its degradations or state that there were none'
    )
  } finally {
    cleanup(root)
  }
})

// --- isolation --------------------------------------------------------------

test('an isolated batch declares worktree isolation and captures a merge base', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change, ['--isolate-waves'])
    assert.equal(batch.spawns[0].isolation, 'worktree')
    assert.match(batch.mergeBase, /^[0-9a-f]{7,40}$/, 'a snapshot of the shared tree, captured before the fork')
    assert.match(
      batch.spawns[0].prompt,
      /ISOLATION — you are running in your own git worktree/,
      'and the lane is told to report its own worktree path'
    )
  } finally {
    cleanup(root)
  }
})

test('an unisolated batch is byte-for-byte what it was before isolation existed', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    assert.equal(batch.spawns[0].isolation, null)
    assert.equal(batch.mergeBase, null)
    assert.doesNotMatch(batch.spawns[0].prompt, /ISOLATION —/)
  } finally {
    cleanup(root)
  }
})

// --- isolation by host capability (spec: run-host-adapters) -----------------
//
// Who creates a lane's worktree is a capability the host declares, not a branch
// on its id. The Workflow runtime creates its own from `isolation: 'worktree'`;
// a runner host has no runtime to ask, so the step names the directory and the
// driver runs `git worktree add`. Getting this backwards on either host is a
// batch of lanes silently sharing one tree, which is exactly what isolation
// exists to prevent.

/** Start a run declaring a host's capabilities, the way `interlock-run` does. */
function startWithHost(root, change, host, capabilities, flags = [], classified = CLASSIFIED, { env } = {}) {
  const started = run(root, [
    'run',
    'start',
    '--change',
    change,
    ...flags,
    '--host',
    host,
    '--host-capabilities',
    JSON.stringify(capabilities)
  ], { env }).step
  assert.equal(started.action, 'classify')
  file(root, '.claude/ship/classified.json', classified)
  return run(root, [...started.then.argv], { env }).step
}

function manifestOf(root) {
  return JSON.parse(readFileSync(join(root, '.claude/ship/run.json'), 'utf8'))
}

/** The `run-receipt` this run wrote, read back off its own trajectory. */
function receiptOf(root) {
  return readFileSync(join(root, '.claude/ship/runs', `${manifestOf(root).runId}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
    .find(event => event.type === 'run-receipt')
}

test('run start records the host id and its declared capabilities on the manifest', () => {
  const { root, change } = repo()
  try {
    startWithHost(root, change, 'codex', {
      schemaEnforced: true,
      modelSelect: 'map-only',
      worktree: 'driver',
      hooks: false,
      usage: true,
      billing: 'chatgpt-plan-or-api'
    })
    const manifest = manifestOf(root)
    assert.equal(manifest.host.id, 'codex')
    assert.equal(manifest.host.schemaEnforced, true)
    assert.equal(manifest.host.modelSelect, 'map-only')
    assert.equal(manifest.host.worktree, 'driver')
    assert.equal(manifest.host.hooks, false)
  } finally {
    cleanup(root)
  }
})

test('a driver-worktree host gets a path per lane instead of the runtime isolation flag', () => {
  const { root, change } = repo()
  try {
    const batch = startWithHost(root, change, 'qwen', { worktree: 'driver' }, ['--isolate-waves'])
    assert.match(batch.mergeBase, /^[0-9a-f]{7,40}$/, 'the base every lane is forked from')
    for (const spawn of batch.spawns) {
      assert.equal(spawn.isolation, null, 'there is no runtime to honour an isolation flag')
      assert.ok(spawn.worktree && spawn.worktree.path, `${spawn.label} was given no worktree path`)
      assert.match(spawn.worktree.path, /\.claude[/\\]ship[/\\]worktrees[/\\]/)
    }
    const paths = batch.spawns.map(s => s.worktree.path)
    assert.equal(new Set(paths).size, paths.length, 'two lanes must never share a directory')
  } finally {
    cleanup(root)
  }
})

test('a runtime-worktree host is unchanged, and neither host gets both', () => {
  const { root, change } = repo()
  try {
    const batch = startWithHost(root, change, 'workflow', { worktree: 'runtime' }, ['--isolate-waves'])
    assert.equal(batch.spawns[0].isolation, 'worktree')
    assert.equal(batch.spawns[0].worktree, null, 'the runtime picks the directory, so nothing predicts it')
  } finally {
    cleanup(root)
  }
})

test('a host that declared nothing is the Workflow host, so old manifests do not degrade', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change, ['--isolate-waves'])
    assert.equal(batch.spawns[0].isolation, 'worktree')
    assert.equal(manifestOf(root).host, null)
  } finally {
    cleanup(root)
  }
})

// --- usage (spec: run-host-adapters — usage is recorded or unknown) ---------

/** A lane result carrying what a host reported about its own token spend. */
function laneWithUsage(ids, outputTokens) {
  const result = laneOk(ids)
  return outputTokens === null ? result : { ...result, usage: { inputTokens: 5, outputTokens } }
}

test('close sums per-spawn usage into per-wave and per-run output tokens', () => {
  const { root, change } = repo()
  try {
    const batch = startWithHost(root, change, 'claude', { worktree: 'driver', usage: true })
    const after = run(root, [...batch.then.argv], {
      results: batch.spawns.map(s =>
        laneWithUsage(s.label.split('+').map(id => id.trim()), 100)
      )
    }).step
    // Walk to the close through whatever the run asked for next.
    let step = after
    while (step.then) {
      step = run(root, [...step.then.argv], { results: step.spawns.map(() => ({ ok: true, sha: 'abc1234' })) }).step
      if (step.action === 'complete' || step.action === 'halt') break
    }
    const manifest = manifestOf(root)
    assert.ok(Array.isArray(manifest.usage) && manifest.usage.length, 'usage must be accumulated as it arrives')
    const waveEntry = manifest.usage.find(u => Number.isInteger(u.wave))
    assert.equal(waveEntry.outputTokens, 100 * batch.spawns.length)
  } finally {
    cleanup(root)
  }
})

test('one spawn without usage makes its wave and the run unknown, never smaller', async () => {
  const { summarizeUsage, recordUsage } = await import('../../lib/run.mjs')
  const manifest = { usage: [] }
  recordUsage(manifest, [{ usage: { outputTokens: 10 } }, { usage: { outputTokens: 20 } }], 1)
  recordUsage(manifest, [{ usage: { outputTokens: 5 } }, { ok: true }], 2)
  const summary = summarizeUsage(manifest)
  assert.deepEqual(summary.spend, [
    { wave: 1, outputTokens: 30, cacheReadInputTokens: null, cacheCreationInputTokens: null },
    { wave: 2, outputTokens: null, cacheReadInputTokens: null, cacheCreationInputTokens: null }
  ])
  assert.equal(summary.outputTokens, null, 'and the run total is unknown, not 35')
  // These spawns reported no cache fields at all, so the cache figures are
  // unknown throughout — never the zero a host with no accounting would imply.
  assert.equal(summary.cacheReadInputTokens, null)
  assert.equal(summary.cacheCreationInputTokens, null)
})

test('cache figures fold per wave and per run under the same unknown-not-zero rule', async () => {
  const { summarizeUsage, recordUsage } = await import('../../lib/run.mjs')
  const cached = (out, read, creation) => ({
    usage: { outputTokens: out, cacheReadInputTokens: read, cacheCreationInputTokens: creation }
  })
  const manifest = { usage: [] }
  // Wave 1: both spawns measured, both tiers reported. Sums, tiers kept apart.
  recordUsage(
    manifest,
    [
      cached(10, 1000, { ephemeral_5m: 400, ephemeral_1h: 2 }),
      cached(20, 500, { ephemeral_5m: 100, ephemeral_1h: 3 })
    ],
    1
  )
  // Wave 2: one spawn's host reported cache fields and the other's did not.
  // The wave is unknown rather than the lower bound of what one spawn said.
  recordUsage(manifest, [cached(5, 900, { ephemeral_5m: 50 }), { usage: { outputTokens: 5 } }], 2)

  const summary = summarizeUsage(manifest)
  assert.deepEqual(summary.spend[0], {
    wave: 1,
    outputTokens: 30,
    cacheReadInputTokens: 1500,
    cacheCreationInputTokens: { ephemeral_5m: 500, ephemeral_1h: 5 }
  })
  assert.deepEqual(summary.spend[1], {
    wave: 2,
    outputTokens: 10,
    cacheReadInputTokens: null,
    cacheCreationInputTokens: { ephemeral_5m: null }
  })
  // The run total inherits the same contagion: one unmeasured spawn anywhere
  // makes the run's cache read unknown, not 2400.
  assert.equal(summary.cacheReadInputTokens, null)
  assert.equal(summary.cacheCreationInputTokens.ephemeral_5m, null)
  // A wave that read entirely from cache records the MEASURED zero for creation,
  // which is distinguishable from the absence above.
  const warm = { usage: [] }
  recordUsage(warm, [cached(4, 8000, { ephemeral_5m: 0, ephemeral_1h: 0 })], 1)
  assert.deepEqual(summarizeUsage(warm).cacheCreationInputTokens, { ephemeral_5m: 0, ephemeral_1h: 0 })
})

test('a wave split across batches sums, and a run with no entries reports nothing', async () => {
  const { summarizeUsage, recordUsage } = await import('../../lib/run.mjs')
  const manifest = { usage: [] }
  recordUsage(manifest, [{ usage: { outputTokens: 10 } }], 1)
  recordUsage(manifest, [{ usage: { outputTokens: 7 } }], 1)
  recordUsage(manifest, [{ usage: { outputTokens: 3 } }], null)
  const summary = summarizeUsage(manifest)
  assert.deepEqual(summary.spend, [
    { wave: 1, outputTokens: 17, cacheReadInputTokens: null, cacheCreationInputTokens: null }
  ])
  assert.equal(summary.outputTokens, 20, 'the run total counts steps outside the waves too')
  assert.deepEqual(summarizeUsage({ usage: [] }), {
    spend: [],
    outputTokens: undefined,
    cacheReadInputTokens: undefined,
    cacheCreationInputTokens: undefined
  })
})

// --- the receipt's host block (spec: run-host-adapters — name the path) -----

test('the receipt records the host id, its billing path and its hook availability', () => {
  const { root, change } = repo()
  try {
    startWithHost(root, change, 'codex', {
      worktree: 'driver',
      hooks: false,
      usage: true,
      billing: 'chatgpt-plan-or-api'
    })
    const closed = run(root, ['run', 'close', '--halt', 'stopped for the test'], { expectExit: 1 }).step
    assert.equal(closed.action, 'halt')
    const trajectory = readFileSync(
      join(root, '.claude/ship/runs', `${manifestOf(root).runId}.jsonl`),
      'utf8'
    )
    const receipt = trajectory
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line))
      .find(event => event.type === 'run-receipt')
    assert.equal(receipt.host.id, 'codex')
    assert.equal(receipt.host.billing, 'chatgpt-plan-or-api')
    assert.equal(receipt.host.hooks, false)
    assert.equal(receipt.host.usage, true)
  } finally {
    cleanup(root)
  }
})

test('a host that reports no usage says so once, rather than leaving empty figures', () => {
  const { root, change } = repo()
  try {
    startWithHost(root, change, 'qwen', { worktree: 'driver', usage: false })
    const closed = run(root, ['run', 'close', '--halt', 'stopped for the test'], { expectExit: 1 }).step
    assert.match(closed.summary, /TOKEN USAGE NOT REPORTED/)
    assert.match(closed.summary, /recorded as unknown/)
  } finally {
    cleanup(root)
  }
})

test('a host without cache accounting is bannered, and one with it is not', () => {
  // Codex reports token usage and no cache decomposition — so the usage banner
  // must stay quiet while the cache banner fires. Nothing here branches on the
  // host's name: both rows come off the declared capability.
  const noCache = repo()
  try {
    startWithHost(noCache.root, noCache.change, 'codex', {
      worktree: 'driver',
      usage: true,
      cacheAccounting: false
    })
    const closed = run(noCache.root, ['run', 'close', '--halt', 'stopped for the test'], {
      expectExit: 1
    }).step
    assert.match(closed.summary, /CACHE ACCOUNTING NOT REPORTED/)
    assert.match(closed.summary, /rather than as a measured zero/)
    assert.doesNotMatch(closed.summary, /TOKEN USAGE NOT REPORTED/)

    const receipt = receiptOf(noCache.root)
    assert.equal(receipt.host.cacheAccounting, false, 'the declaration is recorded, so a reader can partition')
    assert.equal(receipt.cacheReadInputTokens, null)
    assert.equal(receipt.cacheCreationInputTokens, null)
  } finally {
    cleanup(noCache.root)
  }

  const withCache = repo()
  try {
    startWithHost(withCache.root, withCache.change, 'claude', {
      worktree: 'driver',
      usage: true,
      cacheAccounting: true
    })
    const closed = run(withCache.root, ['run', 'close', '--halt', 'stopped for the test'], {
      expectExit: 1
    }).step
    assert.doesNotMatch(closed.summary, /CACHE ACCOUNTING NOT REPORTED/)
    assert.equal(receiptOf(withCache.root).host.cacheAccounting, true)
  } finally {
    cleanup(withCache.root)
  }
})

test('a host reporting cache fields for some spawns and not others degrades, never fails', () => {
  const { root, change } = repo('add-thing', {
    tasks:
      '# Tasks\n\n- [ ] 1.1 Add the thing to src/a.ts\n- [ ] 1.2 Note it in src/b.ts\n\n' +
      '- [ ] 2.1 Note it in README.md\n'
  })
  try {
    const started = run(root, [
      'run',
      'start',
      '--change',
      change,
      '--host',
      'claude',
      '--host-capabilities',
      JSON.stringify({ worktree: 'driver', usage: true, cacheAccounting: true })
    ]).step
    // One wave, two dispatches. The first batch holds two tier-4 lanes, so chain
    // fusion will not absorb the folded singleton behind it. Both dispatches
    // land in the same wave: the first reports cache fields and the second
    // omits them, which is the mixed span this test exists for.
    file(root, '.claude/ship/classified.json', {
      tasks: [
        { id: '1.1', group: 1, description: 'a', tier: 4, model: 'sonnet', isTestTask: false, paths: ['src/a.ts'] },
        { id: '1.2', group: 1, description: 'b', tier: 4, model: 'sonnet', isTestTask: false, paths: ['src/b.ts'] },
        { id: '2.1', group: 2, description: 'c', tier: 2, model: 'sonnet', isTestTask: false, paths: ['README.md'] }
      ]
    })

    let step = run(root, [...started.then.argv]).step
    const usages = [
      { outputTokens: 10, cacheReadInputTokens: 900, cacheCreationInputTokens: { ephemeral_5m: 4 } },
      { outputTokens: 10 }
    ]
    let batches = 0
    while (step.then) {
      if (step.action === 'run-batch') {
        const usage = usages[Math.min(batches++, usages.length - 1)]
        step = run(root, [...step.then.argv], {
          results: step.spawns.map((_, i) => {
            const lane = step.lanes[i]
            // A single-task lane is read off the result's own ok and handoff.
            // A multi-task lane is read off per-task outcomes. Both have to
            // succeed here: this test is about a mixed cache span, and a
            // failed task would spend the halt budget instead.
            if (lane.length === 1) {
              const [task] = laneOk([lane[0].id]).tasks
              return { ok: true, id: task.id, filesChanged: task.filesChanged, handoff: task.handoff, usage }
            }
            return { ...laneOk(lane.map(t => t.id)), usage }
          })
        }).step
      } else if (step.action === 'commit') {
        step = run(root, [...step.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
      } else {
        step = run(root, [...step.then.argv]).step
      }
      // A missing measurement is never a reason to stop.
      assert.notEqual(step.action, 'halt', 'a run must not halt over an unmeasured cache figure')
    }
    assert.equal(batches, 2, 'two dispatches, so the mixed case is real')
    assert.equal(step.exitCode, 0, 'and the exit code is untouched by the missing measurement')

    // The span that mixes a reported spawn with an unreported one records
    // ABSENT — never the 900 the one measured spawn reported, which would be a
    // lower bound wearing the shape of a total.
    const receipt = receiptOf(root)
    assert.ok(receipt.spend.length, 'the run recorded spend rows to be judged')
    for (const entry of receipt.spend) {
      assert.equal(entry.cacheReadInputTokens, null, `wave ${entry.wave} must be absent, not partial`)
      assert.deepEqual(entry.cacheCreationInputTokens, { ephemeral_5m: null })
    }
    assert.equal(receipt.cacheReadInputTokens, null)
    assert.equal(receipt.cacheCreationInputTokens.ephemeral_5m, null)
  } finally {
    cleanup(root)
  }
})

// --- the close's identity rows, archive reminder, and the removed push -----
//
// Everything below drives the REAL close through the CLI. The push was removed
// (remove-the-push-notification) and `--notify` with it: from 1.16.0 the flag is
// an unknown one. A topic left in the environment is set below on purpose: the
// CLI must read it nowhere, and the network pins in test/spine/package.test.mjs
// hold that no shipped module can open a connection at all.

const OLD_PUSH_ENV = { INTERLOCK_NTFY_TOPIC: 'secret-topic-abc', INTERLOCK_NTFY_URL: 'http://127.0.0.1:9/' }

/** A sibling change in the same tree, with every box ticked or none. */
function siblingChange(root, name, { complete = true } = {}) {
  file(root, `openspec/changes/${name}/proposal.md`, `# ${name}\n\nWhy: because.\n`)
  file(root, `openspec/changes/${name}/tasks.md`, `# Tasks\n\n- [${complete ? 'x' : ' '}] 1.1 Do it\n`)
}

/** Drive a repo all the way to a clean, leftover-free close and return it. */
function toCleanClose(root, change, closeArgs = [], opts = {}) {
  const verified = toTail(root, change, [])
  const commit = run(root, [...verified.then.argv]).step
  assert.equal(commit.action, 'commit')
  return run(root, [...commit.then.argv, ...closeArgs], {
    results: [{ ok: true, sha: 'abc1234' }],
    ...opts
  }).step
}

test('a clean close prints the run id, the project slug, the cwd and the archive reminder', () => {
  const { root, change } = repo()
  try {
    const closed = toCleanClose(root, change)
    const manifest = JSON.parse(readFileSync(join(root, '.claude/ship/run.json'), 'utf8'))
    assert.ok(manifest.runId, 'a run that adopted a plan has a run id')
    assert.match(closed.summary, new RegExp(`^  run: ${manifest.runId}$`, 'm'))
    assert.match(closed.summary, /^ {2}project: -/m, 'the slug is the absolute cwd with every non-alphanumeric hyphenated')
    assert.match(closed.summary, new RegExp(`^ {2}cwd: `, 'm'))
    assert.match(closed.summary, new RegExp(`^ARCHIVE PENDING — ${change}: after merge, run openspec archive ${change}$`, 'm'))
    assert.equal(closed.exitCode, 0, 'the reminder is unmissable, never a gate — every clean ship would halt forever')
    assert.doesNotMatch(closed.summary, /also unarchived/, 'no sibling change is complete in this fixture')
  } finally {
    cleanup(root)
  }
})

test('another completed change is counted beside the reminder, never conflated with it', () => {
  const { root, change } = repo()
  try {
    siblingChange(root, 'earlier-thing', { complete: true })
    siblingChange(root, 'unfinished-thing', { complete: false })
    const closed = toCleanClose(root, change)
    assert.match(closed.summary, new RegExp(`^ARCHIVE PENDING — ${change}`, 'm'))
    assert.match(closed.summary, /^ {2}also unarchived: 1 completed change\(s\) — run interlock drift$/m)
  } finally {
    cleanup(root)
  }
})

test('an unreadable sibling change skips the archive check and never fails the close', () => {
  const { root, change } = repo()
  try {
    // A directory where `tasks.md` should be: `inspectChange` reads it
    // unguarded, so this is the shape that turns the whole sweep into a throw.
    mkdirSync(join(root, 'openspec/changes/broken-thing/tasks.md'), { recursive: true })
    file(root, 'openspec/changes/broken-thing/proposal.md', '# broken\n')
    const closed = toCleanClose(root, change)
    assert.equal(closed.exitCode, 0, 'one unreadable sibling must not turn a clean close into exit 1')
    assert.doesNotMatch(closed.summary, /ARCHIVE PENDING/, 'a check that did not run must not claim a result')
    assert.match(closed.summary, /^ {2}archive check skipped: /m, 'and the degradation is spoken, never swallowed')
  } finally {
    cleanup(root)
  }
})

test('a halted close prints no archive reminder — the change is not complete', () => {
  const { root, change } = repo()
  try {
    toTail(root, change, [])
    const closed = run(root, ['run', 'close', '--halt', 'stopped for the test'], { expectExit: 1 }).step
    assert.match(closed.summary, /^SHIP HALTED — stopped for the test$/m)
    assert.doesNotMatch(closed.summary, /ARCHIVE PENDING/)
    assert.match(closed.summary, /^ {2}run: /m, 'the identity rows print on a halt too — that is when they matter most')
  } finally {
    cleanup(root)
  }
})

test('a close without --notify prints no push row, even with a topic left in the environment', () => {
  const { root, change } = repo()
  try {
    const closed = toCleanClose(root, change, [], { env: OLD_PUSH_ENV })
    assert.equal(closed.exitCode, 0)
    assert.doesNotMatch(closed.summary, /push:/)
    assert.ok(!closed.summary.includes('secret-topic-abc'))
  } finally {
    cleanup(root)
  }
})

test('the retired --notify is refused by name before the close runs, with its cause, and the run is left open and closable', () => {
  // Removed in 1.16.0 (remove-the-push-notification D3). A driver older than the
  // CLI on PATH still passes it: the refusal must say why, must write nothing
  // (the run stays open, its stage marker stays), and the same close without the
  // flag must still work, which is the recovery the upgrade notes give.
  const { root, change } = repo()
  try {
    const verified = toTail(root, change, [])
    const commit = run(root, [...verified.then.argv]).step
    assert.equal(commit.action, 'commit')
    // The marker a run's own commit step publishes, with a live pid, as the
    // close test below does: a refused close must leave it exactly as it was.
    writeStage(change, 'commit', { root, pid: process.pid })
    assert.ok(existsSync(stagePath(change, root)), 'the marker must exist for "left as it was" to mean anything')
    const before = shipSnapshot(root)
    for (const argv of [['run', 'close', '--notify'], ['run', 'close', '--halt', 'stopped', '--notify']]) {
      const refused = spawnSync(process.execPath, [BIN, ...argv, '--json'], {
        cwd: root,
        encoding: 'utf8',
        env: { ...process.env, ...OLD_PUSH_ENV }
      })
      assert.equal(refused.status, 2, `${argv.join(' ')}: ${refused.stderr}`)
      assert.match(refused.stderr, /unknown flag --notify for interlock run close/)
      assert.match(refused.stderr, /retired push request, removed in 1\.16\.0.*update the plugin/)
      const out = JSON.parse(refused.stdout)
      assert.equal(out.unknownFlag, '--notify', 'the relay copy carries the refusal, which is all an older driver reads')
      assert.match(out.error, /removed in 1\.16\.0/)
      assert.ok(!(refused.stdout + refused.stderr).includes('secret-topic-abc'))
      assert.deepEqual(shipSnapshot(root), before, `${argv.join(' ')} wrote to .claude/ship`)
    }
    const closed = run(root, ['run', 'close'], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.equal(closed.exitCode, 0, 'the close without the flag still closes the run it was refused for')
    assert.ok(!existsSync(stagePath(change, root)), 'and clears the marker the refused close left')
  } finally {
    cleanup(root)
  }
})

// --- the close's terminal housekeeping --------------------------------------
//
// Three fields that existed at one end and dangled at the other: the stage
// marker had `clearStage` and no caller, the receipt had a `planFingerprint`
// field and no producer, and both read exactly like a mechanism that ran and
// found nothing.

test('a clean close clears the stage marker it left on disk', () => {
  const { root, change } = repo()
  try {
    // The marker a run's own commit step publishes, with a pid that is alive —
    // so `readStage` would keep returning it as current for the rest of the
    // session, and the edit guards would keep denying on it.
    writeStage(change, 'commit', { root, pid: process.pid })
    assert.ok(existsSync(stagePath(change, root)), 'the marker must exist for the clear to mean anything')
    toCleanClose(root, change)
    assert.equal(
      existsSync(stagePath(change, root)),
      false,
      'a marker nobody clears keeps the PreToolUse guards armed after the run is over'
    )
  } finally {
    cleanup(root)
  }
})

test('a halted close clears the marker too — a halt is a terminal path like any other', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    writeStage(change, 'remediation', { root, pid: process.pid })
    const closed = run(root, ['run', 'close', '--halt', 'stopped on purpose'], { expectExit: 1 }).step
    assert.equal(closed.action, 'halt')
    assert.ok(batch.spawns.length, 'the run got as far as dispatching work')
    assert.equal(
      existsSync(stagePath(change, root)),
      false,
      'a `remediation` marker left behind denies every test-file edit for the rest of the session'
    )
  } finally {
    cleanup(root)
  }
})

test('the receipt carries the plan fingerprint the run actually adopted', () => {
  const { root, change } = repo()
  try {
    const closed = toCleanClose(root, change)
    const stored = JSON.parse(readFileSync(join(root, '.claude/ship/plan-fingerprint.json'), 'utf8'))
    assert.equal(typeof stored.hash, 'string')

    const manifest = manifestOf(root)
    const events = readFileSync(join(root, '.claude/ship/runs', `${manifest.runId}.jsonl`), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l))
    const receipt = events.find(e => e.type === 'run-receipt')
    assert.equal(receipt.planFingerprint, stored.hash)
    assert.ok(closed.exitCode === 0)

    // And it reaches the reader: `fingerprint —` on every real run was the whole
    // symptom, because the plan-reuse story cannot be checked from a trajectory
    // that never recorded which plan ran.
    const shown = execFileSync(process.execPath, [BIN, 'run-log', 'show', manifest.runId], {
      cwd: root,
      encoding: 'utf8'
    })
    assert.ok(shown.includes(`fingerprint ${stored.hash}`), shown)
  } finally {
    cleanup(root)
  }
})

test('a fingerprint left by a different change is not attributed to this run', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    // A stale file from another change's run, planted after this run wrote its
    // own. A wrong hash is worse than an absent one: the field exists so a
    // reader can CHECK the plan-reuse story.
    file(root, '.claude/ship/plan-fingerprint.json', { change: 'some-other-change', hash: 'deadbeef' })
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
    const verified = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    const commit = run(root, [...verified.then.argv]).step
    const manifest = manifestOf(root)
    run(root, [...commit.then.argv], { results: [{ ok: true, sha: 'abc1234' }] })
    const events = readFileSync(join(root, '.claude/ship/runs', `${manifest.runId}.jsonl`), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(l => JSON.parse(l))
    const receipt = events.filter(e => e.type === 'run-receipt').pop()
    assert.equal(receipt.planFingerprint, null, 'an unattributable hash is unobserved, never borrowed')
  } finally {
    cleanup(root)
  }
})

// --- the merge base survives the driver round trip (finding #5) -------------

test('an isolated batch persists its merge base on the manifest, not only on the step', () => {
  const { root, change } = repo()
  try {
    const batch = startWithHost(root, change, 'qwen', { worktree: 'driver' }, ['--isolate-waves'])
    assert.match(batch.mergeBase, /^[0-9a-f]{7,40}$/)
    assert.equal(
      manifestOf(root).mergeBase,
      batch.mergeBase,
      'the step goes to the driver and the driver returns only results — without this the fold ' +
        'has nowhere to read the base back from'
    )
  } finally {
    cleanup(root)
  }
})

test('the fold uses the base captured at dispatch, never the post-batch HEAD', () => {
  const { root, change } = repo()
  try {
    const batch = startWithHost(root, change, 'qwen', { worktree: 'driver' }, ['--isolate-waves'])
    const captured = batch.mergeBase
    assert.match(captured, /^[0-9a-f]{7,40}$/)
    file(root, '.claude/ship/results.json', batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id))))

    // In-process, so the fold's own input can be observed. `headCommit` returns
    // a sentinel: under isolation, anything that landed on the shared tree while
    // the batch ran makes the post-batch HEAD a DIFFERENT commit, and taking
    // every lane's diff against it reports the wrong write set.
    let foldedAgainst = null
    const results = JSON.parse(readFileSync(join(root, '.claude/ship/results.json'), 'utf8'))
    const ctx = {
      root,
      warn: () => {},
      deps: {
        headCommit: () => 'ffffffffffffffffffffffffffffffffffffffff',
        // Every lane forked from the captured base, as the runner forks them —
        // so the lane-base check passes and the fold's own input is what is read.
        worktreeHead: () => captured,
        observedChangedPaths: () => ['README.md'],
        runMergeLanes: (_root, _candidates, base) => {
          foldedAgainst = base
          return { status: 'clean', cleanupWarnings: [] }
        },
        logWaveMutation: (_r, { state }) => ({ step: nextStep(state), ok: true }),
        logAgentSpawns: () => {}
      }
    }
    runRecordBatch(ctx, { results })
    assert.equal(foldedAgainst, captured, 'the fold read the post-batch HEAD instead of the captured base')
    assert.equal(manifestOf(root).mergeBase, null, 'a spent base must not carry into the next batch')
  } finally {
    cleanup(root)
  }
})

// --- the isolated base is a snapshot of the shared tree (spec: lanes, waves) --
//
// HEAD does not move during a run — the ship commit is its last step — so a
// lane forked from HEAD after an earlier batch folded edits a copy that lacks
// the fold, and the whole-file fold then overwrites the earlier edit with exit
// 0. These fixtures play the runner exactly as `createWorktrees` does (`git
// worktree add --detach --force <spawn.worktree.path> <step.mergeBase>`)
// through the real binary and real git, because the defect lived between them.

function git(root, args, opts = {}) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
    ...opts
  }).trim()
}

/** A tier-4 task on one path: tier 4 is above the cohesion ceiling, so each is its own lane. */
function isolatedTask(id, group, path) {
  return { id, group, description: `Edit ${path}`, tier: 4, model: 'sonnet', isTestTask: false, paths: [path] }
}

const A_BODY = 'export const a = 1\nexport const two = 2\n'
const A_APPENDED = A_BODY + 'export const appended = true\n'

// Batch 0 holds lanes 1.1 and 1.2; 2.1 is a one-task group, so it folds into the
// same wave as batch 1 — the later batch that edits the file batch 0 changed.
// Two lanes in batch 0 is what keeps chain fusion from joining 1.1 and 2.1.
const DEFERRED_BATCH = {
  tasks: [isolatedTask('1.1', 1, 'lib/a.mjs'), isolatedTask('1.2', 1, 'lib/b.mjs'), isolatedTask('2.1', 2, 'lib/a.mjs')]
}

// Two sections of two tasks each: two waves, with an inter-wave checkpoint between.
const TWO_ISOLATED_WAVES = {
  tasks: [
    isolatedTask('1.1', 1, 'lib/new.mjs'),
    isolatedTask('1.2', 1, 'lib/b.mjs'),
    isolatedTask('2.1', 2, 'lib/c.mjs'),
    isolatedTask('2.2', 2, 'lib/d.mjs')
  ]
}

// One batch of two lanes.
const TWO_ISOLATED_LANES = { tasks: [isolatedTask('1.1', 1, 'lib/a.mjs'), isolatedTask('1.2', 1, 'lib/b.mjs')] }

/** A repo whose tasks.md lists `classified`, with `lib/` committed. */
function isolatedRepo(classified) {
  const { root, change } = repo('add-thing', {
    tasks: `# Tasks\n\n${classified.tasks.map(t => `- [ ] ${t.id} ${t.description}`).join('\n')}\n`
  })
  file(root, 'lib/a.mjs', A_BODY)
  for (const name of ['b', 'c', 'd']) file(root, `lib/${name}.mjs`, `export const ${name} = 1\n`)
  git(root, ['add', '-A'])
  git(root, ['commit', '-qm', 'lib'])
  return { root, change, head: git(root, ['rev-parse', 'HEAD']) }
}

/** Play the runner: fork every lane the step names, from the step's base unless told otherwise. */
function forkLanes(root, step, bases = {}) {
  for (const s of step.spawns) {
    git(root, ['worktree', 'add', '--detach', '--force', s.worktree.path, bases[s.label] ?? step.mergeBase])
  }
}

/** A single-task lane's result (`SINGLE_TASK_SCHEMA`), reporting `files` as its writes. */
function taskWrote(id, files, extra = {}) {
  return {
    ...extra,
    id,
    ok: true,
    filesChanged: files,
    handoff: {
      schema: 'interlock.wave-handoff/1',
      taskId: id,
      status: 'ok',
      summary: 'done',
      evidence: files.length ? files.map(f => `${f}:1`) : ['nothing to change'],
      next: 'nothing',
      blocker: null
    }
  }
}

const read = (root, path) => readFileSync(join(root, path), 'utf8')

/** Start an isolated qwen run and stop before `run classified`, so the capture can be observed. */
function startUnclassified(root, change, classified, env) {
  const started = run(
    root,
    ['run', 'start', '--change', change, '--isolate-waves', '--host', 'qwen', '--host-capabilities', '{"worktree":"driver"}'],
    { env }
  ).step
  assert.equal(started.action, 'classify')
  file(root, '.claude/ship/classified.json', classified)
  return started
}

test('a dirty tree forks its lanes from a snapshot that holds the edit and the untracked file', () => {
  const { root, change, head } = isolatedRepo(TWO_ISOLATED_LANES)
  try {
    file(root, 'lib/a.mjs', 'export const a = "uncommitted"\n')
    file(root, 'lib/new.mjs', 'export const fresh = true\n')
    const batch = startWithHost(root, change, 'qwen', { worktree: 'driver' }, ['--isolate-waves'], TWO_ISOLATED_LANES)
    assert.equal(batch.action, 'run-batch')
    assert.notEqual(batch.mergeBase, head, 'HEAD lacks both changes, so it cannot be the base')
    const listed = git(root, ['ls-tree', '-r', '--name-only', batch.mergeBase]).split('\n')
    assert.ok(listed.includes('lib/new.mjs'), 'the untracked, non-ignored file is in the snapshot')
    assert.equal(git(root, ['show', `${batch.mergeBase}:lib/a.mjs`]), 'export const a = "uncommitted"')
    forkLanes(root, batch)
    for (const s of batch.spawns) {
      assert.equal(read(root, `${s.worktree.path}/lib/a.mjs`), 'export const a = "uncommitted"\n')
      assert.ok(existsSync(join(root, s.worktree.path, 'lib/new.mjs')), `${s.label} sees the untracked file`)
    }
  } finally {
    cleanup(root)
  }
})

test('a clean tree resolves the base to HEAD and writes no object', () => {
  const { root, change, head } = isolatedRepo(TWO_ISOLATED_LANES)
  try {
    const started = startUnclassified(root, change, TWO_ISOLATED_LANES)
    const objects = git(root, ['count-objects', '-v'])
    const batch = run(root, [...started.then.argv]).step
    assert.equal(batch.mergeBase, head, 'nothing to snapshot — the run state under .claude/ship is excluded')
    assert.equal(git(root, ['count-objects', '-v']), objects, 'a clean capture creates no commit')
  } finally {
    cleanup(root)
  }
})

test('capturing the snapshot leaves HEAD, refs, the index and the working tree as it found them', () => {
  const { root, change, head } = isolatedRepo(TWO_ISOLATED_LANES)
  try {
    git(root, ['tag', 'v0'])
    git(root, ['branch', 'side'])
    file(root, 'lib/a.mjs', 'export const a = "unstaged"\n')
    file(root, 'lib/b.mjs', 'export const b = "staged"\n')
    git(root, ['add', 'lib/b.mjs'])
    file(root, 'lib/new.mjs', 'export const fresh = true\n')
    const started = startUnclassified(root, change, TWO_ISOLATED_LANES)

    const readings = () => ({
      head: git(root, ['rev-parse', 'HEAD']),
      refs: git(root, ['for-each-ref']),
      reflog: git(root, ['reflog']),
      staged: git(root, ['diff', '--cached']),
      status: git(root, ['status', '--porcelain'])
    })
    const before = readings()
    const batch = run(root, [...started.then.argv]).step
    assert.deepEqual(readings(), before, 'the capture moved a ref, the index or the working tree')

    assert.notEqual(batch.mergeBase, head, 'a dirty tree is snapshotted, not read as HEAD')
    assert.equal(git(root, ['show', `${batch.mergeBase}:lib/b.mjs`]), 'export const b = "staged"')
    assert.equal(git(root, ['for-each-ref', '--points-at', batch.mergeBase]), '', 'no ref names the snapshot')
    forkLanes(root, batch)
    for (const s of batch.spawns) {
      assert.equal(
        git(join(root, s.worktree.path), ['rev-parse', 'HEAD']),
        batch.mergeBase,
        `the snapshot is reachable from ${s.label}'s worktree HEAD`
      )
    }
  } finally {
    cleanup(root)
  }
})

test('a repository with no git identity still snapshots, and none is written to its config', () => {
  const { root, change, head } = isolatedRepo(TWO_ISOLATED_LANES)
  try {
    git(root, ['config', '--unset', 'user.name'])
    git(root, ['config', '--unset', 'user.email'])
    // Refuse git's own hostname guess, so the capture cannot pass on one.
    git(root, ['config', 'user.useConfigOnly', 'true'])
    file(root, 'lib/new.mjs', 'export const fresh = true\n')
    const env = {
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_AUTHOR_NAME: undefined,
      GIT_AUTHOR_EMAIL: undefined,
      GIT_COMMITTER_NAME: undefined,
      GIT_COMMITTER_EMAIL: undefined,
      EMAIL: undefined
    }
    const started = startUnclassified(root, change, TWO_ISOLATED_LANES, env)
    const batch = run(root, [...started.then.argv], { env }).step
    assert.equal(batch.action, 'run-batch', `the capture halted: ${batch.reason}`)
    assert.notEqual(batch.mergeBase, head)
    const config = readFileSync(join(root, '.git', 'config'), 'utf8')
    assert.doesNotMatch(config, /^\s*(name|email)\s*=/m, 'an identity was written to the repository config')
  } finally {
    cleanup(root)
  }
})

test('the run state and a linked worktree inside the root stay out of the snapshot', () => {
  const { root, change, head } = isolatedRepo(TWO_ISOLATED_LANES)
  try {
    // A preserved lane from a failed batch, and a worktree the Workflow runtime
    // put under .claude/worktrees/ — neither directory is ignored here.
    git(root, ['worktree', 'add', '--detach', '.claude/ship/worktrees/wave-0/old', 'HEAD'])
    git(root, ['worktree', 'add', '--detach', '.claude/worktrees/planted', 'HEAD'])
    file(root, 'lib/new.mjs', 'export const fresh = true\n')
    const batch = startWithHost(root, change, 'qwen', { worktree: 'driver' }, ['--isolate-waves'], TWO_ISOLATED_LANES)
    assert.notEqual(batch.mergeBase, head, 'the untracked file makes a snapshot')
    const dirs = git(root, ['ls-tree', '-r', '-d', '--name-only', batch.mergeBase]).split('\n')
    assert.ok(!dirs.some(d => d.startsWith('.claude/ship')), `run state leaked into the snapshot: ${dirs}`)
    assert.ok(!dirs.some(d => d.startsWith('.claude/worktrees')), `a linked worktree leaked: ${dirs}`)
    assert.doesNotMatch(
      git(root, ['ls-tree', '-r', batch.mergeBase]),
      /^160000 /m,
      'an embedded-repository entry would check out as an empty directory the fold reads as a deletion'
    )
  } finally {
    cleanup(root)
  }
})

// Git exits 1 on an exclude that names a path it ignores, and the run then
// halted before its first lane in every repository that ignores its run state.
for (const [what, rules] of [
  ['the run state', '.claude/ship/\n'],
  ['all of .claude', '.claude\n'],
  ['the run state and the directory of a linked worktree', '.claude/ship/\n.trees/\n'],
  ['what is inside the run state', '.claude/ship/*\n']
]) {
  test(`a repository that ignores ${what} still gets its snapshot`, () => {
    const { root, change, head } = isolatedRepo(TWO_ISOLATED_LANES)
    try {
      file(root, '.gitignore', rules)
      git(root, ['worktree', 'add', '--detach', '.trees/other', 'HEAD'])
      file(root, 'lib/a.mjs', 'export const a = "uncommitted"\n')
      file(root, 'lib/new.mjs', 'export const fresh = true\n')
      const batch = startWithHost(root, change, 'qwen', { worktree: 'driver' }, ['--isolate-waves'], TWO_ISOLATED_LANES)
      assert.equal(batch.action, 'run-batch', `the capture halted: ${batch.reason}`)
      assert.notEqual(batch.mergeBase, head)
      const listed = git(root, ['ls-tree', '-r', '-t', '--name-only', batch.mergeBase]).split('\n')
      assert.ok(listed.includes('lib/new.mjs'), 'the untracked, non-ignored file is in the snapshot')
      assert.equal(git(root, ['show', `${batch.mergeBase}:lib/a.mjs`]), 'export const a = "uncommitted"')
      assert.deepEqual(
        listed.filter(path => path.startsWith('.claude') || path.startsWith('.trees')),
        [],
        'neither the run state nor the other worktree is in the snapshot'
      )
      forkLanes(root, batch)
      for (const s of batch.spawns) {
        assert.ok(existsSync(join(root, s.worktree.path, 'lib/new.mjs')), `${s.label} sees the untracked file`)
      }
    } finally {
      cleanup(root)
    }
  })
}

test('a run state that was committed once and is ignored now does not stop the snapshot', () => {
  const { root, change, head } = isolatedRepo(TWO_ISOLATED_LANES)
  try {
    file(root, '.claude/ship/old.json', '{}\n')
    git(root, ['add', '-A'])
    git(root, ['commit', '-qm', 'an old run'])
    file(root, '.gitignore', '.claude/ship/\n')
    file(root, 'lib/new.mjs', 'export const fresh = true\n')
    const batch = startWithHost(root, change, 'qwen', { worktree: 'driver' }, ['--isolate-waves'], TWO_ISOLATED_LANES)
    assert.equal(batch.action, 'run-batch', `the capture halted: ${batch.reason}`)
    assert.notEqual(batch.mergeBase, head)
    const listed = git(root, ['ls-tree', '-r', '--name-only', batch.mergeBase]).split('\n')
    assert.ok(listed.includes('lib/new.mjs'))
    assert.deepEqual(listed.filter(path => path.startsWith('.claude/ship')), ['.claude/ship/old.json'])
  } finally {
    cleanup(root)
  }
})

/** Drive the two-batch fixture through batch 0's fold and return batch 1's step. */
function foldBatchZero(root, change) {
  const batch0 = startWithHost(root, change, 'qwen', { worktree: 'driver' }, ['--isolate-waves'], DEFERRED_BATCH)
  assert.deepEqual(batch0.lanes, [[{ id: '1.1' }], [{ id: '1.2' }]], 'batch 0 holds two lanes')
  forkLanes(root, batch0)
  const lane = label => batch0.spawns.find(s => s.label === label).worktree.path
  file(root, `${lane('1.1')}/lib/a.mjs`, A_APPENDED)
  file(root, `${lane('1.2')}/lib/b.mjs`, 'export const b = 2\n')
  const batch1 = run(root, [...batch0.then.argv], {
    results: [taskWrote('1.1', ['lib/a.mjs']), taskWrote('1.2', ['lib/b.mjs'])]
  }).step
  assert.equal(batch1.action, 'run-batch', `batch 0 did not fold: ${batch1.reason}`)
  assert.deepEqual(batch1.lanes, [[{ id: '2.1' }]], 'batch 1 is the deferred lane on lib/a.mjs')
  assert.equal(read(root, 'lib/a.mjs'), A_APPENDED, "batch 0's edit is in the shared tree")
  return batch1
}

test('a deferred batch forks from the folded tree, so both edits survive', () => {
  const { root, change, head } = isolatedRepo(DEFERRED_BATCH)
  try {
    const batch1 = foldBatchZero(root, change)
    assert.notEqual(batch1.mergeBase, head, 'HEAD has not moved, and it lacks the fold')
    forkLanes(root, batch1)
    const wt = batch1.spawns[0].worktree.path
    assert.equal(read(root, `${wt}/lib/a.mjs`), A_APPENDED, 'the lane starts from the folded file')
    file(root, `${wt}/lib/a.mjs`, read(root, `${wt}/lib/a.mjs`).replace('export const a = 1', 'export const a = 2'))
    const next = run(root, [...batch1.then.argv], { results: [taskWrote('2.1', ['lib/a.mjs'])] }).step
    assert.notEqual(next.action, 'halt', next.reason)
    assert.equal(
      read(root, 'lib/a.mjs'),
      'export const a = 2\nexport const two = 2\nexport const appended = true\n',
      "the whole-file fold carries batch 1's edit and batch 0's appended line"
    )
  } finally {
    cleanup(root)
  }
})

test('a wave-2 lane finds the file a wave-1 lane created', () => {
  const { root, change } = isolatedRepo(TWO_ISOLATED_WAVES)
  try {
    const wave1 = startWithHost(root, change, 'qwen', { worktree: 'driver' }, ['--isolate-waves'], TWO_ISOLATED_WAVES)
    forkLanes(root, wave1)
    const lane = label => wave1.spawns.find(s => s.label === label).worktree.path
    file(root, `${lane('1.1')}/lib/new.mjs`, 'export const created = 1\n')
    file(root, `${lane('1.2')}/lib/b.mjs`, 'export const b = 2\n')
    let step = run(root, [...wave1.then.argv], {
      results: [taskWrote('1.1', ['lib/new.mjs']), taskWrote('1.2', ['lib/b.mjs'])]
    }).step
    // The inter-wave checkpoint: no test profile here, so it is skipped and judged empty.
    for (let guard = 0; step.action !== 'run-batch' && guard < 3; guard++) {
      assert.notEqual(step.action, 'halt', step.reason)
      step = run(root, [...step.then.argv], { results: [] }).step
    }
    assert.equal(step.action, 'run-batch')
    assert.equal(step.wave, wave1.wave + 1, 'this is the second wave')
    const listed = git(root, ['ls-tree', '-r', '--name-only', step.mergeBase]).split('\n')
    assert.ok(listed.includes('lib/new.mjs'), "the wave-2 base lists wave 1's new file")
    forkLanes(root, step)
    for (const s of step.spawns) {
      assert.equal(read(root, `${s.worktree.path}/lib/new.mjs`), 'export const created = 1\n')
    }
  } finally {
    cleanup(root)
  }
})

test('a deferred lane forked from HEAD halts with LANE BASE MISMATCH and folds nothing', () => {
  const { root, change, head } = isolatedRepo(DEFERRED_BATCH)
  try {
    const batch1 = foldBatchZero(root, change)
    forkLanes(root, batch1, { '2.1': head })
    const wt = batch1.spawns[0].worktree.path
    file(root, `${wt}/lib/a.mjs`, read(root, `${wt}/lib/a.mjs`).replace('export const a = 1', 'export const a = 2'))
    const step = run(root, [...batch1.then.argv], { results: [taskWrote('2.1', ['lib/a.mjs'])] }).step
    assert.equal(step.action, 'halt')
    assert.ok(
      step.reason.includes(`LANE BASE MISMATCH: 2.1 forked from ${head}, expected ${batch1.mergeBase}`),
      step.reason
    )
    assert.equal(read(root, 'lib/a.mjs'), A_APPENDED, "batch 0's edit survives, untouched by batch 1")
    assert.ok(existsSync(join(root, wt)), 'the lane worktree stays on disk')
    assert.ok(step.reason.includes(wt), 'and is named in the halt')
  } finally {
    cleanup(root)
  }
})

test('one lane off the wrong base halts the whole batch, and every worktree is named', () => {
  const { root, change, head } = isolatedRepo(TWO_ISOLATED_LANES)
  try {
    file(root, 'lib/pending.mjs', 'export const pending = true\n')
    const batch = startWithHost(root, change, 'qwen', { worktree: 'driver' }, ['--isolate-waves'], TWO_ISOLATED_LANES)
    forkLanes(root, batch, { '1.2': head })
    const lane = label => batch.spawns.find(s => s.label === label).worktree.path
    file(root, `${lane('1.1')}/lib/a.mjs`, 'export const a = "lane"\n')
    file(root, `${lane('1.2')}/lib/b.mjs`, 'export const b = "lane"\n')
    const step = run(root, [...batch.then.argv], {
      results: [taskWrote('1.1', ['lib/a.mjs']), taskWrote('1.2', ['lib/b.mjs'])]
    }).step
    assert.equal(step.action, 'halt')
    assert.match(step.reason, new RegExp(`LANE BASE MISMATCH: 1\\.2 forked from ${head}, expected ${batch.mergeBase}`))
    assert.doesNotMatch(step.reason, /1\.1 forked from/, 'the lane on the right base is not accused')
    assert.equal(read(root, 'lib/a.mjs'), A_BODY, 'the lane on the right base is not folded either')
    assert.equal(read(root, 'lib/b.mjs'), 'export const b = 1\n')
    for (const label of ['1.1', '1.2']) {
      assert.ok(existsSync(join(root, lane(label))), `${label}'s worktree stays on disk`)
      assert.ok(step.reason.includes(lane(label)), `${label}'s worktree is named in the halt`)
    }
  } finally {
    cleanup(root)
  }
})

test('an empty-write lane whose worktree is gone is not a base mismatch', () => {
  const { root, change } = isolatedRepo(TWO_ISOLATED_LANES)
  try {
    file(root, 'lib/pending.mjs', 'export const pending = true\n')
    const batch = startWithHost(root, change, 'qwen', { worktree: 'driver' }, ['--isolate-waves'], TWO_ISOLATED_LANES)
    const only11 = { ...batch, spawns: batch.spawns.filter(s => s.label === '1.1') }
    forkLanes(root, only11)
    file(root, `${only11.spawns[0].worktree.path}/lib/a.mjs`, 'export const a = "lane"\n')
    const step = run(root, [...batch.then.argv], {
      results: [taskWrote('1.1', ['lib/a.mjs']), taskWrote('1.2', [])]
    }).step
    assert.notEqual(step.action, 'halt', step.reason)
    assert.equal(read(root, 'lib/a.mjs'), 'export const a = "lane"\n', 'the other lane folds normally')
  } finally {
    cleanup(root)
  }
})

test('--isolate-waves on a runtime-worktree host is bannered, and its mismatch names worktree.baseRef', () => {
  const { root, change, head } = isolatedRepo(TWO_ISOLATED_LANES)
  try {
    file(root, 'lib/pending.mjs', 'export const pending = true\n')
    const batch = startWithHost(root, change, 'workflow', { worktree: 'runtime' }, ['--isolate-waves'], TWO_ISOLATED_LANES)
    assert.ok(
      manifestOf(root).banners.some(b => /^ISOLATION BASE NOT CONTROLLED \(workflow\)/.test(b)),
      `no isolation-base banner: ${JSON.stringify(manifestOf(root).banners)}`
    )
    const base = manifestOf(root).mergeBase
    assert.notEqual(base, head)
    // The runtime forks from worktree.baseRef, which here resolved to HEAD.
    const results = batch.spawns.map(s => {
      const wt = join(root, '.claude', 'worktrees', `agent-${s.label}`)
      git(root, ['worktree', 'add', '--detach', wt, head])
      const path = s.label === '1.1' ? 'lib/a.mjs' : 'lib/b.mjs'
      file(wt, path, 'export const lane = true\n')
      return taskWrote(s.label, [path], { worktreePath: wt })
    })
    const step = run(root, [...batch.then.argv], { results }).step
    assert.equal(step.action, 'halt')
    assert.match(step.reason, new RegExp(`LANE BASE MISMATCH: 1\\.1 forked from ${head}, expected ${base}`))
    assert.match(step.reason, /worktree\.baseRef/, 'the halt names the setting that chose the base')
    assert.match(step.reason, /follow-up change/)
  } finally {
    cleanup(root)
  }
})

test('a driver-host batch without --isolate-waves carries no base, no worktree and no isolation banner', () => {
  const { root, change } = isolatedRepo(TWO_ISOLATED_LANES)
  try {
    file(root, 'lib/pending.mjs', 'export const pending = true\n')
    const batch = startWithHost(root, change, 'qwen', { worktree: 'driver' }, [], TWO_ISOLATED_LANES)
    assert.equal(batch.mergeBase, null)
    for (const s of batch.spawns) {
      assert.equal(s.worktree, null)
      assert.doesNotMatch(s.prompt, /ISOLATION —/)
    }
    assert.ok(!manifestOf(root).banners.some(b => /ISOLATION BASE/.test(b)))
  } finally {
    cleanup(root)
  }
})

// --- the inter-wave checkpoint's two inert halves (findings #6, #9) ---------
//
// A retry was briefed byte-identically to the first attempt, and the published
// inter-wave verify budget compared `0 >= budget` on every run. Both are driven
// here through a real multi-group repo, because both live in the round trip
// between `run record-batch`, the step, and `run judge`.

// Two tasks per group, because `foldSingletonWaves` folds a one-task wave into
// the previous one — three singleton groups would plan as a single wave with no
// inter-wave boundary at all. Source paths, so nothing is docs-skipped.
const THREE_GROUPS = {
  tasks: [1, 2, 3].flatMap(g =>
    [1, 2].map(n => ({
      id: `${g}.${n}`,
      group: g,
      description: `Edit src/mod${g}${n}.ts`,
      tier: 2,
      model: 'sonnet',
      isTestTask: false,
      paths: [`src/mod${g}${n}.ts`]
    }))
  )
}

const srcOf = id => `src/mod${id.replace('.', '')}.ts`

/** A repo whose profile names a unit command, so verification actually plans. `before` runs ahead of `run start`. */
function verifiableRepo(classified = THREE_GROUPS, before = () => {}) {
  const ids = classified.tasks.map(t => t.id)
  const { root, change } = repo('add-thing', {
    tasks: `# Tasks\n\n${ids.map(id => `- [ ] ${id} Edit ${srcOf(id)}`).join('\n')}\n`
  })
  file(root, '.claude/testing/profile.json', {
    version: 1,
    unit: { command: 'node --test', cwd: '.', single_file: 'node --test <path>' }
  })
  before(root)
  const started = run(root, ['run', 'start', '--change', change, '--mode', 'waves']).step
  file(root, '.claude/ship/classified.json', classified)
  return { root, change, batch: run(root, [...started.then.argv]).step }
}

/**
 * Report every lane in `batch` as ok, having really touched a source file, except the `failed` ids.
 * The first task also writes and reports each path of `wrote`.
 */
function completeBatch(root, batch, failed = [], wrote = []) {
  assert.equal(batch.action, 'run-batch', 'completeBatch was handed something that dispatches no lanes')
  for (const task of batch.lanes.flat()) {
    file(root, srcOf(task.id), `export const v = '${task.id}'\n`)
  }
  for (const path of wrote) file(root, path, "import 'node:test'\n// expects a\n")
  const first = batch.lanes.flat()[0].id
  return run(root, [...batch.then.argv], {
    results: batch.spawns.map((_, i) => ({
      tasks: batch.lanes[i].map(t => failed.includes(t.id) ? { id: t.id, outcome: 'failed', error: 'could not build' } : ({
        id: t.id,
        outcome: 'ok',
        filesChanged: t.id === first ? [srcOf(t.id), ...wrote] : [srcOf(t.id)],
        handoff: {
          schema: 'interlock.wave-handoff/1',
          taskId: t.id,
          status: 'ok',
          summary: 'done',
          evidence: [`${srcOf(t.id)}:1`],
          next: 'nothing',
          blocker: null
        }
      }))
    }))
  }).step
}

test('a red inter-wave check briefs its retry with the attempt number and what failed', () => {
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    assert.equal(verify.action, 'verify')
    assert.equal(verify.context, 'inter-wave')
    assert.equal(verify.skipped, false, 'the profile names a unit command, so there is something to run')
    assert.ok(!/fix attempt/.test(verify.spawns[0].prompt), 'the first attempt is not a retry')

    const retry = run(root, [...verify.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 1, total: 3, passed: 2, failed: 1, failures: ['boom'] }] }]
    }).step

    assert.equal(retry.action, 'verify')
    assert.equal(retry.fixAttempt, 1, 'a red check buys a targeted fix attempt')
    const prompt = retry.spawns[0].prompt
    assert.match(prompt, /fix attempt 1 of/, 'the retry must know it is one')
    // The halt message the judge produced, quoted back — without it the second
    // agent re-runs the same commands with no statement of what was red.
    assert.match(prompt, /unit suite is red/)
    assert.doesNotMatch(prompt, /first failure/, 'the do-not-repair clause is exactly wrong on a retry')
  } finally {
    cleanup(root)
  }
})

// --- an inter-wave checkpoint stops nothing (spec: waves) --------------------

test('an inter-wave check still red after its fix attempts hands the next wave its errors, and the run goes on', () => {
  const { root, batch } = verifiableRepo()
  try {
    let step = completeBatch(root, batch)
    for (let i = 0; i <= LIMITS.interWaveFixAttempts; i++) {
      assert.equal(step.action, 'verify')
      step = run(root, [...step.then.argv], {
        results: [{ results: [{ kind: 'unit', exitCode: 1, total: 3, passed: 2, failed: 1, failures: ['boom'] }] }]
      }).step
    }
    assert.equal(step.action, 'run-batch', `the run halted instead: ${step.reason}`)
    assert.ok(
      step.banners.includes(
        `INTER-WAVE CHECKS UNRESOLVED: wave 1 — 1 error(s) still failing after ${LIMITS.interWaveFixAttempts} fix ` +
          'attempt(s); the run continues, the next wave is told what is failing, and the final verification still ' +
          'gates the commit'
      ),
      JSON.stringify(step.banners)
    )
    const prompt = step.spawns[0].prompt
    assert.match(prompt, /STILL FAILING AFTER WAVE 1 \(its checks were not fixed in the attempts allowed; the run went on\):/)
    assert.match(prompt, /unit suite is red/)
    const state = JSON.parse(readFileSync(join(root, '.claude/ship/state.json'), 'utf8'))
    assert.equal(state.halt, null)
    assert.equal(state.unresolved.length, 1)
  } finally {
    cleanup(root)
  }
})

test('an inter-wave check nobody reported on is skipped, and the next wave runs', () => {
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    assert.equal(verify.action, 'verify')
    const next = run(root, [...verify.then.argv], { results: [null] }).step
    assert.equal(next.action, 'run-batch', `the run halted instead: ${next.reason}`)
    assert.ok(
      next.banners.some(b => /^VERIFICATION SKIPPED: reason=verification reported no result for unit — the checkpoint is skipped/.test(b)),
      JSON.stringify(next.banners)
    )
    const state = JSON.parse(readFileSync(join(root, '.claude/ship/state.json'), 'utf8'))
    assert.match(state.skippedVerifications.at(-1).reason, /no result for unit/)
  } finally {
    cleanup(root)
  }
})

test('a failed task takes its dependents out of the run, and record-batch names them', () => {
  const edges = { '2.1': ['1.2'], '3.1': ['2.1'] }
  const { root, change, batch } = verifiableRepo({
    tasks: THREE_GROUPS.tasks.map(t => (edges[t.id] ? { ...t, dependsOn: edges[t.id] } : t))
  })
  try {
    assert.deepEqual(batch.lanes.flat().map(t => t.id), ['1.1', '1.2'], 'fixture: 1.2 is the last task dispatched')
    const verify = completeBatch(root, batch, ['1.2'])
    assert.ok(
      verify.banners.includes(
        'DEPENDENTS SKIPPED: 2.1 (needs 1.2), 3.1 (needs 2.1) — not attempted, not counted as failures, ' +
          'and still unchecked in tasks.md'
      ),
      JSON.stringify(verify.banners)
    )
    assert.equal(verify.action, 'verify')
    const next = run(root, [...verify.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0 }] }]
    }).step
    assert.deepEqual(next.lanes.map(l => l.map(t => t.id)), [['2.2']])
    const tasks = readFileSync(join(root, `openspec/changes/${change}/tasks.md`), 'utf8')
    assert.match(tasks, /- \[x\] 1\.1 /)
    assert.match(tasks, /- \[ \] 2\.1 /)
    assert.match(tasks, /- \[ \] 3\.1 /)
    const tally = manifestOf(root).waves.find(w => w.wave === 1)
    assert.deepEqual(tally.failedIds, ['1.2'], 'one failure, however many it blocked')
  } finally {
    cleanup(root)
  }
})

test('the inter-wave verify budget is measured across the round trip and then bounds the next check', () => {
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    assert.equal(verify.action, 'verify')
    const dispatched = manifestOf(root)
    assert.ok(dispatched.verifyStartedAt, 'the step must mark when it dispatched, or nothing can time it')

    // Backdate the mark: this process runs BETWEEN agent turns and never sees
    // the interval itself, which is the whole reason the clock lives on the
    // manifest rather than in one invocation.
    const manifest = { ...dispatched, verifyStartedAt: new Date(Date.now() - LIMITS.interWaveVerifyBudgetMs * 2).toISOString() }
    file(root, '.claude/ship/run.json', manifest)

    const next = run(root, [...verify.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0 }] }]
    }).step

    const folded = manifestOf(root)
    assert.ok(
      folded.verifyElapsedMs >= LIMITS.interWaveVerifyBudgetMs,
      `the elapsed interval was not folded in (${folded.verifyElapsedMs}ms)`
    )
    assert.equal(folded.verifyStartedAt, null, 'a mark left set would be counted twice')

    // Group 2 runs, and its checkpoint now sees a spent budget.
    const second = completeBatch(root, next)
    assert.equal(second.action, 'verify')
    const plan = JSON.parse(readFileSync(join(root, '.claude/ship/vplan-inter-wave.json'), 'utf8'))
    assert.equal(plan.budgetExceeded, true, 'the published cap must actually bound something')
    assert.deepEqual(
      plan.steps.map(s => s.kind).filter(k => k !== 'typecheck'),
      [],
      'past the budget, drop to typecheck only rather than letting the checks outweigh the work'
    )
    if (second.skipped) {
      assert.equal(second.reason, 'verify-budget-exceeded', 'the reason is the budget, not typecheck’s missing command')
      assert.ok(
        (second.banners || []).some(b => b.includes('verify-budget-exceeded')),
        'a degraded path is spoken, never silent'
      )
    }
  } finally {
    cleanup(root)
  }
})

// ---------------------------------------------------------------------------
// The TDD task shape, end to end through the real binary.
//
// `resolveRedWave` reads the shape off tasks.md; the planner honours or refuses
// it; the run skips exactly one inter-wave check. These tests drive the CLI
// rather than the module so the flag plumbing — ship.js → `run start` → the
// manifest → `run classified` → the planner — is covered too. A flag that is
// parsed and dropped is the failure mode this whole file exists for.
// ---------------------------------------------------------------------------

const TDD_TASKS =
  '# Tasks\n\n' +
  `## 1. ${RED_SECTION_MARKER}\n\n` +
  '- [ ] 1.1 Cover the transform boundary in test/thing.test.mjs\n\n' +
  '## 2. Make §1 green\n\n' +
  '- [ ] 2.1 Add the thing to docs/guide.md\n' +
  '- [ ] 2.2 Note it in README.md\n'

const TDD_CLASSIFIED = {
  tasks: [
    {
      id: '1.1',
      group: 1,
      description: 'Cover the transform boundary in test/thing.test.mjs',
      tier: 2,
      model: 'sonnet',
      isTestTask: true,
      paths: ['test/thing.test.mjs']
    },
    {
      id: '2.1',
      group: 2,
      description: 'Add the thing to docs/guide.md',
      tier: 2,
      model: 'sonnet',
      isTestTask: false,
      paths: ['docs/guide.md']
    },
    {
      id: '2.2',
      group: 2,
      description: 'Note it in README.md',
      tier: 2,
      model: 'sonnet',
      isTestTask: false,
      paths: ['README.md']
    }
  ]
}

/** start → classify → classified, with a TDD-shaped tasks.md. */
function toTddPlan(root, change, startFlags = []) {
  const started = run(root, ['run', 'start', '--change', change, ...startFlags]).step
  assert.equal(started.action, 'classify')
  file(root, '.claude/ship/classified.json', TDD_CLASSIFIED)
  const step = run(root, [...started.then.argv]).step
  const plan = JSON.parse(readFileSync(join(root, '.claude/ship/plan.json'), 'utf8'))
  const manifest = JSON.parse(readFileSync(join(root, '.claude/ship/run.json'), 'utf8'))
  return { step, plan, manifest }
}

test('the tasks.md heading alone makes a run red-first — no flag needed', () => {
  const { root, change } = repo('tdd-thing', { tasks: TDD_TASKS })
  try {
    const { plan, step } = toTddPlan(root, change)
    assert.equal(plan.redWave, 1, 'the shape came from the file')
    assert.equal(plan.testWave, null, 'so the suite does not also defer')
    assert.equal(plan.waves[0].red, true)
    // And the first thing dispatched is the failing suite — read off the
    // spawns, which is what the host actually acts on.
    assert.equal(step.action, 'run-batch')
    assert.equal(step.wave, 1)
    assert.deepEqual(step.spawns.map(s => s.label), ['1.1'])
  } finally {
    cleanup(root)
  }
})

test('--no-tdd overrides the heading, and says that it did', () => {
  const { root, change } = repo('tdd-thing', { tasks: TDD_TASKS })
  try {
    const { plan, manifest } = toTddPlan(root, change, ['--no-tdd'])
    assert.equal(manifest.flags.tddMode, 'no-tdd', 'the flag reached the manifest')
    assert.equal(plan.redWave, null)
    assert.ok(plan.testWave, 'the suite defers like any other test task')
    assert.ok(
      manifest.banners.some(b => /TDD SHAPE REFUSED/.test(b)),
      `expected a refusal banner, got: ${manifest.banners.join(' | ')}`
    )
    // Said once, not once per step that re-resolved it.
    assert.equal(manifest.banners.filter(b => /TDD SHAPE REFUSED/.test(b)).length, 1)
  } finally {
    cleanup(root)
  }
})

test('an ordinary change is untouched by any of this, flag or no flag', () => {
  // The constraint the whole feature was built under. A change with no marker
  // plans identically whether or not the shape machinery exists — and --tdd on
  // one is refused out loud rather than guessing at a section.
  const { root, change } = repo()
  try {
    const plain = toFirstBatch(root, change)
    assert.equal(plain.action, 'run-batch')
    const plan = JSON.parse(readFileSync(join(root, '.claude/ship/plan.json'), 'utf8'))
    assert.equal(plan.redWave, null)
    for (const wave of plan.waves) assert.equal(wave.red, undefined)
    const manifest = JSON.parse(readFileSync(join(root, '.claude/ship/run.json'), 'utf8'))
    assert.deepEqual(
      manifest.banners.filter(b => /TDD/.test(b)),
      [],
      'nothing about task shape is said on a change that has none'
    )
  } finally {
    cleanup(root)
  }

  const forced = repo()
  try {
    const started = run(forced.root, ['run', 'start', '--change', forced.change, '--tdd']).step
    file(forced.root, '.claude/ship/classified.json', CLASSIFIED)
    run(forced.root, [...started.then.argv])
    const plan = JSON.parse(readFileSync(join(forced.root, '.claude/ship/plan.json'), 'utf8'))
    assert.equal(plan.redWave, null, '--tdd cannot invent a failing suite that is not there')
    const manifest = JSON.parse(readFileSync(join(forced.root, '.claude/ship/run.json'), 'utf8'))
    assert.ok(
      manifest.banners.some(b => /TDD SHAPE UNAVAILABLE/.test(b)),
      `expected an unavailable banner, got: ${manifest.banners.join(' | ')}`
    )
  } finally {
    cleanup(forced.root)
  }
})

test('--tdd infers the shape from an all-test first section when the heading is absent', () => {
  // The flag's own job: a change written test-first without the exact heading.
  const { root, change } = repo('tdd-thing', {
    tasks:
      '# Tasks\n\n## 1. Tests\n\n- [ ] 1.1 Cover the transform boundary in test/thing.test.mjs\n\n' +
      '## 2. Implement\n\n- [ ] 2.1 Add the thing to docs/guide.md\n- [ ] 2.2 Note it in README.md\n'
  })
  try {
    const { plan, manifest } = toTddPlan(root, change, ['--tdd'])
    assert.equal(plan.redWave, 1)
    assert.ok(
      manifest.banners.some(b => /TDD SHAPE INFERRED/.test(b)),
      `an inferred shape must be spoken: ${manifest.banners.join(' | ')}`
    )
  } finally {
    cleanup(root)
  }
})

test('a red-first run skips exactly one inter-wave check, and the green wave still gates', () => {
  // The behavioural payoff, and the thing that would otherwise halt the run:
  // the red suite's own check is skipped, the implementation wave's is not.
  const { root, change } = repo('tdd-thing', { tasks: TDD_TASKS })
  try {
    const { step } = toTddPlan(root, change)

    // Wave 1 (red) → its check is skipped, and its proof comes before wave 2's
    // batch. Bounded pin rule: this now pins waves "Inter-wave verification is
    // capped and skippable", scenario "Failing-test wave skips its own check".
    const proof = run(root, [...step.then.argv], { results: laneOk(['1.1']) }).step
    assert.equal(proof.action, 'red-proof', 'the proof, not a verify step, follows the red wave')
    assert.equal(proof.wave, 1)
    assert.deepEqual(proof.then.argv, ['run', 'judge', '--context', 'red-proof'])
    const afterRed = run(root, [...proof.then.argv], { results: [{ files: [] }] }).step
    assert.equal(afterRed.action, 'run-batch', 'no verify step between red and green')
    assert.equal(afterRed.wave, 2)

    const state = JSON.parse(readFileSync(join(root, '.claude/ship/state.json'), 'utf8'))
    assert.deepEqual(
      state.skippedVerifications.map(s => ({ wave: s.wave, reason: s.reason })),
      [{ wave: 1, reason: SKIP_VERIFY_RED }]
    )
    assert.equal(state.verificationsUsed || 0, 0, 'and no checkpoint was spent on it')

    // Wave 2 is the last wave, so it goes to final verification rather than an
    // inter-wave one — either way the suite is checked after the code exists.
    const afterGreen = run(root, [...afterRed.then.argv], { results: laneOk(['2.1', '2.2']) }).step
    assert.notEqual(afterGreen.action, 'done', 'the green wave is not waved through unverified')
  } finally {
    cleanup(root)
  }
})

test('a marker on a later section is refused by the planner and bannered by the run', () => {
  // The bridge between the two adjudicators: `resolveRedWave` reports what the
  // file says, the PLANNER refuses a claim the classification contradicts, and
  // the run has to surface that refusal as a banner rather than leaving it as
  // one line in plan.json. A failing-test section that runs after
  // implementation is not a red wave, and promoting it would move tests earlier
  // than the author put them.
  const { root, change } = repo('late-marker', {
    tasks:
      '# Tasks\n\n## 1. Scaffold\n\n- [ ] 1.1 Add the thing to docs/guide.md\n- [ ] 1.2 Note it in README.md\n\n' +
      `## 2. ${RED_SECTION_MARKER}\n\n- [ ] 2.1 Cover it in test/thing.test.mjs\n`
  })
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    file(root, '.claude/ship/classified.json', {
      tasks: [
        ...CLASSIFIED.tasks,
        {
          id: '2.1',
          group: 2,
          description: 'Cover it in test/thing.test.mjs',
          tier: 2,
          model: 'sonnet',
          isTestTask: true,
          paths: ['test/thing.test.mjs']
        }
      ]
    })
    run(root, [...started.then.argv])

    const plan = JSON.parse(readFileSync(join(root, '.claude/ship/plan.json'), 'utf8'))
    assert.equal(plan.redWave, null, 'the claim is refused, not honoured')
    assert.ok(plan.testWave, 'so the suite defers as it always would')

    const manifest = JSON.parse(readFileSync(join(root, '.claude/ship/run.json'), 'utf8'))
    const refusal = manifest.banners.find(b => /TDD SHAPE REFUSED/.test(b))
    assert.ok(refusal, `the refusal must reach the banners: ${manifest.banners.join(' | ')}`)
    assert.match(refusal, /not the first section/, 'and say which rule it broke')
    // Readable, not a shouted sentence: only the label is capitalised.
    assert.doesNotMatch(refusal, /IS NOT THE FIRST SECTION/)
  } finally {
    cleanup(root)
  }
})

// --- the jumphour findings: relay size, spawn trajectory, verify clock -------
//
// A healthy run halted at wave 6 because a haiku relay retyped a 23 KB step and
// dropped two brackets. The same run's trajectory held a spawn event for an
// agent that never ran and none for four that did, and its inter-wave budget
// was spent by relay and agent overhead on the first checkpoint. Each is driven
// here through the real CLI.

/** Run one `interlock` command and return its stdout exactly as printed. */
function rawRun(root, argv) {
  return execFileSync(process.execPath, [BIN, ...argv, '--json'], {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe']
  })
}

/** The implementer agent-spawn events this run's trajectory holds, by anchor task. */
function laneSpawnsLogged(root) {
  const runId = manifestOf(root).runId
  return readFileSync(join(root, '.claude/ship/runs', `${runId}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
    .filter(e => e.type === 'agent-spawn' && e.kind === 'implementer')
    .map(e => e.taskId)
}

test('relayStep hands the Workflow host only the fields its interpreter reads', () => {
  const step = {
    schema: 'interlock.run-step/1',
    action: 'run-batch',
    then: { argv: ['run', 'record-batch'] },
    wave: 3,
    change: 'add-thing',
    banners: ['SOMETHING DEGRADED: why'],
    remainingBatches: [[[{ id: '6.1', description: 'x'.repeat(4000) }]]],
    previousHandoffs: [{ taskId: '5.1', summary: 'y'.repeat(6000) }],
    changed: ['src/a.ts'],
    lanes: [[{ id: '6.1' }]],
    mergeBase: null,
    // The six fields the relay carries for the ship meter's board
    // (draw-the-wave-board-in-the-meter-pane design D1).
    waveIndex: 4,
    batchIndex: 1,
    batchCount: 2,
    skipped: false,
    recorded: { ok: ['5.1'], failed: ['5.2'], notAttempted: ['5.3'] },
    plan: { waves: [], testWave: null, deferred: [] },
    // The CLI that produced the step, so a relay can show a skew the host cannot
    // see (ship/run-program: every step carries the CLI's version).
    cliVersion: '1.8.0',
    spawns: [
      {
        label: '6.1+1',
        kind: 'implementer',
        model: 'sonnet',
        effort: null,
        type: 'interlock:worker',
        tools: ['Read'],
        schema: { type: 'object' },
        isolation: null,
        worktree: null,
        promptPath: '.claude/ship/briefings/6.1+1.md',
        promptSha256: 'a'.repeat(64),
        prompt: 'z'.repeat(9000)
      }
    ]
  }

  const slim = relayStep({ host: { id: 'workflow' } }, step)
  for (const key of Object.keys(slim)) {
    assert.ok(RELAY_STEP_FIELDS.includes(key), `${key} reached the relay`)
  }
  for (const gone of ['remainingBatches', 'previousHandoffs', 'changed', 'lanes', 'mergeBase']) {
    assert.equal(gone in slim, false, `${gone} is carried state the next call reads from state.json`)
  }
  assert.deepEqual(slim.then, step.then)
  assert.equal(slim.action, 'run-batch')
  assert.equal(slim.wave, 3)
  assert.equal(slim.change, 'add-thing')
  assert.deepEqual(slim.banners, step.banners)
  for (const kept of ['waveIndex', 'batchIndex', 'batchCount', 'skipped', 'recorded', 'plan', 'cliVersion']) {
    assert.deepEqual(slim[kept], step[kept], `${kept} is a stated relay field for the meter`)
  }
  assert.deepEqual(RELAY_STEP_FIELDS, [
    'schema',
    'action',
    'then',
    'spawns',
    'banners',
    'change',
    'wave',
    'reason',
    'pingModel',
    'seq',
    'waveIndex',
    'batchIndex',
    'batchCount',
    'skipped',
    'recorded',
    'plan',
    'cliVersion'
  ])
  assert.equal('prompt' in slim.spawns[0], false, 'the worker is handed a path and a hash, never the text')
  const { prompt, ...kept } = step.spawns[0]
  assert.deepEqual(slim.spawns[0], kept, 'everything else a spawn names reaches the interpreter')
  assert.equal(step.spawns[0].prompt.length, 9000, 'the step itself is not mutated')

  // Every other host reads stdout as a process and sends `prompt` inline.
  for (const manifest of [{ host: { id: 'claude' } }, { host: { id: 'acp' } }, { host: null }, null]) {
    assert.equal(relayStep(manifest, step), step)
  }
})

test('on the Workflow host a run step is printed slim, and its exact bytes are kept on disk', () => {
  const { root, change } = repo()
  try {
    const started = JSON.parse(rawRun(root, ['run', 'start', '--change', change, '--host', 'workflow']))
    assert.equal(started.action, 'classify')
    file(root, '.claude/ship/classified.json', CLASSIFIED)
    const stdout = rawRun(root, [...started.then.argv])
    const step = JSON.parse(stdout)

    assert.equal(step.action, 'run-batch')
    for (const gone of ['remainingBatches', 'previousHandoffs', 'changed']) {
      assert.equal(gone in step, false, `${gone} rode the relay`)
    }
    assert.ok(step.spawns.length >= 1)
    for (const s of step.spawns) {
      assert.equal('prompt' in s, false, `${s.label}'s briefing rode the relay inline`)
      assert.match(s.promptSha256, /^[0-9a-f]{64}$/)
      // The briefing is still there, by reference, and still hashes to what the
      // step names — the worker loses nothing the relay no longer carries.
      const body = readFileSync(join(root, s.promptPath), 'utf8').split('\n').slice(1).join('\n')
      assert.equal(briefingHash(body), s.promptSha256)
    }
    assert.equal(
      readFileSync(join(root, LAST_STEP_PATH), 'utf8'),
      stdout,
      'the CLI keeps the exact bytes it printed, for when a relay copy does not parse'
    )
  } finally {
    cleanup(root)
  }
})

// --- the step stream is the meter's board source (spec: ship/run-program) ----
//
// draw-the-wave-board-in-the-meter-pane: the adoption and replan steps carry a
// summary of the waves that will run, the step `run record-batch` returns
// carries the ids it recorded, and every other step grows by the three integer
// positions alone. The summary module is loaded lazily so a missing module fails
// these cases and nothing else in this file. `cliVersion` has ridden every step
// since harden-release-upgrade-path (its design D17).

const RUN_STEP_SCHEMA = 'interlock.run-step/1'
const RELAYED_TODAY = ['schema', 'action', 'then', 'spawns', 'banners', 'change', 'wave', 'reason', 'pingModel', 'seq', 'cliVersion']
const summaryModule = () => import('../../lib/plan-summary.mjs')
const stateOf = root => JSON.parse(readFileSync(join(root, '.claude/ship/state.json'), 'utf8'))
const planOf = root => JSON.parse(readFileSync(join(root, '.claude/ship/plan.json'), 'utf8'))

// 1.2 depends on 1.1, so the planner defers it and the plan keeps a record.
const DEPENDENT = {
  tasks: [
    { id: '1.1', group: 1, description: 'Edit src/mod11.ts', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/mod11.ts'] },
    {
      id: '1.2',
      group: 1,
      description: 'Edit src/mod12.ts',
      tier: 3,
      model: 'sonnet',
      isTestTask: false,
      paths: ['src/mod12.ts'],
      dependsOn: ['1.1']
    },
    { id: '2.1', group: 2, description: 'Edit src/mod21.ts', tier: 2, model: 'haiku', isTestTask: false, paths: ['src/mod21.ts'] }
  ]
}

test('the adoption step carries the summary of the state that will run, and no task paths', async () => {
  const { summarizePlan } = await summaryModule()
  const { root, batch: first } = verifiableRepo(DEPENDENT)
  try {
    assert.equal(first.schema, RUN_STEP_SCHEMA)
    assert.equal(first.action, 'run-batch')
    const plan = planOf(root)
    assert.ok(plan.deferred.length > 0, 'the fixture must defer a task, or the edges prove nothing')
    assert.deepEqual(first.plan, summarizePlan(stateOf(root), { deferred: plan.deferred }))
    assert.ok(!JSON.stringify(first.plan).includes('"paths"'), 'a task path rode the summary')
    assert.deepEqual(first.plan.deferred.find(r => r.id === '1.2').after, ['1.1'])
  } finally {
    cleanup(root)
  }
})

test('the relayed adoption step places itself and carries the plan; a re-read batch carries only the positions', () => {
  const { root, change } = repo()
  try {
    const started = JSON.parse(rawRun(root, ['run', 'start', '--change', change, '--host', 'workflow']))
    assert.equal(started.schema, RUN_STEP_SCHEMA)
    file(root, '.claude/ship/classified.json', CLASSIFIED)
    const first = JSON.parse(rawRun(root, [...started.then.argv]))
    assert.equal(first.schema, RUN_STEP_SCHEMA)
    assert.equal(first.waveIndex, 0)
    assert.equal(first.batchIndex, 0)
    assert.ok(Number.isInteger(first.batchCount) && first.batchCount >= 1, `batchCount ${first.batchCount}`)
    assert.ok(first.plan && Array.isArray(first.plan.waves), 'the adoption step relayed no plan')
    for (const gone of ['remainingBatches', 'previousHandoffs', 'changed', 'lanes', 'mergeBase']) {
      assert.equal(gone in first, false, `${gone} rode the relay`)
    }
    for (const s of first.spawns) assert.equal('prompt' in s, false)

    // A resumed driver re-reads the step with `run next`, which the sequence
    // guard admits once the manifest names no continuation.
    const manifestPath = join(root, '.claude/ship/run.json')
    writeFileSync(manifestPath, JSON.stringify({ ...manifestOf(root), lastThen: null }, null, 2) + '\n')
    const again = JSON.parse(rawRun(root, ['run', 'next']))
    assert.equal(again.schema, RUN_STEP_SCHEMA)
    assert.equal(again.action, 'run-batch')
    assert.equal('plan' in again, false, 'run next re-reads a batch; it does not re-send the summary')
    assert.deepEqual(
      Object.keys(again).filter(k => !RELAYED_TODAY.includes(k)).sort(),
      ['batchCount', 'batchIndex', 'waveIndex'],
      'a batch step that is not the adoption step grows by the three positions and nothing else'
    )
  } finally {
    cleanup(root)
  }
})

test('record-batch carries the ids it recorded, and no plan', () => {
  const { root, change } = repo('add-thing', {
    tasks: '# Tasks\n\n- [ ] 1.1 First\n- [ ] 1.2 Second\n'
  })
  try {
    const batch = toFirstBatch(root, change)
    assert.ok(batch.plan, 'the adoption step carries the summary')
    const lanes = batch.lanes.map(lane => lane.map(t => t.id))
    // The first lane fails its first task and never attempts the rest; any other
    // lane goes fine.
    const results = lanes.map((ids, i) =>
      i === 0
        ? { tasks: [{ id: ids[0], outcome: 'failed', error: 'could not build' }, ...ids.slice(1).map(id => ({ id, outcome: 'not-attempted' }))] }
        : laneOk(ids)
    )
    const recorded = run(root, [...batch.then.argv], { results }).step
    assert.equal(recorded.schema, RUN_STEP_SCHEMA)
    assert.equal('plan' in recorded, false, 'the summary rides only on the adoption and replan steps')
    assert.deepEqual(recorded.recorded, {
      ok: lanes.slice(1).flat(),
      failed: [lanes[0][0]],
      notAttempted: lanes[0].slice(1)
    })
    const tally = manifestOf(root).waves.at(-1)
    assert.deepEqual(tally.notAttempted, recorded.recorded.notAttempted, 'the tally and the field are one expression')
    assert.deepEqual(tally.failedIds, recorded.recorded.failed)
  } finally {
    cleanup(root)
  }
})

test('a record-batch that halts before its verdict carries no recorded ids', () => {
  // The trajectory halt.
  {
    const { root, change } = repo()
    try {
      const batch = toFirstBatch(root, change)
      const results = batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
      const ctx = {
        root,
        warn: () => {},
        deps: {
          headCommit: () => null,
          observedChangedPaths: () => ['README.md'],
          runMergeLanes: () => ({ status: 'clean', cleanupWarnings: [] }),
          logWaveMutation: (_r, { state }) => ({ step: nextStep(state), ok: false }),
          logAgentSpawns: () => {}
        }
      }
      const step = runRecordBatch(ctx, { results })
      assert.equal(step.action, 'halt')
      assert.equal('recorded' in step, false, 'a trajectory halt recorded nothing a reader may count')
      assert.equal('plan' in step, false)
    } finally {
      cleanup(root)
    }
  }
  // The merge halt.
  {
    const { root, change } = repo()
    try {
      const batch = startWithHost(root, change, 'qwen', { worktree: 'driver' }, ['--isolate-waves'])
      const captured = batch.mergeBase
      const results = batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
      const ctx = {
        root,
        warn: () => {},
        deps: {
          headCommit: () => captured,
          worktreeHead: () => captured,
          observedChangedPaths: () => ['README.md'],
          runMergeLanes: () => ({ status: 'collision', collisions: ['README.md'], cleanupWarnings: [] }),
          logWaveMutation: (_r, { state }) => ({ step: nextStep(state), ok: true }),
          logAgentSpawns: () => {}
        }
      }
      const step = runRecordBatch(ctx, { results })
      assert.equal(step.action, 'halt')
      assert.match(step.reason, /merge-lanes halted/)
      assert.equal('recorded' in step, false, 'a merge halt recorded nothing a reader may count')
    } finally {
      cleanup(root)
    }
  }
})

test('a revised replan re-sends the summary from the revised state; a declined one sends none', async () => {
  const { summarizePlan } = await summaryModule()
  for (const revised of [true, false]) {
    const { root, batch } = verifiableRepo()
    try {
      const verify = completeBatch(root, batch)
      assert.equal(verify.action, 'verify')
      assert.equal('plan' in verify, false)
      const statePath = join(root, '.claude/ship/state.json')
      file(root, '.claude/ship/state.json', { ...JSON.parse(readFileSync(statePath, 'utf8')), replanPending: true })
      const offer = run(root, [...verify.then.argv], {
        results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0 }] }]
      }).step
      assert.equal(offer.action, 'replan')
      assert.equal('plan' in offer, false)

      file(root, '.claude/ship/replan.json', [
        { group: 2, tasks: THREE_GROUPS.tasks.filter(t => t.group === 2) }
      ])
      const after = run(root, [...offer.then.argv], { results: [{ revised }] }).step
      assert.equal(after.schema, RUN_STEP_SCHEMA)
      if (revised) {
        assert.equal(after.action, 'run-batch')
        assert.deepEqual(after.plan, summarizePlan(stateOf(root)))
      } else assert.equal('plan' in after, false, 'a declined replan rewrote no waves')
    } finally {
      cleanup(root)
    }
  }
})

// Three path-disjoint tier-4 tasks at --max-parallel 2: a two-lane batch, then
// a one-lane batch, in ONE wave — the shape that gave the jumphour trajectory a
// spawn event for a lane the halted run never dispatched.
const TWO_BATCHES = {
  tasks: [
    { id: '1.1', group: 1, description: 'auth a', tier: 4, model: 'sonnet', isTestTask: false, paths: ['src/a.ts'] },
    { id: '1.2', group: 1, description: 'auth b', tier: 4, model: 'haiku', isTestTask: false, paths: ['src/b.ts'] },
    { id: '1.3', group: 1, description: 'auth c', tier: 4, model: 'sonnet', isTestTask: false, paths: ['src/c.ts'] }
  ]
}

test('a batch logs its own lanes when it is emitted, never a later batch of its wave', () => {
  const { root, change } = repo('add-thing', {
    tasks: '# Tasks\n\n- [ ] 1.1 auth a\n- [ ] 1.2 auth b\n- [ ] 1.3 auth c\n'
  })
  try {
    const started = run(root, ['run', 'start', '--change', change, '--max-parallel', '2']).step
    file(root, '.claude/ship/classified.json', TWO_BATCHES)
    const first = run(root, [...started.then.argv]).step
    assert.equal(first.action, 'run-batch')
    assert.deepEqual(first.lanes.map(l => l.map(t => t.id)), [['1.1'], ['1.2']])
    assert.deepEqual(
      laneSpawnsLogged(root),
      ['1.1', '1.2'],
      'the second batch is not dispatched yet, and a run that halts here never dispatches it'
    )

    const second = completeBatch(root, first)
    assert.equal(second.action, 'run-batch')
    assert.deepEqual(second.lanes.map(l => l.map(t => t.id)), [['1.3']])
    assert.deepEqual(laneSpawnsLogged(root), ['1.1', '1.2', '1.3'], 'and it is logged once it is')
  } finally {
    cleanup(root)
  }
})

test('a wave entered through the inter-wave judge logs the lanes it dispatches', () => {
  const { root, batch } = verifiableRepo()
  try {
    const firstWave = batch.lanes.map(l => l[0].id)
    assert.deepEqual(laneSpawnsLogged(root), firstWave)

    const verify = completeBatch(root, batch)
    assert.equal(verify.action, 'verify')
    const next = run(root, [...verify.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0 }] }]
    }).step
    assert.equal(next.action, 'run-batch')
    assert.deepEqual(
      laneSpawnsLogged(root),
      [...firstWave, ...next.lanes.map(l => l[0].id)],
      'record-verify names the next wave, so it owes the trajectory its spawns'
    )
  } finally {
    cleanup(root)
  }
})

test('a wave entered through a replan logs the lanes it dispatches', () => {
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    assert.equal(verify.action, 'verify')
    // Nothing in the run path raises a replan today, so the state is set to one
    // directly: what is under test is what `run replan` owes the trajectory once
    // a replan is taken, not what triggers it.
    const statePath = join(root, '.claude/ship/state.json')
    file(root, '.claude/ship/state.json', { ...JSON.parse(readFileSync(statePath, 'utf8')), replanPending: true })
    const offer = run(root, [...verify.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0 }] }]
    }).step
    assert.equal(offer.action, 'replan')
    const before = laneSpawnsLogged(root)

    file(root, '.claude/ship/replan.json', [
      { group: 2, tasks: THREE_GROUPS.tasks.filter(t => t.group === 2) }
    ])
    const replanned = run(root, [...offer.then.argv], { results: [{ revised: true }] }).step
    assert.equal(replanned.action, 'run-batch')
    assert.deepEqual(laneSpawnsLogged(root), [...before, ...replanned.lanes.map(l => l[0].id)])
  } finally {
    cleanup(root)
  }
})

test('the inter-wave budget is charged the checks\' own time when verify exec timed them', () => {
  const { root, batch } = verifiableRepo()
  try {
    // A timing left over from somewhere else is not this checkpoint's.
    file(root, VERIFY_TIMINGS_PATH, JSON.stringify({ kind: 'unit', exitCode: 0, durationMs: 999999 }) + '\n')
    const verify = completeBatch(root, batch)
    assert.equal(verify.action, 'verify')
    assert.equal(existsSync(join(root, VERIFY_TIMINGS_PATH)), false, 'the slate is cleared where the checks are named')

    // The round trip is backdated far past the budget: were it charged, the next
    // checkpoint would drop to typecheck only.
    const dispatched = manifestOf(root)
    file(root, '.claude/ship/run.json', {
      ...dispatched,
      verifyStartedAt: new Date(Date.now() - LIMITS.interWaveVerifyBudgetMs * 2).toISOString()
    })
    // What `interlock verify exec` records: a unit run, a re-run after a repair,
    // and a kind the plan never named. Each line carries the planned command
    // read from the plan file and an `at` after the plan, as the CLI writes it;
    // a line with neither no longer joins the report.
    const planned = JSON.parse(readFileSync(join(root, '.claude/ship/vplan-inter-wave.json'), 'utf8'))
    const command = planned.steps.find(s => s.kind === 'unit').command
    const at = new Date(Date.parse(planned.plannedAt) + 1000).toISOString()
    file(
      root,
      VERIFY_TIMINGS_PATH,
      [
        { kind: 'unit', exitCode: 1, durationMs: 1200, command, at },
        { kind: 'unit', exitCode: 0, durationMs: 800, command, at },
        { kind: 'e2e', exitCode: 0, durationMs: 50000, command: 'npm run e2e', at }
      ]
        .map(t => JSON.stringify(t))
        .join('\n') + '\n'
    )

    const next = run(root, [...verify.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0 }] }]
    }).step
    const folded = manifestOf(root)
    assert.equal(folded.verifyElapsedMs, 2000, 'both runs of the planned check, and nothing else')
    assert.equal(folded.verifyStartedAt, null)
    assert.ok(!(folded.banners || []).some(b => b.startsWith('VERIFY BUDGET CLOCKED BY ROUND TRIP')))
    assert.equal(existsSync(join(root, VERIFY_TIMINGS_PATH)), false, 'a timing is never charged twice')

    // So the next checkpoint still runs the suite.
    const second = completeBatch(root, next)
    assert.equal(second.action, 'verify')
    const plan = JSON.parse(readFileSync(join(root, '.claude/ship/vplan-inter-wave.json'), 'utf8'))
    assert.equal(plan.budgetExceeded, false)
    assert.ok(plan.steps.some(s => s.kind === 'unit'))
  } finally {
    cleanup(root)
  }
})

test('a checkpoint with no verify exec timing is charged the round trip, and says so', () => {
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    const dispatched = manifestOf(root)
    file(root, '.claude/ship/run.json', {
      ...dispatched,
      verifyStartedAt: new Date(Date.now() - 5000).toISOString()
    })
    run(root, [...verify.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0 }] }]
    })
    const folded = manifestOf(root)
    assert.ok(folded.verifyElapsedMs >= 5000, `the round trip was not charged (${folded.verifyElapsedMs}ms)`)
    const banner = (folded.banners || []).find(b => b.startsWith('VERIFY BUDGET CLOCKED BY ROUND TRIP:'))
    assert.ok(banner, 'a degraded clock is spoken, never silent')
    assert.match(banner, /interlock verify exec/)
    assert.match(banner, /\bunit\b/, 'and it names the check that went untimed')
  } finally {
    cleanup(root)
  }
})

// --- a rejected report is a finished task (fit-ship-and-graph-to-compiled-repos) ---
//
// A packet that cannot be used is a report that was lost, not work that was not
// done: the task is ticked, tallied as done, and named in a banner, and the next
// wave is told it has no validated report to read. None of it reaches the
// failure halt.

const REJECTED_SUMMARY = 'REJECTED-SUMMARY-TEXT-THAT-MUST-NOT-TRAVEL'

/** A lane result in which `rejectId` claims success behind a packet over the cap. */
function laneWithRejected(ids, rejectId) {
  const result = laneOk(ids)
  for (const t of result.tasks) {
    if (t.id === rejectId) t.handoff.summary = `${REJECTED_SUMMARY} ${'x'.repeat(3562)}`
  }
  return result
}

test('record-batch records a task whose packet was rejected as done, and says so without overriding the claim', () => {
  const { root, change } = repo('add-thing', {
    tasks: '# Tasks\n\n- [ ] 1.1 First\n- [ ] 1.2 Second\n'
  })
  try {
    const batch = toFirstBatch(root, change)
    const ids = batch.lanes.flat().map(t => t.id)
    const rejectedId = batch.lanes[0][0].id
    const recorded = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) =>
        laneWithRejected(batch.lanes[i].map(t => t.id), rejectedId)
      )
    }).step

    const rejectedBanners = (recorded.banners || []).filter(b => b.includes('HANDOFF REJECTED'))
    assert.equal(rejectedBanners.length, 1, 'one banner per batch that holds any')
    assert.ok(rejectedBanners[0].includes(rejectedId), 'the banner names the task')
    assert.ok(rejectedBanners[0].includes('the cap is'), 'and the reason it was rejected for')
    assert.ok(
      !(recorded.banners || []).some(b => b.includes('CLAIM OVERRIDDEN')),
      'claim and record agree, so nothing was overridden'
    )

    const tasks = readFileSync(join(root, `openspec/changes/${change}/tasks.md`), 'utf8')
    for (const id of ids) {
      assert.match(tasks, new RegExp(`- \\[x\\] ${id.replace('.', '\\.')}`), `${id} was not ticked`)
    }

    const row = manifestOf(root).waves.at(-1)
    assert.equal(row.failed, 0, 'a rejected report is not a failure')
    assert.deepEqual(row.reportRejected, [rejectedId])
    assert.deepEqual(recorded.recorded.reportRejected, [rejectedId])
  } finally {
    cleanup(root)
  }
})

// The banner's last clause says who reads a rejected report next. A later wave
// is briefed with it; the last wave has none, and a banner that claimed one would
// be a degradation spoken falsely.

/** Record the first (and, for `repo()`'s plan, only) wave with one packet rejected. */
function recordOnlyWaveRejecting(root, change, startFlags = []) {
  const batch = toFirstBatch(root, change, startFlags)
  const rejectedId = batch.lanes[0][0].id
  writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
  const step = run(root, [...batch.then.argv], {
    results: batch.spawns.map((_, i) => laneWithRejected(batch.lanes[i].map(t => t.id), rejectedId))
  }).step
  const banner = (step.banners || []).find(b => b.includes('HANDOFF REJECTED'))
  assert.ok(banner, `no HANDOFF REJECTED banner: ${JSON.stringify(step.banners)}`)
  return { step, banner, rejectedId }
}

const NEXT_WAVE_TOLD = 'the next wave is told'

test('a rejected report on the last wave does not claim a next wave was told', () => {
  const { root, change } = repo('add-thing', {
    tasks: '# Tasks\n\n- [ ] 1.1 First\n- [ ] 1.2 Second\n'
  })
  try {
    const { step, banner } = recordOnlyWaveRejecting(root, change)
    assert.equal(step.action, 'verify-final', 'fixture: this was the last wave')
    assert.ok(!banner.includes(NEXT_WAVE_TOLD), `the banner claims a wave that does not exist: ${banner}`)
    assert.match(banner, /no later wave remains/)
    assert.match(banner, /final verification is the only check/)
    assert.match(banner, /not counted toward the task-failure cap/, 'the rest of the banner is unchanged')
  } finally {
    cleanup(root)
  }
})

test('on the last wave of a reviewed run the banner names the review, and under --apply-only that nothing checks', () => {
  const reviewed = repo('add-thing', { tasks: '# Tasks\n\n- [ ] 1.1 First\n- [ ] 1.2 Second\n' })
  try {
    const { step, banner } = recordOnlyWaveRejecting(reviewed.root, reviewed.change, ['--strict'])
    assert.equal(step.action, 'review')
    assert.ok(!banner.includes(NEXT_WAVE_TOLD))
    assert.match(banner, /the review is told instead/)
  } finally {
    cleanup(reviewed.root)
  }

  const applyOnly = repo('add-thing', { tasks: '# Tasks\n\n- [ ] 1.1 First\n- [ ] 1.2 Second\n' })
  try {
    const { step, banner } = recordOnlyWaveRejecting(applyOnly.root, applyOnly.change, ['--apply-only'])
    assert.equal(step.action, 'close')
    assert.ok(!banner.includes(NEXT_WAVE_TOLD))
    assert.match(banner, /--apply-only/)
    assert.match(banner, /nothing in this run checks/)
  } finally {
    cleanup(applyOnly.root)
  }
})

test('a rejected report with a later wave still says the next wave is told', () => {
  const { root, batch } = verifiableRepo()
  try {
    const rejectedId = batch.lanes.flat()[0].id
    const verify = completeBatchRejecting(root, batch, rejectedId)
    const banner = (verify.banners || []).find(b => b.includes('HANDOFF REJECTED'))
    assert.ok(banner, 'the batch raised no HANDOFF REJECTED banner')
    assert.ok(banner.includes(NEXT_WAVE_TOLD), `a later wave exists and the banner does not say so: ${banner}`)
  } finally {
    cleanup(root)
  }
})

test('the review briefing names every task that filed no validated report, and not what it said', () => {
  const { root, change } = repo('add-thing', {
    tasks: '# Tasks\n\n- [ ] 1.1 First\n- [ ] 1.2 Second\n'
  })
  try {
    const { step: review, rejectedId } = recordOnlyWaveRejecting(root, change, ['--strict'])
    assert.equal(review.action, 'review')
    const prompt = review.spawns[0].prompt
    assert.match(prompt, /UNVALIDATED REPORTS/)
    assert.ok(prompt.includes(`[${rejectedId}]`), 'the review is told which task')
    assert.ok(prompt.includes('the cap is'), 'and why its report was rejected')
    assert.ok(prompt.includes('README.md'), 'and the path it reported touching')
    assert.ok(!prompt.includes(REJECTED_SUMMARY), 'but never the text of the rejected packet')
    // The review is a fan-out, so EVERY reviewer's own briefing carries the block,
    // after its rubric and scope and ahead of the rules it judges under (spec
    // ship/run-program, "emit the review, remediation and handoff steps": the
    // briefing carries the run's unvalidated-reports block).
    for (const sp of review.spawns) {
      assert.ok(sp.prompt.includes(`[${rejectedId}]`), `${sp.label} is told which task`)
      const at = sp.prompt.indexOf('UNVALIDATED REPORTS')
      assert.ok(
        at > sp.prompt.indexOf('SCOPE (computed by the CLI') && at < sp.prompt.indexOf('RUN AND MEASURE'),
        `${sp.label}: after its own scope, ahead of the rules it judges under`
      )
    }
  } finally {
    cleanup(root)
  }
})

test('a review of a run that rejected no report is briefed as it always was', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--strict'])
    assert.equal(review.action, 'review')
    assert.doesNotMatch(review.spawns[0].prompt, /UNVALIDATED REPORTS/)
  } finally {
    cleanup(root)
  }
})

/** Report every lane of `batch` ok, with `rejectId`'s packet over the cap. */
function completeBatchRejecting(root, batch, rejectId) {
  for (const task of batch.lanes.flat()) {
    file(root, srcOf(task.id), `export const v = '${task.id}'\n`)
  }
  return run(root, [...batch.then.argv], {
    results: batch.spawns.map((_, i) => ({
      tasks: batch.lanes[i].map(t => ({
        id: t.id,
        outcome: 'ok',
        filesChanged: [srcOf(t.id)],
        handoff: {
          schema: 'interlock.wave-handoff/1',
          taskId: t.id,
          status: 'ok',
          summary: t.id === rejectId ? `${REJECTED_SUMMARY} ${'x'.repeat(3562)}` : 'done',
          evidence: [`${srcOf(t.id)}:1`],
          next: 'nothing',
          blocker: null
        }
      }))
    }))
  }).step
}

test('the next wave\'s briefing says which task filed no validated report, and not what it said', () => {
  const { root, batch } = verifiableRepo()
  try {
    const rejectedId = batch.lanes.flat()[0].id
    const verify = completeBatchRejecting(root, batch, rejectedId)
    assert.equal(verify.action, 'verify')
    const next = run(root, [...verify.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0 }] }]
    }).step
    assert.equal(next.action, 'run-batch')

    const prompts = next.spawns.map(s => s.prompt)
    assert.ok(prompts.length > 0)
    for (const prompt of prompts) {
      assert.ok(prompt.includes('NO VALIDATED REPORT'), 'every lane of the next wave is told')
      assert.ok(prompt.includes(`[${rejectedId}]`), 'and which task')
      assert.ok(prompt.includes(srcOf(rejectedId)), 'and the path it reported touching')
      assert.ok(!prompt.includes(REJECTED_SUMMARY), 'but never the text of the rejected packet')
    }
  } finally {
    cleanup(root)
  }
})

// --- the inter-wave verify budget is fixed when the run starts ---------------

/**
 * A multi-group repo whose profile carries `unit.timeout_ms` (or does not),
 * written BEFORE `run start` because the run reads it once, there.
 */
function budgetRepo({ timeoutMs, classified = THREE_GROUPS, typecheck } = {}) {
  const ids = classified.tasks.map(t => t.id)
  const { root, change } = repo('add-thing', {
    tasks: `# Tasks\n\n${ids.map(id => `- [ ] ${id} Edit ${srcOf(id)}`).join('\n')}\n`
  })
  const unit = { command: 'node --test', cwd: '.', single_file: 'node --test <path>' }
  if (timeoutMs !== undefined) unit.timeout_ms = timeoutMs
  // A typecheck command is the one check that survives a spent budget, so a
  // profile that names one never produces an empty inter-wave plan.
  const extra = typecheck ? { typecheck: { command: typecheck, cwd: '.' } } : {}
  const writeProfile = ms =>
    file(root, '.claude/testing/profile.json', { version: 1, unit: { ...unit, timeout_ms: ms }, ...extra })
  file(root, '.claude/testing/profile.json', { version: 1, unit, ...extra })
  const started = run(root, ['run', 'start', '--change', change, '--mode', 'waves']).step
  file(root, '.claude/ship/classified.json', classified)
  const batch = run(root, [...started.then.argv]).step
  return { root, change, batch, writeProfile }
}

const interWavePlan = root =>
  JSON.parse(readFileSync(join(root, '.claude/ship/vplan-inter-wave.json'), 'utf8'))

const setManifest = (root, over) => file(root, '.claude/ship/run.json', { ...manifestOf(root), ...over })

test('a run records its inter-wave verify budget at start, from the profile it located', () => {
  const withTimeout = budgetRepo({ timeoutMs: 120000 })
  try {
    assert.deepEqual(manifestOf(withTimeout.root).verifyBudget, {
      ms: LIMITS.interWaveVerifications * 120000,
      source: 'profile',
      timeoutMs: 120000
    })
  } finally {
    cleanup(withTimeout.root)
  }

  const without = budgetRepo()
  try {
    assert.deepEqual(manifestOf(without.root).verifyBudget, {
      ms: LIMITS.interWaveVerifyBudgetMs,
      source: 'published',
      timeoutMs: null
    })
  } finally {
    cleanup(without.root)
  }
})

test('the recorded budget is what bounds a checkpoint, and a run without one gets the published budget', () => {
  const elapsed = 160000
  assert.ok(elapsed >= LIMITS.interWaveVerifyBudgetMs, 'fixture: past the published budget')

  const recorded = budgetRepo({ timeoutMs: 120000 })
  try {
    setManifest(recorded.root, { verifyElapsedMs: elapsed })
    const verify = completeBatch(recorded.root, recorded.batch)
    assert.equal(verify.action, 'verify')
    assert.equal(verify.skipped, false)
    const plan = interWavePlan(recorded.root)
    assert.equal(plan.budgetMs, LIMITS.interWaveVerifications * 120000)
    assert.equal(plan.budgetExceeded, false)
    assert.ok(plan.steps.some(s => s.kind === 'unit'), 'the suite runs under the profile\'s budget')
  } finally {
    cleanup(recorded.root)
  }

  const older = budgetRepo({ timeoutMs: 120000 })
  try {
    const manifest = manifestOf(older.root)
    delete manifest.verifyBudget
    file(older.root, '.claude/ship/run.json', { ...manifest, verifyElapsedMs: elapsed })
    const verify = completeBatch(older.root, older.batch)
    assert.equal(verify.action, 'verify')
    const plan = interWavePlan(older.root)
    assert.equal(plan.budgetMs, LIMITS.interWaveVerifyBudgetMs, 'no record, so the published budget')
    assert.equal(plan.budgetExceeded, true)
    assert.ok(!plan.steps.some(s => s.kind === 'unit'))
    assert.ok(
      !(verify.banners || []).some(b => b.includes('VERIFY BUDGET')),
      'a run from before the budget was recorded says nothing about its absence'
    )
  } finally {
    cleanup(older.root)
  }
})

test('a profile rewritten after the run started does not move the run\'s budget', () => {
  const { root, batch, writeProfile } = budgetRepo({ timeoutMs: 120000 })
  try {
    const recordedMs = LIMITS.interWaveVerifications * 120000
    writeProfile(1)
    const first = completeBatch(root, batch)
    assert.equal(first.action, 'verify')
    assert.equal(interWavePlan(root).budgetMs, recordedMs, 'lowered to 1 mid-run: unmoved')

    const next = run(root, [...first.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0 }] }]
    }).step
    writeProfile(900000)
    const second = completeBatch(root, next)
    assert.equal(second.action, 'verify')
    assert.equal(interWavePlan(root).budgetMs, recordedMs, 'raised to 900000 mid-run: unmoved')
    assert.deepEqual(manifestOf(root).verifyBudget.timeoutMs, 120000)
  } finally {
    cleanup(root)
  }
})

// --- a budget left at the floor says why it ran out ---------------------------

const FLOOR_BANNER = 'VERIFY BUDGET AT THE PUBLISHED FLOOR'
const floorBanners = step => (step.banners || []).filter(b => b.includes(FLOOR_BANNER))

test('a reduced checkpoint on a budget left at the floor names the cause and the remedy, once', () => {
  const { root, batch } = budgetRepo()
  try {
    assert.equal(manifestOf(root).verifyBudget?.timeoutMs, null, 'fixture: the profile carries no timeout')
    setManifest(root, { verifyElapsedMs: LIMITS.interWaveVerifyBudgetMs })

    const first = completeBatch(root, batch)
    assert.equal(first.skipped, true)
    assert.equal(first.reason, 'verify-budget-exceeded')
    const banners = floorBanners(first)
    assert.equal(banners.length, 1)
    assert.match(banners[0], /\/interlock:fix-tests --reconfigure/)
    assert.equal(manifestOf(root).verifyBudgetFloorSpoken, true)

    const next = run(root, [...first.then.argv]).step
    assert.equal(next.action, 'run-batch')
    const second = completeBatch(root, next)
    assert.equal(second.skipped, true, 'the second checkpoint is reduced as well')
    assert.equal(second.reason, 'verify-budget-exceeded')
    assert.deepEqual(floorBanners(second), [], 'and the banner is not raised a second time')
  } finally {
    cleanup(root)
  }
})

// A profile that names a typecheck command never produces an empty plan: past
// the budget its checkpoint is cut to typecheck alone, which drops the suite
// exactly as an empty plan does. The banner belongs to the reduction, not to the
// emptiness — or the repositories with a typecheck step would never be told.
test('a checkpoint cut to typecheck alone on a floor budget names the cause too, once', () => {
  const { root, batch } = budgetRepo({ typecheck: 'node --check src/mod11.ts' })
  try {
    assert.equal(manifestOf(root).verifyBudget?.timeoutMs, null, 'fixture: the profile carries no timeout')
    setManifest(root, { verifyElapsedMs: LIMITS.interWaveVerifyBudgetMs })

    const first = completeBatch(root, batch)
    assert.equal(first.action, 'verify')
    assert.equal(first.skipped, false, 'typecheck survives the budget, so the checkpoint still dispatches')
    const plan = interWavePlan(root)
    assert.equal(plan.budgetExceeded, true)
    assert.deepEqual(plan.steps.map(s => s.kind), ['typecheck'], 'the suite was dropped for the budget')
    const banners = floorBanners(first)
    assert.equal(banners.length, 1, `a reduced checkpoint raised no floor banner: ${JSON.stringify(first.banners)}`)
    assert.match(banners[0], /\/interlock:fix-tests --reconfigure/)
    assert.equal(manifestOf(root).verifyBudgetFloorSpoken, true)

    const next = run(root, [...first.then.argv], {
      results: [{ results: [{ kind: 'typecheck', exitCode: 0 }] }]
    }).step
    assert.equal(next.action, 'run-batch')
    const second = completeBatch(root, next)
    assert.equal(second.skipped, false, 'the second checkpoint is reduced the same way')
    assert.deepEqual(floorBanners(second), [], 'and the banner is not raised a second time')
  } finally {
    cleanup(root)
  }
})

test('a checkpoint inside its budget raises no floor banner, with or without a typecheck command', () => {
  const { root, batch } = budgetRepo({ typecheck: 'node --check src/mod11.ts' })
  try {
    const verify = completeBatch(root, batch)
    assert.equal(verify.action, 'verify')
    assert.equal(interWavePlan(root).budgetExceeded, false)
    assert.deepEqual(floorBanners(verify), [])
    assert.notEqual(manifestOf(root).verifyBudgetFloorSpoken, true)
  } finally {
    cleanup(root)
  }
})

test('the floor banner is not raised when the profile\'s own allowance put the budget there', () => {
  const { root, batch } = budgetRepo({ timeoutMs: 1 })
  try {
    assert.deepEqual(manifestOf(root).verifyBudget, {
      ms: LIMITS.interWaveVerifyBudgetMs,
      source: 'published',
      timeoutMs: 1
    })
    setManifest(root, { verifyElapsedMs: LIMITS.interWaveVerifyBudgetMs })
    const verify = completeBatch(root, batch)
    assert.equal(verify.skipped, true)
    assert.equal(verify.reason, 'verify-budget-exceeded')
    assert.deepEqual(floorBanners(verify), [], 'that profile had its say, and the banner would be false')
  } finally {
    cleanup(root)
  }
})

test('the floor banner is never raised for a budget the profile supplied', () => {
  const { root, batch } = budgetRepo({ timeoutMs: 120000 })
  try {
    setManifest(root, { verifyElapsedMs: LIMITS.interWaveVerifications * 120000 })
    const verify = completeBatch(root, batch)
    assert.equal(verify.skipped, true)
    assert.equal(verify.reason, 'verify-budget-exceeded')
    assert.deepEqual(floorBanners(verify), [])
  } finally {
    cleanup(root)
  }
})

// --- every spawn's effort (dispatch-published-effort) ------------------------
//
// Every effort `interlock limits` publishes has a reader, and every spawn the
// program can emit either reads one or inherits the host's on purpose. Each
// value below is read from `lib/limits.mjs`, never written as a level here, so
// a retune of the table moves these assertions with it.

/** The spawn a verify step carries, asserted to exist so a skip cannot pass. */
function verifySpawnOf(step) {
  assert.equal(step.skipped, false, `${step.action} skipped, so it emitted no verify spawn to check`)
  assert.equal(step.spawns.length, 1, `${step.action} emits one verify spawn`)
  return step.spawns[0]
}

test('an inter-wave verify spawn carries the published verify effort', () => {
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    assert.equal(verify.action, 'verify')
    assert.equal(verify.context, 'inter-wave')
    const s = verifySpawnOf(verify)
    assert.equal(s.kind, 'verify')
    assert.equal(s.effort, EFFORT.verify, `${s.label} must carry EFFORT.verify, not the host default`)
    assert.equal(s.model, limitsModule.VERIFY_MODEL, 'the first inter-wave check runs on the published verify model')
  } finally {
    cleanup(root)
  }
})

const RED_UNIT = [{ results: [{ kind: 'unit', exitCode: 1, total: 3, passed: 2, failed: 1, failures: ['boom'] }] }]

test('an inter-wave fix attempt after a red judge carries the published verify retry effort', () => {
  // Rewritten pin (route-spawn-effort-by-the-model-guide D22): it pins "A verify
  // spawn SHALL carry the verify effort on a first attempt and the retry effort
  // on a fix attempt". Fix attempts 1 and 2 both read EFFORT.verifyRetry.
  assert.ok(EFFORT.verifyRetry, 'the retry effort must be published for this test to mean anything')
  assert.notEqual(EFFORT.verifyRetry, EFFORT.verify, 'the retry is one published step above the first attempt')
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    assert.equal(verify.action, 'verify')
    assert.equal(verifySpawnOf(verify).effort, EFFORT.verify, 'the initial attempt carries EFFORT.verify')
    const retry = run(root, [...verify.then.argv], { results: RED_UNIT }).step
    assert.equal(retry.action, 'verify')
    assert.equal(retry.fixAttempt, 1)
    const s = verifySpawnOf(retry)
    assert.equal(s.effort, EFFORT.verifyRetry, `${s.label} (fix attempt 1) must carry EFFORT.verifyRetry`)

    const second = run(root, [...retry.then.argv], { results: RED_UNIT }).step
    assert.equal(second.action, 'verify')
    assert.equal(second.fixAttempt, 2)
    const s2 = verifySpawnOf(second)
    assert.equal(s2.effort, EFFORT.verifyRetry, `${s2.label} (fix attempt 2) must carry EFFORT.verifyRetry`)
  } finally {
    cleanup(root)
  }
})

test('a fix attempt resumed after a halt routes at the retry effort, derived from the step', () => {
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    const retry = run(root, [...verify.then.argv], { results: RED_UNIT }).step
    assert.equal(retry.fixAttempt, 1)
    // A fresh process re-reads the owed step from the state with `run next`,
    // which the sequence guard admits once the manifest names no continuation.
    const manifestPath = join(root, '.claude/ship/run.json')
    writeFileSync(manifestPath, JSON.stringify({ ...manifestOf(root), lastThen: null }, null, 2) + '\n')
    const again = run(root, ['run', 'next']).step
    assert.equal(again.action, 'verify')
    assert.equal(again.fixAttempt, 1)
    assert.equal(verifySpawnOf(again).effort, EFFORT.verifyRetry)
  } finally {
    cleanup(root)
  }
})

test('the agent-spawn rows logSpawns appends carry the step effort, or inherit', () => {
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    const retry = run(root, [...verify.then.argv], { results: RED_UNIT }).step
    const rows = readFileSync(join(root, '.claude/ship/runs', `${manifestOf(root).runId}.jsonl`), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line))
      .filter(e => e.type === 'agent-spawn')
    const verifyRows = rows.filter(e => e.kind === 'verify')
    assert.equal(verifyRows.length, 2, 'the initial attempt and the fix attempt')
    assert.equal(verifyRows[0].effort, verifySpawnOf(verify).effort)
    assert.equal(verifyRows[0].effort, EFFORT.verify)
    assert.equal(verifyRows[1].effort, verifySpawnOf(retry).effort)
    assert.equal(verifyRows[1].effort, EFFORT.verifyRetry)
    for (const e of rows) assert.ok(Object.hasOwn(e, 'effort'), `${e.label} carries the key`)
  } finally {
    cleanup(root)
  }
})

test('the replan ping, which carries no effort, is recorded as inherit', () => {
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    const statePath = join(root, '.claude/ship/state.json')
    file(root, '.claude/ship/state.json', { ...JSON.parse(readFileSync(statePath, 'utf8')), replanPending: true })
    const offer = run(root, [...verify.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0 }] }]
    }).step
    assert.equal(offer.action, 'replan')
    const pings = readFileSync(join(root, '.claude/ship/runs', `${manifestOf(root).runId}.jsonl`), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line))
      .filter(e => e.type === 'agent-spawn' && e.kind === 'ping')
    assert.equal(pings.length, 1)
    assert.equal(pings[0].effort, 'inherit')
  } finally {
    cleanup(root)
  }
})

test('the handoff and commit spawn rows record inherit; skeptic and remediation rows their effort', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--strict'])
    writeFanout(root, { blockers: 1 })
    const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    const round1 = run(root, [...found.then.argv], { results: found.spawns.map(() => ({ ok: true })) }).step
    writeReview(root, {})
    const verdict = run(root, [...round1.then.argv], { results: [{ ok: true }] }).step
    const verified = run(root, [...verdict.then.argv], { results: [{ ok: true }] }).step
    const handoff = run(root, [...verified.then.argv]).step
    assert.equal(handoff.action, 'handoff')
    const commit = run(root, [...handoff.then.argv], {
      results: [{ ok: true, manualTestPlan: false, skipReason: 'backend only', scenariosChecked: 0 }]
    }).step
    assert.equal(commit.action, 'commit')

    const rows = readFileSync(join(root, '.claude/ship/runs', `${manifestOf(root).runId}.jsonl`), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line))
      .filter(e => e.type === 'agent-spawn')
    const byKind = kind => rows.filter(e => e.kind === kind)
    for (const kind of ['handoff', 'commit']) {
      assert.ok(byKind(kind).length > 0, `a ${kind} row was logged`)
      for (const e of byKind(kind)) assert.equal(e.effort, 'inherit', `${e.label} (${kind})`)
    }
    // The planner spawn runs before the run has an id, so `logSpawns` owes it no
    // row; any planner row that is written still records `inherit`.
    for (const e of byKind('planner')) assert.equal(e.effort, 'inherit', e.label)
    for (const kind of ['skeptic', 'remediate']) {
      assert.ok(byKind(kind).length > 0, `a ${kind} row was logged`)
      for (const e of byKind(kind)) assert.equal(e.effort, EFFORT.skeptic, `${e.label} (${kind})`)
    }
  } finally {
    cleanup(root)
  }
})

test('the final verify spawn carries the published verify effort', () => {
  const { root, batch } = verifiableRepo({ tasks: THREE_GROUPS.tasks.filter(t => t.group === 1) })
  try {
    const final = completeBatch(root, batch)
    assert.equal(final.action, 'verify-final')
    assert.equal(final.context, 'final')
    const s = verifySpawnOf(final)
    assert.equal(s.kind, 'verify')
    assert.equal(s.effort, EFFORT.verifyFinal, `${s.label} must carry EFFORT.verifyFinal, not the host default`)
  } finally {
    cleanup(root)
  }
})

// --- each verify check carries the model and effort published for it --------
//
// (spec: effort-routing, stop-retrying-expected-red-checks D5 to D8.) The first
// inter-wave check runs on the published verify model, a fix attempt and the
// final check run on the session model, each at its own published effort. Every
// published value is asserted to be a non-empty string before it is compared, so
// a missing export cannot equal a field the spawn also omits.

test('the first inter-wave verify spawn carries the published verify model and effort', () => {
  const model = limitsModule.VERIFY_MODEL
  assert.equal(typeof model, 'string', 'VERIFY_MODEL must be published')
  assert.ok(model.length > 0)
  assert.equal(typeof EFFORT.verify, 'string')
  assert.ok(EFFORT.verify.length > 0)
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    assert.equal(verify.action, 'verify')
    assert.equal(verify.context, 'inter-wave')
    assert.equal(verify.fixAttempt ?? 0, 0, 'the initial attempt')
    const s = verifySpawnOf(verify)
    assert.equal(s.kind, 'verify')
    assert.equal(s.model, model, `${s.label} must carry the published verify model`)
    assert.equal(s.effort, EFFORT.verify, `${s.label} must carry EFFORT.verify`)
  } finally {
    cleanup(root)
  }
})

test('the final verify spawn carries no model and the published final verify effort', () => {
  assert.equal(typeof EFFORT.verifyFinal, 'string', 'EFFORT.verifyFinal must be published')
  assert.ok(EFFORT.verifyFinal.length > 0)
  const { root, batch } = verifiableRepo({ tasks: THREE_GROUPS.tasks.filter(t => t.group === 1) })
  try {
    const final = completeBatch(root, batch)
    assert.equal(final.action, 'verify-final')
    const s = verifySpawnOf(final)
    assert.equal(s.kind, 'verify')
    assert.equal(s.model, null, `${s.label}: the commit gate stays on the session model`)
    assert.equal(s.effort, EFFORT.verifyFinal, `${s.label} must carry EFFORT.verifyFinal`)
  } finally {
    cleanup(root)
  }
})

test('a red final suite halts, and its close summary names the failing tests under the headline', () => {
  const { root, batch } = verifiableRepo({ tasks: THREE_GROUPS.tasks.filter(t => t.group === 1) })
  try {
    const final = completeBatch(root, batch)
    assert.equal(final.action, 'verify-final')
    const failures = [{ test: 'adds the thing', file: 'test/thing.test.mjs', message: 'Error: boom' }]
    const halted = run(root, [...final.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 1, total: 3, passed: 2, failed: 1, failures }] }]
    }).step
    assert.equal(halted.action, 'halt')
    assert.match(halted.reason, /unit suite is red/)
    const closed = runAny(root, [...halted.then.argv]).step
    const lines = closed.summary.split('\n')
    assert.match(lines[0], /^SHIP HALTED — unit suite is red/)
    assert.equal(lines[1], '  failing: adds the thing (test/thing.test.mjs)')
    assert.ok(lines.some(l => l.startsWith('  person: fix the tests the failing: row names')), closed.summary)
  } finally {
    cleanup(root)
  }
})

// --- the second look at a final run that was red on timeouts alone -----------

/** Append one measured line, as `interlock verify exec` does, to the run's record and to `record` when given. */
function measureUnit(root, command, exitCode, record) {
  const line = JSON.stringify({ kind: 'unit', exitCode, durationMs: 5, command, at: new Date().toISOString() }) + '\n'
  for (const path of ['.claude/ship/verify-timings.jsonl', record].filter(Boolean)) appendFileSync(join(root, path), line)
}

/**
 * Drive a run to its final check and report two timeouts in one file, as a slow machine gives them.
 * The check after its first wave was green, which is what a second look holds the final count to;
 * `single` leaves that wave out, and `measured` is the command the final run's line records.
 */
function timedOutFinal(over = {}, { single = false, measured = 'node --test', before = () => {}, wrote = [] } = {}) {
  const r = verifiableRepo({ tasks: THREE_GROUPS.tasks.filter(t => t.group <= (single ? 1 : 2)) })
  file(r.root, 'test/slow.test.mjs', "import 'node:test'\n")
  let final = completeBatch(r.root, r.batch, [], wrote)
  if (!single) {
    assert.equal(final.context, 'inter-wave')
    const green = [{ results: [{ kind: 'unit', exitCode: 0, total: 9, passed: 9, failed: 0, skipped: 0 }] }]
    final = completeBatch(r.root, run(r.root, [...final.then.argv], { results: green }).step)
  }
  assert.equal(final.action, 'verify-final')
  before(r.root)
  measureUnit(r.root, measured, 1)
  const step = run(r.root, [...final.then.argv], {
    results: [
      {
        results: [
          {
            kind: 'unit', exitCode: 1, total: 9, passed: 7, failed: 2, failedFiles: 1, errors: 0, failures: ['connects', 'saves'],
            timedOut: ['test/slow.test.mjs > connects: Hook timed out in 10000ms.', 'test/slow.test.mjs > saves: Test timed out in 5000ms.'],
            ...over
          }
        ]
      }
    ]
  }).step
  return { ...r, step }
}

const SECOND_LOOK_RECORD = '.claude/ship/second-look-exec.jsonl'

test('a final run red on timeouts alone is looked at once more, and commits when each file passes alone', () => {
  const { root, step } = timedOutFinal()
  try {
    assert.equal(step.action, 'verify-final')
    assert.equal(step.context, 'second-look')
    assert.deepEqual(step.then.argv, ['run', 'judge', '--context', 'second-look'])
    const s = verifySpawnOf(step)
    assert.equal(s.model, limitsModule.VERIFY_MODEL, 'it runs files and reports')
    const brief = readFileSync(join(root, s.promptPath), 'utf8')
    assert.match(brief, /verify exec --kind unit .*--command 'node --test test\/slow\.test\.mjs'/)

    measureUnit(root, 'node --test test/slow.test.mjs', 0, SECOND_LOOK_RECORD)
    const commit = run(root, [...step.then.argv], {
      results: [{ files: [{ path: 'test/slow.test.mjs', exitCode: 0, passing: 2 }] }]
    }).step
    assert.equal(commit.action, 'commit')
    assert.ok(commit.banners.some(b => b.startsWith('SECOND LOOK PASSED: ')), JSON.stringify(commit.banners))

    const verdict = JSON.parse(readFileSync(join(root, '.claude/ship/verify-final.json'), 'utf8'))
    assert.equal(verdict.halt, false)
    assert.equal(verdict.unit.status, 'timed-out-alone-green')
    const closed = run(root, [...commit.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.match(closed.summary, /^SECOND LOOK PASSED: .*no full green run/m, 'the owner reads it at the close')
    const suite = evidenceOf(root).result.signals.find(x => x.id === 'verify.suite')
    assert.equal(suite.band, 'amber')
    assert.match(suite.evidence.join('\n'), /no full green run/)
  } finally {
    cleanup(root)
  }
})

test('a file that fails on its own keeps the halt the full run earned, whatever the agent reports', () => {
  const { root, step } = timedOutFinal()
  try {
    measureUnit(root, 'node --test test/slow.test.mjs', 1, SECOND_LOOK_RECORD)
    const halted = run(root, [...step.then.argv], {
      results: [{ files: [{ path: 'test/slow.test.mjs', exitCode: 0, passing: 2 }] }]
    }).step
    assert.equal(halted.action, 'halt')
    assert.match(halted.reason, /unit suite is red/)
    assert.ok(halted.banners.some(b => b.startsWith('SECOND LOOK FAILED: test/slow.test.mjs (exit 1)')), JSON.stringify(halted.banners))
    const closed = runAny(root, [...halted.then.argv]).step
    assert.equal(closed.summary.split('\n')[1], '  failing: connects; saves')
  } finally {
    cleanup(root)
  }
})

/** The step a second look was refused or never owed: the halt, with the banner it carries. */
function noSecondLook(over, how) {
  const { root, step } = timedOutFinal(over, how)
  cleanup(root)
  assert.equal(step.action, 'halt', JSON.stringify(step.banners))
  return step.banners.filter(b => b.startsWith('SECOND LOOK'))
}

test('a real failure beside a timeout halts, however the runner counts the two', () => {
  const typeError = "test/other.test.mjs > adds: TypeError: Cannot read properties of undefined (reading 'x')"
  // node:test: the timeout is cancelled and the TypeError is the one failed test.
  assert.deepEqual(
    noSecondLook({ failed: 1, cancelled: 1, failures: [typeError], timedOut: ["test/slow.test.mjs > saves: 'test timed out after 1000ms'"] }),
    []
  )
  // vitest: one test whose body and hook both ran out of time is two entries.
  const twice = ['test/slow.test.mjs > saves: Error: Test timed out in 5000ms.', 'test/slow.test.mjs > saves: Error: Hook timed out in 10000ms.']
  assert.deepEqual(noSecondLook({ failures: ['saves', typeError], timedOut: twice }), [])
  const [said] = noSecondLook({ failures: ['saves'], timedOut: twice })
  assert.match(said, /^SECOND LOOK NOT TAKEN: .*2 tests failed or were cancelled, and it named 1 timeout/)
})

test('an error outside any test beside a timeout halts, though every count of tests and files is right', () => {
  const [said] = noSecondLook({ errors: 1 })
  assert.match(said, /^SECOND LOOK NOT TAKEN: .*1 error outside any test/)
})

test('a suite cut short at its first failure halts, with an earlier green check and without one', () => {
  const cut = { total: 400, passed: 2, failed: 1, skipped: 397, failures: ['saves'], timedOut: ['test/slow.test.mjs > saves: Test timed out in 5000ms.'] }
  assert.match(noSecondLook(cut)[0], /^SECOND LOOK NOT TAKEN: .*skipped 397 tests and the last green check 0/)
  assert.match(noSecondLook(cut, { single: true })[0], /^SECOND LOOK NOT TAKEN: .*no earlier check of this run saw the suite green/)
})

test('a measured run of one file is not a measured run of the suite', () => {
  assert.match(noSecondLook({}, { measured: 'node --test test/slow.test.mjs' })[0], /^SECOND LOOK NOT TAKEN: .*measured the unit command to its end/)
  const old = root => file(root, '.claude/ship/verify-timings.jsonl', JSON.stringify({ kind: 'unit', exitCode: 1, durationMs: 5, command: 'node --test', at: '2020-01-01T00:00:00.000Z' }) + '\n')
  assert.match(noSecondLook({}, { measured: 'npm run other', before: old })[0], /measured the unit command to its end/)
})

test('the second look is allowed at least the time the whole suite took', () => {
  const { root, step } = timedOutFinal({}, {
    measured: 'npm run other',
    before: r => appendFileSync(join(r, '.claude/ship/verify-timings.jsonl'), JSON.stringify({ kind: 'unit', exitCode: 1, durationMs: 654321, command: 'node --test', at: new Date().toISOString() }) + '\n')
  })
  try {
    assert.equal(step.context, 'second-look', JSON.stringify(step.banners))
    assert.match(readFileSync(join(root, verifySpawnOf(step).promptPath), 'utf8'), /654321 ms/)
  } finally {
    cleanup(root)
  }
})

test('a failed second look names the changed tree first and marks what it left out', () => {
  const names = Array.from({ length: LIMITS.haltFailingTests + 3 }, (_, i) => `test/slow${i}.test.mjs`)
  const { root, step } = timedOutFinal(
    { total: 20, passed: 20 - names.length, failed: names.length, failedFiles: names.length, failures: names, timedOut: names.map(n => `${n} > x: Test timed out in 5000ms.`) },
    { before: r => names.forEach(n => file(r, n, "import 'node:test'\n")) }
  )
  try {
    assert.equal(step.context, 'second-look', JSON.stringify(step.banners))
    for (const n of names) measureUnit(root, `node --test ${n}`, 1, SECOND_LOOK_RECORD)
    file(root, srcOf('1.1'), 'export const v = 2\n')
    const halted = run(root, [...step.then.argv], { results: [{ files: [] }] }).step
    const [said] = halted.banners.filter(b => b.startsWith('SECOND LOOK FAILED: '))
    assert.ok(said.startsWith('SECOND LOOK FAILED: the tree changed while it ran: '), said)
    assert.match(said, new RegExp(`; and ${names.length + 1 - LIMITS.haltFailingTests} more — the halt stands$`))
  } finally {
    cleanup(root)
  }
})

test('a file edited while the second look ran fails it, and a report the run wrote does not', () => {
  for (const edited of [true, false]) {
    // The full run wrote the report too, so the look rewrites a file that was there before it.
    const { root, step } = timedOutFinal({}, { before: r => file(r, 'coverage/report.txt', 'written by the full run\n') })
    try {
      measureUnit(root, 'node --test test/slow.test.mjs', 0, SECOND_LOOK_RECORD)
      file(root, 'coverage/report.txt', 'written by the runner\n')
      if (edited) file(root, srcOf('1.1'), 'export const v = 2\n')
      const next = run(root, [...step.then.argv], { results: [{ files: [{ path: 'test/slow.test.mjs', exitCode: 0, passing: 2 }] }] }).step
      assert.equal(next.action, edited ? 'halt' : 'commit', JSON.stringify(next.banners))
      if (edited) assert.ok(next.banners.some(b => b.startsWith('SECOND LOOK FAILED: the tree changed while it ran: ') && b.includes(srcOf('1.1'))), JSON.stringify(next.banners))
    } finally {
      cleanup(root)
    }
  }
})

test('one assertion among the timeouts halts at once, and timeouts nobody can place say why there was no look', () => {
  const mixed = timedOutFinal({ timedOut: ['test/slow.test.mjs > connects: Hook timed out in 10000ms.', 'test/slow.test.mjs > saves: AssertionError: expected 3 to be 4'] })
  try {
    assert.equal(mixed.step.action, 'halt')
    assert.ok(!mixed.step.banners.some(b => b.startsWith('SECOND LOOK')), JSON.stringify(mixed.step.banners))
  } finally {
    cleanup(mixed.root)
  }
  const unplaced = timedOutFinal({ timedOut: ['connects: Hook timed out in 10000ms.', 'saves: Test timed out in 5000ms.'] })
  try {
    assert.equal(unplaced.step.action, 'halt')
    assert.ok(unplaced.step.banners.some(b => /^SECOND LOOK NOT TAKEN: .*named no test file/.test(b)), JSON.stringify(unplaced.step.banners))
  } finally {
    cleanup(unplaced.root)
  }
})

test('a halt that is not a red suite prints no failing: row', () => {
  const { root, batch } = verifiableRepo({ tasks: THREE_GROUPS.tasks.filter(t => t.group === 1) })
  try {
    const final = completeBatch(root, batch)
    const closed = runAny(root, ['run', 'close', '--halt', 'stopped on purpose']).step
    assert.doesNotMatch(closed.summary, /failing:/)
    assert.match(closed.summary, /^ {2}person: fix the halt reason above/m)
    assert.equal(final.action, 'verify-final')
  } finally {
    cleanup(root)
  }
})

test('guard: an inter-wave fix attempt carries no model and the published retry effort, resumed or not', () => {
  assert.equal(typeof EFFORT.verifyRetry, 'string')
  assert.ok(EFFORT.verifyRetry.length > 0)
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    const retry = run(root, [...verify.then.argv], { results: RED_UNIT }).step
    assert.equal(retry.action, 'verify')
    assert.equal(retry.fixAttempt, 1)
    const s = verifySpawnOf(retry)
    assert.equal(s.model, null, `${s.label} (fix attempt 1) runs on the session model`)
    assert.equal(s.effort, EFFORT.verifyRetry)

    const second = run(root, [...retry.then.argv], { results: RED_UNIT }).step
    assert.equal(second.fixAttempt, 2)
    const s2 = verifySpawnOf(second)
    assert.equal(s2.model, null, `${s2.label} (fix attempt 2) runs on the session model`)
    assert.equal(s2.effort, EFFORT.verifyRetry)

    // Resumed: a fresh process re-reads the owed attempt from the state, so both
    // fields must come from the step's own counter and not from anything the
    // halted process remembered.
    const manifestPath = join(root, '.claude/ship/run.json')
    writeFileSync(manifestPath, JSON.stringify({ ...manifestOf(root), lastThen: null }, null, 2) + '\n')
    const again = run(root, ['run', 'next']).step
    assert.equal(again.action, 'verify')
    assert.equal(again.fixAttempt, 2)
    const resumed = verifySpawnOf(again)
    assert.equal(resumed.model, null)
    assert.equal(resumed.effort, EFFORT.verifyRetry)
  } finally {
    cleanup(root)
  }
})

// --- a check waits for the implementation a failing-test wave is owed -------

const RED_FIRST_TASKS =
  '# Tasks\n\n' +
  `## 1. ${RED_SECTION_MARKER}\n\n` +
  '- [ ] 1.1 Edit src/mod11.ts\n\n' +
  '## 2. First implementation\n\n' +
  '- [ ] 2.1 Edit src/mod21.ts\n- [ ] 2.2 Edit src/mod22.ts\n\n' +
  '## 3. Second implementation\n\n' +
  '- [ ] 3.1 Edit src/mod31.ts\n- [ ] 3.2 Edit src/mod32.ts\n'

const RED_FIRST_CLASSIFIED = {
  tasks: [
    {
      id: '1.1',
      group: 1,
      description: 'Edit src/mod11.ts',
      tier: 2,
      model: 'sonnet',
      isTestTask: true,
      paths: ['src/mod11.ts']
    },
    ...[2, 3].flatMap(g =>
      [1, 2].map(n => ({
        id: `${g}.${n}`,
        group: g,
        description: `Edit src/mod${g}${n}.ts`,
        tier: 2,
        model: 'sonnet',
        isTestTask: false,
        paths: [`src/mod${g}${n}.ts`]
      }))
    )
  ]
}

test('a waiting wave advances to the next batch, with the owed-implementation reason recorded', () => {
  const { root, change } = repo('red-first', { tasks: RED_FIRST_TASKS })
  try {
    file(root, '.claude/testing/profile.json', {
      version: 1,
      unit: { command: 'node --test', cwd: '.', single_file: 'node --test <path>' }
    })
    const started = run(root, ['run', 'start', '--change', change, '--mode', 'waves']).step
    file(root, '.claude/ship/classified.json', RED_FIRST_CLASSIFIED)
    const wave1 = run(root, [...started.then.argv]).step
    assert.equal(wave1.action, 'run-batch')
    assert.equal(wave1.wave, 1, 'the failing tests run first')

    // Bounded pin rule: waves "Inter-wave verification is capped and skippable",
    // scenario "Failing-test wave skips its own check": the proof step comes
    // first, and its continuation advances to wave 2.
    const proof = completeBatch(root, wave1)
    assert.equal(proof.action, 'red-proof', 'no verify step after the failing-test wave: its proof comes first')
    const wave2 = run(root, [...proof.then.argv]).step
    assert.equal(wave2.action, 'run-batch', 'no verify step after the failing-test wave')
    assert.equal(wave2.wave, 2)

    // Wave 3 is still owed, so a suite red because it is unbuilt is not checked.
    const wave3 = completeBatch(root, wave2)
    assert.equal(wave3.action, 'run-batch', 'the check waits: the next step is the owed wave, not a verify')
    assert.equal(wave3.wave, 3)

    const owed = wavesModule.SKIP_VERIFY_RED_OWED
    assert.equal(typeof owed, 'string', 'SKIP_VERIFY_RED_OWED must be exported')
    assert.ok(owed.length > 0)
    const state = JSON.parse(readFileSync(join(root, '.claude/ship/state.json'), 'utf8'))
    assert.deepEqual(
      state.skippedVerifications.map(s => [s.wave, s.reason]),
      [[1, SKIP_VERIFY_RED], [2, owed]]
    )
    assert.equal(state.verificationsUsed || 0, 0, 'neither skip spent a checkpoint')
    assert.deepEqual(state.unresolved, [])

    // Wave 3 is the last wave, so the gate is the final verification.
    const gate = completeBatch(root, wave3)
    assert.equal(gate.action, 'verify-final')
  } finally {
    cleanup(root)
  }
})

test('the review spawns, the skeptic spawns and both remediation spawns carry their published routing', () => {
  const { root, change } = repo()
  try {
    // The reviewers read the `review-dimension` row at the strict depth, the
    // skeptics the `review-skeptic` row, both through the routing module; the
    // remediation spawns keep the published skeptic effort. A null is a field
    // the drivers omit, and is asserted as a null, not as a missing key.
    const reviewers = resolveRouting('review-dimension', process.env, { depth: 'strict' })
    const skeptics = resolveRouting('review-skeptic', process.env)

    const review = toTail(root, change, ['--strict'])
    assert.equal(review.action, 'review')
    assert.ok(review.spawns.length > 0)
    for (const sp of review.spawns) {
      assert.equal(sp.kind, 'review', sp.label)
      assert.equal(sp.model, reviewers.model, `${sp.label} model`)
      assert.equal(sp.effort, reviewers.effort, `${sp.label} effort`)
    }

    writeFanout(root, { blockers: 1 })
    const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    assert.equal(found.action, 'skeptics')
    assert.ok(found.spawns.length > 0)
    for (const sp of found.spawns) {
      assert.equal(sp.kind, 'skeptic', sp.label)
      assert.equal(sp.model, skeptics.model, `${sp.label} model`)
      assert.equal(sp.effort, skeptics.effort, `${sp.label} effort`)
      assert.equal(sp.effort, EFFORT.skeptic, `${sp.label}: the review-skeptic row holds the published skeptic effort`)
    }

    const round1 = run(root, [...found.then.argv], { results: found.spawns.map(() => ({ ok: true })) }).step
    assert.equal(round1.action, 'remediate')
    assert.equal(round1.spawns[0].kind, 'remediate')
    assert.equal(round1.spawns[0].effort, EFFORT.skeptic, 'the fixing-round remediation spawn')

    writeReview(root, {})
    const verdict = run(root, [...round1.then.argv], { results: [{ ok: true }] }).step
    assert.equal(verdict.action, 'verdict')
    assert.equal(verdict.spawns[0].kind, 'remediate')
    assert.equal(verdict.spawns[0].effort, EFFORT.skeptic, 'the verdict-round remediation spawn')
  } finally {
    cleanup(root)
  }
})

test('an effort override in the environment is spoken once on the review step, and the spawns still carry the table\'s values', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change, ['--strict'])
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
    const review = step0(root, batch.then.argv, {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id))),
      env: { CLAUDE_CODE_EFFORT_LEVEL: 'high' }
    })
    assert.equal(review.action, 'review')
    const spoken = (review.banners || []).filter(b => String(b).startsWith('EFFORT ROUTING OVERRIDDEN: CLAUDE_CODE_EFFORT_LEVEL=high'))
    assert.equal(spoken.length, 1, JSON.stringify(review.banners))
    const table = resolveRouting('review-dimension', {}, { depth: 'strict' })
    for (const sp of review.spawns) assert.equal(sp.effort, table.effort, sp.label)
  } finally {
    cleanup(root)
  }
})

test('the planner, handoff and commit spawns inherit the host effort', () => {
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change, '--strict']).step
    assert.equal(started.spawns[0].kind, 'planner')
    assert.equal(started.spawns[0].effort, null, 'the plan-waves planner inherits')

    file(root, '.claude/ship/classified.json', CLASSIFIED)
    const batch = run(root, [...started.then.argv]).step
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
    const review = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    writeFanout(root, { dismissed: 1 })
    const verified = finishReview(root, review).step
    assert.equal(verified.action, 'verify-final')

    const handoff = run(root, [...verified.then.argv]).step
    assert.equal(handoff.action, 'handoff')
    assert.equal(handoff.spawns[0].kind, 'handoff')
    assert.equal(handoff.spawns[0].effort, null, 'the handoff spawn inherits')

    const commit = run(root, [...handoff.then.argv], {
      results: [{ ok: true, manualTestPlan: false, skipReason: 'backend only', scenariosChecked: 0 }]
    }).step
    assert.equal(commit.action, 'commit')
    assert.equal(commit.spawns[0].kind, 'commit')
    assert.equal(commit.spawns[0].effort, null, 'the commit spawn inherits')
  } finally {
    cleanup(root)
  }
})

test('the replan ping inherits the host effort', () => {
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    assert.equal(verify.action, 'verify')
    const statePath = join(root, '.claude/ship/state.json')
    file(root, '.claude/ship/state.json', { ...JSON.parse(readFileSync(statePath, 'utf8')), replanPending: true })
    const offer = run(root, [...verify.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0 }] }]
    }).step
    assert.equal(offer.action, 'replan')
    assert.equal(offer.spawns[0].kind, 'ping')
    assert.equal(offer.spawns[0].effort, null, 'the replan ping inherits')
  } finally {
    cleanup(root)
  }
})

// The two sets the effort-routing spec names. A kind in neither is a spawn that
// would ship at an unstated default, so it fails here naming itself.
const PUBLISHED_EFFORT_KINDS = ['implementer', 'verify', 'review', 'skeptic', 'remediate']
const INHERITING_KINDS = ['ping', 'planner', 'handoff', 'commit']

/** The argument text of every `spawn(` call in `source` — the definition excluded. */
function spawnCallArgs(source) {
  const out = []
  const re = /\bspawn\(/g
  let m
  while ((m = re.exec(source))) {
    if (/function\s+$/.test(source.slice(Math.max(0, m.index - 10), m.index))) continue
    let depth = 0
    let i = m.index + m[0].length - 1
    for (; i < source.length; i++) {
      if (source[i] === '(') depth += 1
      else if (source[i] === ')' && --depth === 0) break
    }
    out.push(source.slice(m.index + m[0].length, i))
  }
  return out
}

test('every spawn kind the run program emits is in the published-effort or the inheriting set', () => {
  const source = readFileSync(join(ROOT, 'lib', 'run.mjs'), 'utf8')
  const calls = spawnCallArgs(source)
  assert.ok(calls.length >= PUBLISHED_EFFORT_KINDS.length + INHERITING_KINDS.length, 'no spawn( calls were found')
  const seen = new Set()
  for (const args of calls) {
    const kind = /\bkind:\s*'([^']+)'/.exec(args)
    assert.ok(kind, `a spawn( call names no literal kind:\n${args.trim().slice(0, 200)}`)
    assert.ok(
      PUBLISHED_EFFORT_KINDS.includes(kind[1]) || INHERITING_KINDS.includes(kind[1]),
      `spawn kind "${kind[1]}" is in neither the published-effort set nor the inheriting set`
    )
    seen.add(kind[1])
  }
  for (const kind of [...PUBLISHED_EFFORT_KINDS, ...INHERITING_KINDS]) {
    assert.ok(seen.has(kind), `no spawn( call emits kind "${kind}" — the set names a spawn that no longer exists`)
  }
})

// --- the effort capability on the manifest and the receipt -------------------

test('a workflow run records the effort its claude help probe found, not an assumed flag', () => {
  const fixture = join(ROOT, 'test', 'fixtures', 'hosts', 'fake-claude.mjs')
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change, '--host', 'workflow'], {
      env: { INTERLOCK_CLAUDE_COMMAND: `node ${fixture}` }
    }).step
    assert.equal(started.action, 'classify')
    assert.equal(manifestOf(root).host.effort, 'flag')
    assert.ok(
      !(started.banners || []).some(b => String(b).startsWith('EFFORT ROUTING UNAVAILABLE')),
      'a CLI whose help lists the flag is not bannered unavailable'
    )
  } finally {
    cleanup(root)
  }
})

test('a workflow run whose claude help has no effort flag records unsupported and says so', () => {
  const fixture = join(ROOT, 'test', 'fixtures', 'hosts', 'fake-claude.mjs')
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change, '--host', 'workflow'], {
      env: { INTERLOCK_CLAUDE_COMMAND: `node ${fixture} --fixture-no-effort-flag` }
    }).step
    assert.equal(manifestOf(root).host.effort, 'unsupported')
    const banner = 'EFFORT ROUTING UNAVAILABLE (workflow): this claude CLI has no --effort flag'
    assert.ok((started.banners || []).includes(banner), JSON.stringify(started.banners))
    const closed = run(root, ['run', 'close', '--halt', 'stopped for the test'], { expectExit: 1 }).step
    assert.match(closed.summary, /EFFORT ROUTING UNAVAILABLE \(workflow\): this claude CLI has no --effort flag/)
  } finally {
    cleanup(root)
  }
})

test('a workflow run that already named its effort capability keeps that declaration', () => {
  // The no-flag fixture would record unsupported if the probe ran. A caller
  // that already declared the capability is the runner, and the probe must not
  // overwrite it.
  const fixture = join(ROOT, 'test', 'fixtures', 'hosts', 'fake-claude.mjs')
  const { root, change } = repo()
  try {
    run(root, [
      'run', 'start', '--change', change, '--host', 'workflow',
      '--host-capabilities', JSON.stringify({ effort: 'flag' })
    ], {
      env: { INTERLOCK_CLAUDE_COMMAND: `node ${fixture} --fixture-no-effort-flag` }
    })
    assert.equal(manifestOf(root).host.effort, 'flag')
  } finally {
    cleanup(root)
  }
})

test('a declared effort capability is recorded on the manifest unchanged', () => {
  const { root, change } = repo()
  try {
    startWithHost(root, change, 'codex', { worktree: 'driver', effort: 'unsupported' })
    assert.equal(manifestOf(root).host.effort, 'unsupported')
  } finally {
    cleanup(root)
  }
})

test('the receipt records the effort capability the host declared', () => {
  for (const [host, effort] of [
    ['qwen', 'unsupported'],
    ['claude', 'flag']
  ]) {
    const { root, change } = repo()
    try {
      startWithHost(root, change, host, { worktree: 'driver', effort })
      const closed = run(root, ['run', 'close', '--halt', 'stopped for the test'], { expectExit: 1 }).step
      assert.equal(closed.action, 'halt')
      assert.equal(receiptOf(root).host.effort, effort, `${host} declared effort: ${effort}`)
    } finally {
      cleanup(root)
    }
  }
})

test('a manifest with no effort capability closes with a null receipt effort, never the assumed flag', () => {
  const { root, change } = repo()
  try {
    startWithHost(root, change, 'claude', { worktree: 'driver' })
    // A manifest written before the key existed.
    const manifest = manifestOf(root)
    delete manifest.host.effort
    file(root, '.claude/ship/run.json', manifest)
    run(root, ['run', 'close', '--halt', 'stopped for the test'], { expectExit: 1 })
    const receipt = receiptOf(root)
    assert.ok(receipt.host && 'effort' in receipt.host, 'the receipt host block carries an effort key')
    assert.equal(receipt.host.effort, null, 'not recorded, never the assumed flag')
  } finally {
    cleanup(root)
  }
})

// --- the Workflow host's environment, read by the CLI (spec: ship/run-program) ---
//
// The model-override policy used to live in `workflows/ship.js`: its validate
// ping ran `printenv CLAUDE_CODE_SUBAGENT_MODEL` and the driver decided the
// banner and the ping model. Since Claude Code 2.1.251 the plain variable sets
// only the DEFAULT subagent model, so on a current host that banner was false.
// `run start --host workflow` now reads the variables from its own environment
// and the host version from `claude --version`, and decides once.

const FAKE_CLAUDE = join(ROOT, 'test', 'fixtures', 'hosts', 'fake-claude.mjs')

/** Every routing variable, unset, so a developer's own export cannot change a result. */
const ROUTING_UNSET = Object.freeze({
  CLAUDE_CODE_SUBAGENT_MODEL: undefined,
  CLAUDE_CODE_SUBAGENT_MODEL_FORCE: undefined,
  CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS: undefined,
  CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: undefined,
  CLAUDE_CODE_USE_BEDROCK: undefined,
  AWS_BEDROCK: undefined
})

/** The child env for a workflow run against the fixture CLI at one version. */
function workflowEnv({ version = '2.1.288', fails = false, env = {} } = {}) {
  const mode = fails ? '--fixture-version-fails' : `--fixture-version=${version}`
  return { ...ROUTING_UNSET, INTERLOCK_CLAUDE_COMMAND: `node ${FAKE_CLAUDE} ${mode}`, ...env }
}

/** `run start --host workflow`, the way the Workflow driver calls it, and its relayed step. */
function startWorkflow(root, change, opts = {}) {
  return run(root, ['run', 'start', '--change', change, '--host', 'workflow'], { env: workflowEnv(opts) }).step
}

const overridden = banners => (banners || []).filter(b => String(b).startsWith('MODEL ROUTING OVERRIDDEN'))

test('a current host keeps haiku pings and raises no override banner for the plain subagent variable', () => {
  const { root, change } = repo()
  try {
    const step = startWorkflow(root, change, { env: { CLAUDE_CODE_SUBAGENT_MODEL: 'opus' } })
    assert.equal(step.action, 'classify')
    const manifest = manifestOf(root)
    assert.deepEqual(overridden(step.banners), [], 'the variable sets only the default on this host')
    assert.deepEqual(overridden(manifest.banners), [])
    assert.equal(step.pingModel, 'haiku')
    assert.equal(manifest.pingModel, 'haiku')
    assert.ok(
      manifest.notes.some(n =>
        /CLAUDE_CODE_SUBAGENT_MODEL=opus sets only the default subagent model on Claude Code 2\.1\.288/.test(n)
      ),
      `no default-only note: ${JSON.stringify(manifest.notes)}`
    )
  } finally {
    cleanup(root)
  }
})

test('an older host is bannered for the plain subagent variable and its pings carry no model', () => {
  const { root, change } = repo()
  try {
    const step = startWorkflow(root, change, { version: '2.1.250', env: { CLAUDE_CODE_SUBAGENT_MODEL: 'opus' } })
    const banner =
      'MODEL ROUTING OVERRIDDEN: CLAUDE_CODE_SUBAGENT_MODEL=opus — every agent runs on that model, ' +
      'so the per-tier assignment in the plan is not in effect'
    assert.ok((step.banners || []).includes(banner), JSON.stringify(step.banners))
    assert.ok(manifestOf(root).banners.includes(banner), JSON.stringify(manifestOf(root).banners))
    assert.equal(step.pingModel ?? null, null, 'no ping model on an overridden host')
  } finally {
    cleanup(root)
  }
})

test('FORCE is bannered by name and refines the observed model selection to forced', () => {
  const { root, change } = repo()
  try {
    const step = startWorkflow(root, change, { env: { CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' } })
    assert.ok(
      (step.banners || []).some(b =>
        b.startsWith('MODEL ROUTING OVERRIDDEN: CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1 — every agent runs on one model')
      ),
      JSON.stringify(step.banners)
    )
    assert.equal(manifestOf(root).host.modelSelect, 'forced')
    assert.equal(step.pingModel ?? null, null)
  } finally {
    cleanup(root)
  }
})

test('an unreadable host version falls back to the override banner, says so, and does not halt', () => {
  const { root, change } = repo()
  try {
    const step = startWorkflow(root, change, { fails: true, env: { CLAUDE_CODE_SUBAGENT_MODEL: 'opus' } })
    assert.equal(step.action, 'classify', 'an ordinary first step, not a halt')
    const banner = overridden(step.banners)
    assert.equal(banner.length, 1, JSON.stringify(step.banners))
    assert.match(banner[0], /^MODEL ROUTING OVERRIDDEN: CLAUDE_CODE_SUBAGENT_MODEL=opus/)
    assert.match(banner[0], /\(host version unknown\)/)
    assert.equal(manifestOf(root).hostEnv.version, null)
  } finally {
    cleanup(root)
  }
})

test('a Bedrock variable withholds the ping model, says so, and raises no override banner', () => {
  const { root, change } = repo()
  try {
    const step = startWorkflow(root, change, { env: { CLAUDE_CODE_USE_BEDROCK: '1' } })
    assert.equal(step.pingModel ?? null, null)
    assert.deepEqual(overridden(step.banners), [])
    assert.ok(
      manifestOf(root).notes.some(n => n.startsWith('PING MODEL INHERITED')),
      JSON.stringify(manifestOf(root).notes)
    )
  } finally {
    cleanup(root)
  }
})

test('the ping model rides the relay to the Workflow driver, and nowhere else is it decided', () => {
  assert.ok(RELAY_STEP_FIELDS.includes('pingModel'), 'the relay would drop the decided ping model')
  const { root, change } = repo()
  try {
    // `run` prints the relayed shape on the Workflow host; last-step.json holds the same bytes.
    const step = startWorkflow(root, change)
    assert.equal(step.pingModel, 'haiku')
    const onDisk = JSON.parse(readFileSync(join(root, LAST_STEP_PATH), 'utf8'))
    assert.equal(onDisk.pingModel, 'haiku')
    // A runner host gets the whole step and has no ping to set a model on.
    const runner = repo()
    try {
      const started = run(runner.root, [
        'run', 'start', '--change', runner.change, '--host', 'claude',
        '--host-capabilities', JSON.stringify({ worktree: 'driver' })
      ], { env: workflowEnv() }).step
      assert.equal(started.pingModel, undefined, 'the observation is the Workflow host\'s alone')
      assert.equal(manifestOf(runner.root).hostEnv, undefined)
    } finally {
      cleanup(runner.root)
    }
  } finally {
    cleanup(root)
  }
})

test('the runtime slot count is observed: the env override, the vendor default with CPUs, or invalid', () => {
  const cases = [
    [{ CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS: '4' }, { observed: 4, source: 'env' }],
    [{}, { observed: null, source: 'vendor-default', cpuCount: cpus().length }],
    [{ CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS: 'lots' }, { observed: null, source: 'vendor-default', invalid: 'lots' }]
  ]
  for (const [env, expected] of cases) {
    const { root, change } = repo()
    try {
      const step = startWorkflow(root, change, { env })
      assert.equal(step.action, 'classify', 'an invalid override is ignored, never a halt')
      const slots = manifestOf(root).runtimeSlots
      for (const [key, value] of Object.entries(expected)) {
        assert.deepEqual(slots[key], value, `${JSON.stringify(env)}: runtimeSlots.${key} in ${JSON.stringify(slots)}`)
      }
      assert.equal(slots.vendorDefault, 16)
      if (expected.invalid) {
        assert.ok(
          manifestOf(root).notes.some(n => n.includes('CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS=lots')),
          'an ignored value is said out loud'
        )
      }
    } finally {
      cleanup(root)
    }
  }
})

test('a batch wider than an observed slot override is bannered and never resized', () => {
  const THREE_LANES = {
    tasks: [isolatedTask('1.1', 1, 'lib/a.mjs'), isolatedTask('1.2', 1, 'lib/b.mjs'), isolatedTask('1.3', 1, 'lib/c.mjs')]
  }
  const banner =
    'WAVE WIDER THAN RUNTIME SLOTS: the widest batch has 3 lanes and ' +
    'CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS=2 — 1 lane queues for a slot; the plan is not resized'
  const narrow = isolatedRepo(THREE_LANES)
  try {
    const batch = startWithHost(narrow.root, narrow.change, 'workflow', { worktree: 'runtime' }, [], THREE_LANES, {
      env: workflowEnv({ env: { CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS: '2' } })
    })
    assert.ok((batch.banners || []).includes(banner), JSON.stringify(batch.banners))
    assert.ok(manifestOf(narrow.root).banners.includes(banner))
    assert.equal(batch.spawns.length, 3, 'every lane is still dispatched')
    const state = JSON.parse(readFileSync(join(narrow.root, '.claude/ship/state.json'), 'utf8'))
    const widest = Math.max(...state.waves.flatMap(w => w.batches.map(b => b.length)))
    assert.equal(widest, 3, 'the plan is not resized to the observed slots')
  } finally {
    cleanup(narrow.root)
  }
  const wide = isolatedRepo(THREE_LANES)
  try {
    const batch = startWithHost(wide.root, wide.change, 'workflow', { worktree: 'runtime' }, [], THREE_LANES, {
      env: workflowEnv({ env: { CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS: '4' } })
    })
    assert.ok(!(batch.banners || []).some(b => b.startsWith('WAVE WIDER THAN RUNTIME SLOTS')))
    assert.ok(!manifestOf(wide.root).banners.some(b => b.startsWith('WAVE WIDER THAN RUNTIME SLOTS')))
  } finally {
    cleanup(wide.root)
  }
})

test('the manifest records the session the run started under, on the Workflow host only', () => {
  const workflow = repo()
  try {
    startWithHost(workflow.root, workflow.change, 'workflow', { worktree: 'runtime' }, [], CLASSIFIED, {
      env: workflowEnv({ env: { CLAUDE_CODE_SESSION_ID: 'sess-abc-123' } })
    })
    assert.equal(manifestOf(workflow.root).sessionId, 'sess-abc-123')
    assert.equal(runStartEvent(workflow.root).sessionId, 'sess-abc-123', 'the same value the trajectory holds')
  } finally {
    cleanup(workflow.root)
  }
  const runner = repo()
  try {
    startWithHost(runner.root, runner.change, 'claude', { worktree: 'driver' }, [], CLASSIFIED, {
      env: { CLAUDE_CODE_SESSION_ID: 'the-shell-that-launched-the-runner' }
    })
    assert.equal(manifestOf(runner.root).sessionId, undefined)
  } finally {
    cleanup(runner.root)
  }
})

// --- interrupted-run notes (spec: ship/run-program — run start speaks them) ---

function plantNote(root, name, fields) {
  return file(root, `.claude/ship/interrupted/${name}`, {
    schema: 'interlock.interrupted/1',
    sessionId: 'sess-9',
    reason: 'other',
    at: '2026-10-05T00:00:00.000Z',
    spokenAt: null,
    ...fields
  })
}

const noteBanner = (change, runId, stage) =>
  `PREVIOUS RUN INTERRUPTED: ${change} run ${runId} ended at stage ${stage} — ` +
  `no resume card was written; interlock run-log show ${runId}`

test('run start speaks an unspoken interrupted-run note once and marks it spoken', () => {
  const { root, change } = repo()
  try {
    const path = plantNote(root, 'r-1.json', { runId: 'r-1', change: 'add-foo', stage: 'remediation' })
    const step = run(root, ['run', 'start', '--change', change]).step
    const banner = noteBanner('add-foo', 'r-1', 'remediation')
    assert.ok((step.banners || []).includes(banner), JSON.stringify(step.banners))
    assert.ok(manifestOf(root).banners.includes(banner))
    assert.equal(typeof JSON.parse(readFileSync(path, 'utf8')).spokenAt, 'string', 'the note is marked spoken')

    // Spoken once: the next start is silent about it.
    const again = run(root, ['run', 'start', '--change', change]).step
    assert.ok(!(again.banners || []).some(b => b.startsWith('PREVIOUS RUN INTERRUPTED')))
  } finally {
    cleanup(root)
  }
})

test('a spoken note is silent and two unspoken notes are two banners', () => {
  const { root, change } = repo()
  try {
    plantNote(root, 'r-0.json', { runId: 'r-0', change: 'add-foo', stage: 'verify', spokenAt: '2026-10-04T00:00:00.000Z' })
    plantNote(root, 'r-1.json', { runId: 'r-1', change: 'add-foo', stage: 'implement' })
    plantNote(root, 'r-2.json', { runId: 'r-2', change: 'add-bar', stage: 'review' })
    const step = run(root, ['run', 'start', '--change', change]).step
    const spoken = (step.banners || []).filter(b => b.startsWith('PREVIOUS RUN INTERRUPTED'))
    assert.deepEqual(spoken.sort(), [noteBanner('add-bar', 'r-2', 'review'), noteBanner('add-foo', 'r-1', 'implement')].sort())
  } finally {
    cleanup(root)
  }
})

test('an unreadable note becomes a manifest note and the run proceeds', () => {
  const { root, change } = repo()
  try {
    file(root, '.claude/ship/interrupted/bad.json', '{ not json')
    const step = run(root, ['run', 'start', '--change', change]).step
    assert.equal(step.action, 'classify', 'an ordinary first step, not a halt')
    assert.ok(
      manifestOf(root).notes.some(n => /^INTERRUPTED NOTE UNREADABLE: .*bad\.json: /.test(n)),
      JSON.stringify(manifestOf(root).notes)
    )
  } finally {
    cleanup(root)
  }
})

// --- D1's table, asserted on the pure decision ---------------------------------

test('decideHostEnvironment reads every row of the version-aware table', () => {
  const decide = (env, version) => decideHostEnvironment(observeClaudeEnv(env, { version, cpuCount: 8 }))
  const forceBanner = d => d.banners.find(b => b.startsWith('MODEL ROUTING OVERRIDDEN: CLAUDE_CODE_SUBAGENT_MODEL_FORCE='))
  const plainBanner = d => d.banners.find(b => b.startsWith('MODEL ROUTING OVERRIDDEN: CLAUDE_CODE_SUBAGENT_MODEL='))

  // The floors are named constants, and the table turns on them.
  assert.equal(SUBAGENT_MODEL_DEFAULT_ONLY_MIN_VERSION, '2.1.251')
  assert.equal(SUBAGENT_MODEL_FORCE_MIN_VERSION, '2.1.257')

  // Row 1: plain set, at or above the default-only floor — no banner, haiku, a note.
  for (const version of ['2.1.251', '2.1.288']) {
    const d = decide({ CLAUDE_CODE_SUBAGENT_MODEL: 'opus' }, version)
    assert.deepEqual(d.banners, [], version)
    assert.equal(d.pingModel, 'haiku')
    assert.ok(d.notes.some(n => n.startsWith('MODEL ROUTING NOTE: CLAUDE_CODE_SUBAGENT_MODEL=opus sets only the default')))
    assert.notEqual(d.modelSelect, 'forced')
  }

  // Row 2: plain set, below the floor or unreadable — today's banner, no ping model.
  const older = decide({ CLAUDE_CODE_SUBAGENT_MODEL: 'opus' }, '2.1.250')
  assert.ok(plainBanner(older))
  assert.doesNotMatch(plainBanner(older), /host version unknown/)
  assert.equal(older.pingModel, null)
  const unknown = decide({ CLAUDE_CODE_SUBAGENT_MODEL: 'opus' }, null)
  assert.match(plainBanner(unknown), /\(host version unknown\)/)
  assert.equal(unknown.pingModel, null)

  // Row 3: FORCE set, at or above its floor or unreadable — the FORCE banner, forced.
  for (const version of ['2.1.257', '2.1.288', null]) {
    const d = decide({ CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' }, version)
    assert.match(forceBanner(d), /every agent runs on one model \(the host's default\)/)
    assert.equal(d.modelSelect, 'forced', String(version))
    assert.equal(d.pingModel, null)
    assert.equal(plainBanner(d), undefined)
  }
  assert.match(forceBanner(decide({ CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' }, null)), /host version unknown/)
  const forcedOpus = decide({ CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1', CLAUDE_CODE_SUBAGENT_MODEL: 'opus' }, '2.1.288')
  assert.match(forceBanner(forcedOpus), /every agent runs on one model \(opus\)/)
  assert.equal(forcedOpus.banners.length, 1, 'one banner for one override')

  // Row 4: FORCE below its floor is inert, and the plain-variable row applies.
  const inertNew = decide({ CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1', CLAUDE_CODE_SUBAGENT_MODEL: 'opus' }, '2.1.255')
  assert.equal(forceBanner(inertNew), undefined)
  assert.notEqual(inertNew.modelSelect, 'forced')
  assert.equal(inertNew.pingModel, 'haiku', '2.1.255 is above the default-only floor')
  assert.ok(inertNew.notes.some(n => /CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1 has no effect on Claude Code 2\.1\.255/.test(n)))
  const inertOld = decide({ CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1', CLAUDE_CODE_SUBAGENT_MODEL: 'opus' }, '2.1.250')
  assert.ok(plainBanner(inertOld))
  assert.equal(inertOld.pingModel, null)

  // Row 5: nothing set — nothing said, haiku.
  const clean = decide({}, '2.1.288')
  assert.deepEqual(clean.banners, [])
  assert.deepEqual(clean.notes, [])
  assert.equal(clean.pingModel, 'haiku')

  // Bedrock: the ping inherits, said as a note; the teams variable raises nothing.
  for (const value of ['1', 'true']) {
    const bedrock = decide({ CLAUDE_CODE_USE_BEDROCK: value }, '2.1.288')
    assert.equal(bedrock.pingModel, null)
    assert.ok(bedrock.notes.some(n => n.startsWith('PING MODEL INHERITED')))
  }
  for (const value of ['0', 'false', '']) {
    assert.equal(decide({ AWS_BEDROCK: value }, '2.1.288').pingModel, 'haiku', `AWS_BEDROCK=${value}`)
  }
  const teams = decide({ CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1' }, '2.1.288')
  assert.deepEqual(teams.banners, [])
  assert.equal(teams.pingModel, 'haiku')
})

// ============================================================================
// What the host observed about each agent, and where a run's records go
// (observe-agents-and-resolve-state-home, task 1.8).
//
// Every case below drives the REAL binary in a temporary root, because the two
// things under test — the close's join of the recorder's sidecar to the spawns
// this program dispatched, and the state home `run start` records once and every
// later subcommand reads back — both live in the hand-off between separate
// `interlock run` processes. An in-process call would hold the manifest in
// memory across steps and prove nothing about what the next process reads.
// ============================================================================

/** Any `interlock` command; the exit code is returned rather than asserted. */
function cli(cwd, argv, { results, hostRecords, env = {}, json = true } = {}) {
  const full = [...argv]
  if (results !== undefined) {
    file(cwd, '.claude/ship/results.json', results)
    full.push('--results', '.claude/ship/results.json')
  }
  if (hostRecords !== undefined) {
    file(cwd, '.claude/ship/host-records.json', hostRecords)
    full.push('--host-records', '.claude/ship/host-records.json')
  }
  if (json) full.push('--json')
  const r = spawnSync(process.execPath, [BIN, ...full], {
    cwd,
    encoding: 'utf8',
    // A developer's own export must not move a test's corpora somewhere else.
    env: { ...process.env, INTERLOCK_STATE_HOME: undefined, ...env }
  })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  const stdout = r.stdout || ''
  return { step: json && stdout.trim() ? JSON.parse(stdout) : null, code: r.status, stdout, stderr: r.stderr || '' }
}

/** `cli`, asserting a zero exit — every `run` step but a halted close exits 0. */
function step0(cwd, argv, opts) {
  const r = cli(cwd, argv, opts)
  assert.equal(r.code, 0, `interlock ${argv.join(' ')} exited ${r.code}\nstdout: ${r.stdout}\nstderr: ${r.stderr}`)
  return r.step
}

/** One trajectory's events, read under the home it was written to. */
function eventsAt(home, runId) {
  return readFileSync(join(home, '.claude', 'ship', 'runs', `${runId}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
}

const receiptAt = (home, runId) => eventsAt(home, runId).find(e => e.type === 'run-receipt')
const anyStartsWith = (list, prefix) => (list || []).some(b => String(b).startsWith(prefix))
const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0
const OBSERVATION_COUNTS = [
  'lanesStoppedByHost',
  'schemaResultsMissing',
  'toolsDeniedInLanes',
  'modelSubstitutions',
  'permissionPrompts',
  'autoModeDenials'
]

/** The lanes of the batch the run state says is pending — what the CLI aligns `results[i]` with. */
function pendingLanes(root) {
  const pending = nextStep(JSON.parse(readFileSync(join(root, '.claude/ship/state.json'), 'utf8')))
  const batches =
    Array.isArray(pending.remainingBatches) && pending.remainingBatches.length
      ? pending.remainingBatches
      : [Array.isArray(pending.tasks) ? pending.tasks : []]
  return batches[0] || []
}

/** A lane's result: the single-task shape, or per-task outcomes for a fused lane. */
function laneResult(lane, usage) {
  const ids = lane.map(t => t.id)
  const extra = usage ? { usage } : {}
  if (ids.length === 1) {
    const [task] = laneOk(ids).tasks
    return { ok: true, id: task.id, filesChanged: task.filesChanged, handoff: task.handoff, ...extra }
  }
  return { ...laneOk(ids), ...extra }
}

// --- the Workflow host's join (ship/agent-results) ---------------------------

const JOIN_TASKS =
  '# Tasks\n\n- [ ] 1.1 Edit src/a.ts\n- [ ] 1.2 Edit src/b.ts\n\n- [ ] 2.1 Edit src/c.ts\n- [ ] 2.2 Edit src/d.ts\n'

// Two tier-4 lanes in wave 1 and one chain-fused lane in wave 2: three briefed
// spawns, the shape the agent-results scenarios name. Wave 2 carries two tasks
// because a one-task wave is folded into the wave before it.
const JOIN_CLASSIFIED = {
  tasks: [
    { id: '1.1', group: 1, description: 'a', tier: 4, model: 'sonnet', isTestTask: false, paths: ['src/a.ts'] },
    { id: '1.2', group: 1, description: 'b', tier: 4, model: 'sonnet', isTestTask: false, paths: ['src/b.ts'] },
    { id: '2.1', group: 2, description: 'c', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/c.ts'] },
    { id: '2.2', group: 2, description: 'd', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/d.ts'] }
  ]
}

/** What each briefed spawn's transcript summed to, by dispatch order. */
const USAGE_BY_SPAWN = [
  { inputTokens: 11, outputTokens: 101, cacheReadInputTokens: 1000, cacheCreationInputTokens: { ephemeral_5m: 400, ephemeral_1h: 2 } },
  { inputTokens: 12, outputTokens: 102, cacheReadInputTokens: 500, cacheCreationInputTokens: { ephemeral_5m: 100, ephemeral_1h: 3 } },
  { inputTokens: 13, outputTokens: 103, cacheReadInputTokens: 250, cacheCreationInputTokens: { ephemeral_5m: 50, ephemeral_1h: 1 } }
]

/**
 * A Workflow-host run walked through both waves to the final verification, with
 * the dispatched spawns it recorded. Each lane result carries seven output
 * tokens, so the output figures the join must leave alone are known.
 */
function workflowThroughWaves({ setup, env: extraEnv } = {}) {
  const { root, change } = repo('add-thing', { tasks: JOIN_TASKS })
  if (setup) setup(root)
  const env = workflowEnv({ env: extraEnv })
  let step = startWithHost(root, change, 'workflow', { worktree: 'runtime' }, [], JOIN_CLASSIFIED, { env })
  for (let guard = 0; step.action !== 'verify-final'; guard++) {
    assert.ok(guard < 12, 'the walk did not reach the final verification')
    assert.notEqual(step.action, 'halt', `the walk halted: ${step.reason}`)
    step =
      step.action === 'run-batch'
        ? step0(root, step.then.argv, {
            results: pendingLanes(root).map(lane => laneResult(lane, { outputTokens: 7 })),
            env
          })
        : step0(root, step.then.argv, { env })
  }
  const manifest = manifestOf(root)
  const briefed = manifest.dispatched.filter(d => typeof d.sha === 'string' && d.sha)
  assert.deepEqual(
    briefed.map(d => [d.wave, d.kind]),
    [[1, 'implementer'], [1, 'implementer'], [2, 'implementer']],
    'the fixture is two briefed lanes in wave 1 and one in wave 2'
  )
  return { root, change, env, runId: manifest.runId, briefed }
}

/** One agent file, in the shape the SubagentStop recorder writes (lib/agent-usage.mjs). */
function plantAgent(
  root,
  runId,
  agentId,
  { sha = null, models = ['claude-sonnet-5-5'], usage = null, turns = 3, advisorConsults } = {}
) {
  return file(root, `.claude/ship/agent-usage/${runId}/${agentId}.json`, {
    schema: 'interlock.agent-usage/1',
    agentId,
    agentType: 'workflow-subagent',
    startedAt: '2026-10-05T09:00:00.000Z',
    stoppedAt: '2026-10-05T09:05:00.000Z',
    briefingSha: sha,
    models,
    turns,
    usage,
    // Absent unless given: a record written before the field existed carries none.
    ...(advisorConsults !== undefined ? { advisorConsults } : {}),
    transcript: { path: `/home/user/.claude/projects/-home-user-repo/agent-${agentId}.jsonl`, parsed: true, reason: null }
  })
}

/** One agent file per briefed spawn, keyed by its sha, except the dispatch indices in `skip`. */
function plantJoined(
  run,
  { skip = [], models = () => ['claude-sonnet-5-5'], usage = i => USAGE_BY_SPAWN[i], advisor = () => undefined } = {}
) {
  run.briefed.forEach((spawned, i) => {
    if (skip.includes(i)) return
    plantAgent(run.root, run.runId, `agent-${i}`, {
      sha: spawned.sha,
      models: models(spawned, i),
      usage: usage(i),
      advisorConsults: advisor(i)
    })
  })
}

/** One permission file, in the shape the permission recorder writes. */
function plantPermission(root, runId, kind, seq, { tool = 'Bash', reason = null } = {}) {
  const at = '2026-10-05T09:01:00.000Z'
  return file(root, `.claude/ship/agent-usage/${runId}/permission-${kind}-${Date.parse(at)}-4242-${seq}.json`, {
    schema: 'interlock.agent-usage/1',
    kind,
    at,
    agentId: 'agent-0',
    tool,
    reason
  })
}

const closeWorkflow = (run, extra = []) => cli(run.root, ['run', 'close', ...extra], { env: run.env })

test('a complete join records per-wave cache figures, observes cache accounting as hook, and one agent-result per agent', () => {
  const r = workflowThroughWaves()
  try {
    plantJoined(r)
    const closed = closeWorkflow(r)
    assert.equal(closed.code, 0, closed.stderr)
    assert.doesNotMatch(closed.step.summary, /CACHE ACCOUNTING NOT REPORTED/)
    assert.doesNotMatch(closed.step.summary, /CACHE ACCOUNTING PARTIAL/)

    // Observed only, never declared: the manifest and the receipt both say hook.
    assert.equal(manifestOf(r.root).host.cacheAccounting, 'hook')
    const receipt = receiptOf(r.root)
    assert.equal(receipt.host.cacheAccounting, 'hook')

    // Per wave and for the run, tiers kept apart. Output tokens are the results'
    // own figures (7 per lane) — the agents' 101/102/103 never replace them.
    assert.deepEqual(receipt.spend, [
      { wave: '1', outputTokens: 14, cacheReadInputTokens: 1500, cacheCreationInputTokens: { ephemeral_5m: 500, ephemeral_1h: 5 } },
      { wave: '2', outputTokens: 7, cacheReadInputTokens: 250, cacheCreationInputTokens: { ephemeral_5m: 50, ephemeral_1h: 1 } }
    ])
    assert.equal(receipt.outputTokens, 21, 'the join leaves output tokens as the results reported them')
    assert.equal(receipt.cacheReadInputTokens, 1750)
    assert.deepEqual(receipt.cacheCreationInputTokens, { ephemeral_5m: 550, ephemeral_1h: 6 })

    // One agent-result per joined agent, from the transcript, before the receipt.
    const events = eventsAt(r.root, r.runId)
    const results = events.filter(e => e.type === 'agent-result')
    assert.equal(results.length, 3)
    r.briefed.forEach((spawned, i) => {
      const event = results.find(e => e.agentId === `agent-${i}`)
      assert.ok(event, `no agent-result for agent-${i}`)
      assert.equal(event.source, 'transcript')
      assert.equal(event.label, spawned.label)
      assert.equal(event.kind, 'implementer')
      assert.equal(event.modelRouted, spawned.model)
      assert.deepEqual(event.servedModels, ['claude-sonnet-5-5'])
      assert.equal(event.modelScope, 'turns')
      assert.equal(event.substituted, false)
      assert.equal(event.numTurns, 3)
      assert.deepEqual(event.usage, USAGE_BY_SPAWN[i])
    })
    const lastResult = events.map(e => e.type).lastIndexOf('agent-result')
    assert.ok(lastResult < events.findIndex(e => e.type === 'run-receipt'), 'agent-results precede the receipt')

    // A sidecar with agent files and no permission file: no permission banner,
    // and the counts are measured zeros, not absent.
    assert.ok(!anyStartsWith(closed.step.banners, 'PERMISSION PROMPTS DURING RUN'))
    assert.ok(!anyStartsWith(closed.step.banners, 'AUTO MODE DENIED'))
    for (const key of OBSERVATION_COUNTS) assert.equal(receipt[key], 0, `${key} is a measured zero`)
  } finally {
    cleanup(r.root)
  }
})

test('one unjoined lane leaves its wave absent, names the count, and keeps the declared false', () => {
  const r = workflowThroughWaves()
  try {
    plantJoined(r, { skip: [1] })
    const closed = closeWorkflow(r)
    assert.equal(closed.code, 0, 'a partial recording never moves the exit code')
    assert.ok(
      closed.step.banners.includes('CACHE ACCOUNTING PARTIAL: 1 of 3 agents unrecorded'),
      JSON.stringify(closed.step.banners)
    )
    assert.match(closed.step.summary, /CACHE ACCOUNTING PARTIAL: 1 of 3 agents unrecorded/)

    const receipt = receiptOf(r.root)
    assert.deepEqual(receipt.spend[0], { wave: '1', outputTokens: 14, cacheReadInputTokens: null, cacheCreationInputTokens: null })
    assert.deepEqual(receipt.spend[1], {
      wave: '2',
      outputTokens: 7,
      cacheReadInputTokens: 250,
      cacheCreationInputTokens: { ephemeral_5m: 50, ephemeral_1h: 1 }
    })
    assert.equal(receipt.cacheReadInputTokens, null, 'one unrecorded agent makes the run total unknown')
    assert.equal(receipt.cacheCreationInputTokens, null)

    assert.equal(manifestOf(r.root).host.cacheAccounting, false, 'a partial join keeps the declared value')
    assert.equal(receipt.host.cacheAccounting, false)
    assert.equal(eventsAt(r.root, r.runId).filter(e => e.type === 'agent-result').length, 2)
  } finally {
    cleanup(r.root)
  }
})

test('a recorded agent no spawn dispatched is counted apart, split by why, and joins no wave', () => {
  const r = workflowThroughWaves()
  try {
    plantJoined(r)
    // A relay ping carries no bootstrap and so no key; a stray carries a key
    // nothing here dispatched. Both carry figures that would show in any sum.
    const huge = { inputTokens: 9, outputTokens: 9, cacheReadInputTokens: 900000, cacheCreationInputTokens: { ephemeral_5m: 90000, ephemeral_1h: 9000 } }
    plantAgent(r.root, r.runId, 'ping-agent', { sha: null, usage: huge, models: ['claude-haiku-4-5'] })
    plantAgent(r.root, r.runId, 'stray-agent', { sha: 'f'.repeat(64), usage: huge, models: ['claude-haiku-4-5'] })

    const closed = closeWorkflow(r)
    assert.equal(closed.code, 0)
    const note =
      'AGENT USAGE UNJOINED: 2 recorded agents matched no dispatched spawn ' +
      '(1 without a briefing key, 1 with a key no spawn dispatched)'
    assert.ok(manifestOf(r.root).notes.includes(note), JSON.stringify(manifestOf(r.root).notes))
    assert.ok(closed.step.summary.includes(note))

    const receipt = receiptOf(r.root)
    assert.deepEqual(
      receipt.spend.map(s => [s.wave, s.cacheReadInputTokens]),
      [['1', 1500], ['2', 250]],
      'the unjoined agents contribute to no wave'
    )
    assert.equal(receipt.cacheReadInputTokens, 1750, 'nor to the run')
    assert.equal(manifestOf(r.root).host.cacheAccounting, 'hook', 'the briefed spawns all joined')
    const results = eventsAt(r.root, r.runId).filter(e => e.type === 'agent-result')
    assert.equal(results.length, 3)
    assert.ok(!results.some(e => e.agentId === 'ping-agent' || e.agentId === 'stray-agent'))
    assert.ok(!anyStartsWith(closed.step.banners, 'MODEL SUBSTITUTED'), 'an unjoined agent is compared against nothing')
  } finally {
    cleanup(r.root)
  }
})

test('a total-only cache-creation tier makes its wave\'s tiers unknown and records no zero', () => {
  const r = workflowThroughWaves()
  try {
    plantJoined(r, {
      usage: i => (i === 1 ? { ...USAGE_BY_SPAWN[1], cacheCreationInputTokens: { total: 103 } } : USAGE_BY_SPAWN[i])
    })
    const closed = closeWorkflow(r)
    assert.equal(closed.code, 0)
    const receipt = receiptOf(r.root)
    // 402 from the split agent plus 103 from the total-only one: the total is
    // known, the split is not — and no tier is filled in as zero.
    assert.deepEqual(receipt.spend[0], { wave: '1', outputTokens: 14, cacheReadInputTokens: 1500, cacheCreationInputTokens: { total: 505 } })
    assert.deepEqual(receipt.spend[1].cacheCreationInputTokens, { ephemeral_5m: 50, ephemeral_1h: 1 })
    assert.deepEqual(receipt.cacheCreationInputTokens, { total: 556 })
    assert.doesNotMatch(closed.step.summary, /CACHE ACCOUNTING PARTIAL/)
  } finally {
    cleanup(r.root)
  }
})

test('a Workflow run with no agent-usage directory is not reported, and its six counts are absent', () => {
  const r = workflowThroughWaves()
  try {
    const closed = closeWorkflow(r)
    assert.equal(closed.code, 0)
    assert.match(closed.step.summary, /CACHE ACCOUNTING NOT REPORTED/)
    assert.doesNotMatch(closed.step.summary, /CACHE ACCOUNTING PARTIAL/)
    assert.doesNotMatch(closed.step.summary, /AGENT USAGE UNJOINED/)
    assert.equal(manifestOf(r.root).host.cacheAccounting, false)
    const receipt = receiptOf(r.root)
    assert.equal(receipt.host.cacheAccounting, false)
    for (const key of OBSERVATION_COUNTS) assert.equal(receipt[key], null, `${key} is absent, not zero`)
    assert.equal(eventsAt(r.root, r.runId).filter(e => e.type === 'agent-result').length, 0)
  } finally {
    cleanup(r.root)
  }
})

test('a joined agent another model served is bannered; one its own alias served is not', () => {
  const r = workflowThroughWaves()
  try {
    plantJoined(r, {
      models: (_, i) => (i === 0 ? ['claude-opus-5-5'] : i === 1 ? ['claude-sonnet-5-5'] : ['claude-sonnet-5-5-20261001'])
    })
    const closed = closeWorkflow(r)
    assert.equal(closed.code, 0, 'a substitution is a banner, never an exit code')
    const [first] = r.briefed
    assert.equal(first.model, 'sonnet')
    const expected = `MODEL SUBSTITUTED: ${first.label} routed sonnet, ran claude-opus-5-5`
    const substituted = closed.step.banners.filter(b => b.startsWith('MODEL SUBSTITUTED'))
    assert.deepEqual(substituted, [expected])
    assert.ok(closed.step.summary.includes(expected))

    const results = eventsAt(r.root, r.runId).filter(e => e.type === 'agent-result')
    const byAgent = id => results.find(e => e.agentId === id)
    assert.equal(byAgent('agent-0').substituted, true)
    assert.equal(byAgent('agent-0').modelScope, 'turns')
    assert.deepEqual(byAgent('agent-0').servedModels, ['claude-opus-5-5'])
    assert.equal(byAgent('agent-1').substituted, false)
    assert.equal(byAgent('agent-2').substituted, false, 'a date stamp is not a different model')
    assert.equal(receiptOf(r.root).modelSubstitutions, 1)
  } finally {
    cleanup(r.root)
  }
})

test('permission files are counted and bannered, and an unreadable one is named while the rest still count', () => {
  const r = workflowThroughWaves()
  try {
    plantJoined(r)
    plantPermission(r.root, r.runId, 'request', 1, { tool: 'Write' })
    plantPermission(r.root, r.runId, 'denied', 2, { tool: 'Bash', reason: 'auto mode classifier' })
    plantPermission(r.root, r.runId, 'denied', 3, { tool: 'Bash', reason: 'auto mode classifier' })
    const bad = `.claude/ship/agent-usage/${r.runId}/permission-denied-${Date.parse('2026-10-05T09:02:00.000Z')}-4242-9.json`
    file(r.root, bad, '{ not json')

    const closed = closeWorkflow(r)
    assert.equal(closed.code, 0, 'the exit code is the run outcome alone')
    assert.ok(closed.step.banners.includes('PERMISSION PROMPTS DURING RUN: 1'), JSON.stringify(closed.step.banners))
    assert.ok(closed.step.banners.includes('AUTO MODE DENIED 2 TOOL CALLS (Bash)'), JSON.stringify(closed.step.banners))
    const receipt = receiptOf(r.root)
    assert.equal(receipt.permissionPrompts, 1)
    assert.equal(receipt.autoModeDenials, 2)

    const named = manifestOf(r.root).notes.filter(n => n.startsWith(`AGENT USAGE UNREADABLE: ${bad}: `))
    assert.equal(named.length, 1, `the unreadable file is noted by name: ${JSON.stringify(manifestOf(r.root).notes)}`)
    assert.ok(closed.step.summary.includes(`AGENT USAGE UNREADABLE: ${bad}: `))
  } finally {
    cleanup(r.root)
  }
})

test('an agent-result the close cannot append exits 1 and leaves the run unreconstructable', { skip: IS_ROOT && 'chmod does not bind root' }, () => {
  const r = workflowThroughWaves()
  const dir = join(r.root, '.claude', 'ship', 'runs')
  const trajectory = join(dir, `${r.runId}.jsonl`)
  try {
    plantJoined(r)
    chmodSync(trajectory, 0o444)
    chmodSync(dir, 0o555)
    let closed
    try {
      closed = closeWorkflow(r)
    } finally {
      chmodSync(dir, 0o755)
      chmodSync(trajectory, 0o644)
    }
    assert.equal(closed.code, 1, 'the agent-result is the trajectory\'s fatal class')
    assert.equal(closed.step.exitCode, 1)
    assert.ok(
      anyStartsWith(closed.step.banners, `TRAJECTORY APPEND FAILED: agent-result ${r.briefed[0].label}: `),
      JSON.stringify(closed.step.banners)
    )
    assert.ok(anyStartsWith(closed.step.banners, 'RUN NOT RECONSTRUCTABLE'), JSON.stringify(closed.step.banners))
    assert.equal(eventsAt(r.root, r.runId).filter(e => e.type === 'agent-result').length, 0)
  } finally {
    cleanup(r.root)
  }
})

// --- the runner's host records (ship/agent-results) --------------------------

const FOUR_TASKS =
  '# Tasks\n\n- [ ] 1.1 Edit src/a.ts\n- [ ] 1.2 Edit src/b.ts\n- [ ] 1.3 Edit src/c.ts\n- [ ] 1.4 Edit src/d.ts\n'

const FOUR_LANES = {
  tasks: ['a', 'b', 'c', 'd'].map((x, i) => ({
    id: `1.${i + 1}`,
    group: 1,
    description: x,
    tier: 4,
    model: 'sonnet',
    isTestTask: false,
    paths: [`src/${x}.ts`]
  }))
}

/** A host record as `cli/interlock-run` forwards it: `{ label, ...host }` (design D7). */
function hostRecord(label, over = {}) {
  return {
    label,
    parsed: true,
    subtype: 'success',
    isError: false,
    terminalReason: 'completed',
    errors: [],
    permissionDenials: { count: 0, tools: [] },
    sessionId: `sess-lane-${label.replace(/\W/g, '-')}`,
    numTurns: 4,
    sessionModels: ['bedrock.claude-sonnet-5'],
    servedModels: ['claude-sonnet-5-5'],
    modelRouted: 'sonnet',
    resultMissing: false,
    usage: {
      inputTokens: 1200,
      outputTokens: 300,
      cacheReadInputTokens: 9000,
      cacheCreationInputTokens: { ephemeral_5m: 700, ephemeral_1h: 0 }
    },
    hostCostUsd: 0.0421,
    exitCode: 0,
    timedOut: false,
    ...over
  }
}

const RUNNER_CAPS = { worktree: 'driver', usage: true, cacheAccounting: true }

test('runner host records reach the CLI on their own channel, and the CLI names each lane', () => {
  const { root, change } = repo('add-thing', { tasks: FOUR_TASKS })
  try {
    const batch = startWithHost(root, change, 'claude', RUNNER_CAPS, [], FOUR_LANES)
    assert.deepEqual(batch.spawns.map(s => s.label), ['1.1', '1.2', '1.3', '1.4'])
    const runId = manifestOf(root).runId
    const before = eventsAt(root, runId).length

    const records = [
      hostRecord('1.1', {
        subtype: 'error_max_turns',
        isError: true,
        terminalReason: 'max_turns',
        errors: ['Reached maximum number of turns (8)'],
        exitCode: 1
      }),
      hostRecord('1.2', { resultMissing: true }),
      // The transcript could not be read, so only the session scope is known —
      // and the host's own haiku call beside the routed sonnet is not a
      // substitution (design D6).
      hostRecord('1.3', {
        permissionDenials: { count: 2, tools: ['Bash', 'Edit'] },
        servedModels: null,
        sessionModels: ['bedrock.claude-sonnet-5', 'bedrock.claude-haiku-4-5'],
        // Whatever else a host hands over is not copied: fields go by name.
        toolInput: { command: 'rm -rf build' }
      }),
      hostRecord('1.4', { servedModels: ['claude-opus-5-5'] })
    ]
    // The stopped lane and the schema-less one return no result to the driver.
    const results = batch.lanes.map(lane => (['1.1', '1.2'].includes(lane[0].id) ? null : laneResult(lane)))
    step0(root, batch.then.argv, { results, hostRecords: records })

    const expected = [
      'LANE STOPPED BY HOST: 1.1 error_max_turns',
      'SCHEMA RESULT MISSING (claude): 1.2 — success without structured_output (anthropics/claude-code#82258)',
      'TOOLS DENIED IN LANE: 1.3 2 (Bash, Edit)',
      'MODEL SUBSTITUTED: 1.4 routed sonnet, ran claude-opus-5-5'
    ]
    const manifest = manifestOf(root)
    for (const banner of expected) assert.ok(manifest.banners.includes(banner), `missing ${banner}: ${JSON.stringify(manifest.banners)}`)
    assert.deepEqual(
      manifest.banners.filter(b => b.startsWith('MODEL SUBSTITUTED')),
      [expected[3]],
      'a session-scope breakdown the routed model served raises nothing'
    )
    assert.deepEqual(
      manifest.laneSessions.map(s => [s.label, s.sessionId]),
      [['1.1', 'sess-lane-1-1'], ['1.2', 'sess-lane-1-2'], ['1.3', 'sess-lane-1-3'], ['1.4', 'sess-lane-1-4']]
    )
    assert.match(manifest.laneSessions[0].outcome, /error_max_turns/)

    // The schema-less success is a failed lane; the denied and substituted ones returned.
    const tasks = readFileSync(join(root, `openspec/changes/${change}/tasks.md`), 'utf8')
    assert.match(tasks, /- \[ \] 1\.1 /)
    assert.match(tasks, /- \[ \] 1\.2 /)
    assert.match(tasks, /- \[x\] 1\.3 /)

    // One agent-result per record, from the envelope, appended before anything
    // else this record path wrote — the tick's own wave-action included.
    const appended = eventsAt(root, runId).slice(before)
    assert.deepEqual(
      appended.slice(0, 4).map(e => [e.type, e.label, e.source]),
      records.map(rec => ['agent-result', rec.label, 'envelope'])
    )
    assert.ok(appended.slice(4).some(e => e.type === 'wave-action'), 'the record path\'s own wave-action follows them')
    assert.ok(!appended.slice(4).some(e => e.type === 'agent-result'))
    const [stopped, missing, denied, swapped] = appended
    assert.equal(stopped.kind, 'implementer')
    assert.equal(stopped.subtype, 'error_max_turns')
    assert.equal(stopped.isError, true)
    assert.equal(stopped.terminalReason, 'max_turns')
    assert.deepEqual(stopped.errors, ['Reached maximum number of turns (8)'])
    assert.equal(stopped.sessionId, 'sess-lane-1-1')
    assert.equal(stopped.numTurns, 4)
    assert.equal(missing.resultMissing, true)
    assert.deepEqual(denied.permissionDenials, { count: 2, tools: ['Bash', 'Edit'] })
    assert.equal(denied.modelScope, 'session')
    assert.equal(denied.substituted, false)
    assert.equal(denied.servedModels, null)
    assert.deepEqual(denied.sessionModels, ['bedrock.claude-sonnet-5', 'bedrock.claude-haiku-4-5'])
    assert.equal('toolInput' in denied, false, 'a field not named in the event type is never copied')
    assert.doesNotMatch(JSON.stringify(appended), /rm -rf build/)
    assert.equal(swapped.modelRouted, 'sonnet')
    assert.equal(swapped.modelScope, 'turns')
    assert.equal(swapped.substituted, true)
    assert.deepEqual(swapped.servedModels, ['claude-opus-5-5'])
    assert.deepEqual(swapped.usage, {
      inputTokens: 1200,
      outputTokens: 300,
      cacheReadInputTokens: 9000,
      cacheCreationInputTokens: { ephemeral_5m: 700, ephemeral_1h: 0 }
    })
    assert.equal(swapped.hostCostUsd, 0.0421)

    // Carried to the close and printed on a halt; the receipt counts them.
    const closed = cli(root, ['run', 'close', '--halt', 'stopped for the test'])
    assert.equal(closed.code, 1)
    for (const banner of expected) assert.ok(closed.step.summary.includes(banner), `the halt summary lost ${banner}`)
    const receipt = receiptOf(root)
    assert.deepEqual(
      Object.fromEntries(OBSERVATION_COUNTS.map(k => [k, receipt[k]])),
      {
        lanesStoppedByHost: 1,
        schemaResultsMissing: 1,
        toolsDeniedInLanes: 1,
        modelSubstitutions: 1,
        permissionPrompts: 0,
        autoModeDenials: 0
      }
    )

    // The resume card lists each lane with a recorded session and how to fork it.
    const card = readFileSync(join(root, '.claude', 'handoff', `ship-${change}-${runId}.md`), 'utf8')
    assert.match(card, /claude --resume sess-lane-1-1 --fork-session/)
    assert.match(card, /claude --resume sess-lane-1-2 --fork-session/)
  } finally {
    cleanup(root)
  }
})

test('a recovered schema result raises its own banner, ticks the lane, and is still counted as missing', () => {
  const { root, change } = repo('add-thing', { tasks: FOUR_TASKS })
  try {
    const batch = startWithHost(root, change, 'claude', RUNNER_CAPS, [], FOUR_LANES)
    const runId = manifestOf(root).runId
    const before = eventsAt(root, runId).length
    // The adapter recovered 1.1's result from its text, so the driver holds a result for it.
    const records = batch.lanes.map(lane =>
      hostRecord(lane[0].id, lane[0].id === '1.1' ? { resultMissing: true, resultRecovered: true } : {})
    )
    step0(root, batch.then.argv, { results: batch.lanes.map(lane => laneResult(lane)), hostRecords: records })

    const manifest = manifestOf(root)
    assert.ok(
      manifest.banners.includes(
        'SCHEMA RESULT RECOVERED (claude): 1.1 — success without structured_output ' +
          '(anthropics/claude-code#82258); the result text matched the schema and was used'
      ),
      JSON.stringify(manifest.banners)
    )
    assert.ok(!manifest.banners.some(b => b.startsWith('SCHEMA RESULT MISSING')), 'a recovered result is not a missing one')
    assert.match(manifest.laneSessions.find(s => s.label === '1.1').outcome, /recovered against the schema/)
    assert.match(readFileSync(join(root, `openspec/changes/${change}/tasks.md`), 'utf8'), /- \[x\] 1\.1 /)

    const recovered = eventsAt(root, runId).slice(before).find(e => e.type === 'agent-result' && e.label === '1.1')
    assert.equal(recovered.resultMissing, true)
    assert.equal(recovered.resultRecovered, true)

    const closed = cli(root, ['run', 'close', '--halt', 'stopped for the test'])
    assert.equal(closed.code, 1)
    assert.equal(receiptOf(root).schemaResultsMissing, 1, 'the host lost the structured result, recovered or not')
  } finally {
    cleanup(root)
  }
})

test('a schema result that was not recovered says why in its banner', () => {
  const { root, change } = repo('add-thing', { tasks: FOUR_TASKS })
  try {
    const batch = startWithHost(root, change, 'claude', RUNNER_CAPS, [], FOUR_LANES)
    const records = batch.lanes.map(lane =>
      hostRecord(
        lane[0].id,
        lane[0].id === '1.1'
          ? { resultMissing: true, resultRecovered: false, resultRecoveryReason: 'the result text held no JSON object' }
          : {}
      )
    )
    const results = batch.lanes.map(lane => (lane[0].id === '1.1' ? null : laneResult(lane)))
    step0(root, batch.then.argv, { results, hostRecords: records })
    assert.ok(
      manifestOf(root).banners.includes(
        'SCHEMA RESULT MISSING (claude): 1.1 — success without structured_output ' +
          '(anthropics/claude-code#82258); not recovered: the result text held no JSON object'
      ),
      JSON.stringify(manifestOf(root).banners)
    )
  } finally {
    cleanup(root)
  }
})

test('a runner batch with no host records raises nothing and its receipt counts stay absent', () => {
  const { root, change } = repo('add-thing', { tasks: FOUR_TASKS })
  try {
    const batch = startWithHost(root, change, 'claude', RUNNER_CAPS, [], FOUR_LANES)
    step0(root, batch.then.argv, { results: batch.lanes.map(lane => laneResult(lane)) })
    const manifest = manifestOf(root)
    for (const prefix of ['LANE STOPPED BY HOST', 'SCHEMA RESULT MISSING', 'TOOLS DENIED IN LANE', 'MODEL SUBSTITUTED']) {
      assert.ok(!anyStartsWith(manifest.banners, prefix), `${prefix} raised with no host record`)
    }
    assert.deepEqual(manifest.laneSessions, [])
    assert.equal(eventsAt(root, manifest.runId).filter(e => e.type === 'agent-result').length, 0)

    const closed = cli(root, ['run', 'close', '--halt', 'stopped for the test'])
    assert.equal(closed.code, 1)
    const receipt = receiptOf(root)
    for (const key of OBSERVATION_COUNTS) assert.equal(receipt[key], null, `${key} is absent, not zero`)
  } finally {
    cleanup(root)
  }
})

test('on a host that declares cache accounting, a permission-only sidecar counts the prompt and joins no cache', () => {
  const { root, change } = repo('add-thing', { tasks: FOUR_TASKS })
  try {
    const batch = startWithHost(root, change, 'claude', RUNNER_CAPS, [], FOUR_LANES)
    // The runner's own envelopes carried cache figures; the hooks recorded no agent.
    const usage = { outputTokens: 10, cacheReadInputTokens: 900, cacheCreationInputTokens: { ephemeral_5m: 4, ephemeral_1h: 0 } }
    step0(root, batch.then.argv, { results: batch.lanes.map(lane => laneResult(lane, usage)) })
    const { runId } = manifestOf(root)
    plantPermission(root, runId, 'request', 1, { tool: 'Write' })

    const closed = cli(root, ['run', 'close', '--halt', 'stopped for the test'])
    assert.equal(closed.code, 1)
    assert.ok(closed.step.banners.includes('PERMISSION PROMPTS DURING RUN: 1'), JSON.stringify(closed.step.banners))
    assert.match(closed.step.summary, /PERMISSION PROMPTS DURING RUN: 1/)
    assert.doesNotMatch(closed.step.summary, /CACHE ACCOUNTING PARTIAL/, 'no runner spawn is "unrecorded" by a hook')
    assert.doesNotMatch(closed.step.summary, /AGENT USAGE UNJOINED/)

    const receipt = receiptOf(root)
    assert.equal(receipt.permissionPrompts, 1)
    assert.equal(receipt.autoModeDenials, 0)
    assert.equal(receipt.host.cacheAccounting, true, 'the declared value stands, never hook')
    assert.equal(manifestOf(root).host.cacheAccounting, true)
    // The runner's own counted figures are not overwritten by an empty join.
    assert.equal(receipt.spend[0].cacheReadInputTokens, 900 * batch.spawns.length)
    assert.deepEqual(receipt.spend[0].cacheCreationInputTokens, { ephemeral_5m: 4 * batch.spawns.length, ephemeral_1h: 0 })
    assert.equal(eventsAt(root, runId).filter(e => e.type === 'agent-result').length, 0)
  } finally {
    cleanup(root)
  }
})

test('an agent-result the record path cannot append halts the batch before any tick', { skip: IS_ROOT && 'chmod does not bind root' }, () => {
  const { root, change } = repo('add-thing', { tasks: FOUR_TASKS })
  try {
    const batch = startWithHost(root, change, 'claude', RUNNER_CAPS, [], FOUR_LANES)
    const { runId } = manifestOf(root)
    const dir = join(root, '.claude', 'ship', 'runs')
    const trajectory = join(dir, `${runId}.jsonl`)
    chmodSync(trajectory, 0o444)
    chmodSync(dir, 0o555)
    let halted
    try {
      halted = step0(root, batch.then.argv, {
        results: batch.lanes.map(lane => laneResult(lane)),
        hostRecords: batch.spawns.map(s => hostRecord(s.label))
      })
    } finally {
      chmodSync(dir, 0o755)
      chmodSync(trajectory, 0o644)
    }
    assert.equal(halted.action, 'halt')
    assert.match(halted.reason, /^trajectory append failed: agent-result: 1\.1: /)
    assert.deepEqual(halted.then.argv, ['run', 'close', '--halt', halted.reason], 'a halt still closes')
    const tasks = readFileSync(join(root, `openspec/changes/${change}/tasks.md`), 'utf8')
    assert.doesNotMatch(tasks, /- \[x\]/, 'no task is ticked past an unrecorded agent-result')
  } finally {
    cleanup(root)
  }
})

test('a fallback that served one turn is bannered with every turn-scoped id, and casing is ignored', () => {
  const { root, change } = repo('add-thing', { tasks: JOIN_TASKS })
  try {
    const batch = startWithHost(root, change, 'claude', RUNNER_CAPS, [], JOIN_CLASSIFIED)
    assert.deepEqual(batch.spawns.map(s => s.label), ['1.1', '1.2'])
    step0(root, batch.then.argv, {
      results: batch.lanes.map(lane => laneResult(lane)),
      hostRecords: [
        hostRecord('1.1', {
          modelRouted: 'claude-sonnet-5-5',
          servedModels: ['claude-sonnet-5-5-20261001', 'claude-sonnet-5']
        }),
        hostRecord('1.2', { modelRouted: 'Sonnet', servedModels: ['CLAUDE-SONNET-5-5'] })
      ]
    })
    assert.deepEqual(
      manifestOf(root).banners.filter(b => b.startsWith('MODEL SUBSTITUTED')),
      ['MODEL SUBSTITUTED: 1.1 routed claude-sonnet-5-5, ran claude-sonnet-5-5-20261001, claude-sonnet-5']
    )
  } finally {
    cleanup(root)
  }
})

test('the model-substitution banner is byte-identical on the Workflow host and the runner', () => {
  const wf = workflowThroughWaves()
  let fromWorkflow
  try {
    plantJoined(wf, { models: (_, i) => (i === 0 ? ['claude-opus-5-5'] : ['claude-sonnet-5-5']) })
    const closed = closeWorkflow(wf)
    assert.equal(closed.code, 0)
    fromWorkflow = closed.step.banners.filter(b => b.startsWith('MODEL SUBSTITUTED'))
  } finally {
    cleanup(wf.root)
  }

  const runner = repo('add-thing', { tasks: JOIN_TASKS })
  let fromRunner
  try {
    const batch = startWithHost(runner.root, runner.change, 'claude', RUNNER_CAPS, [], JOIN_CLASSIFIED)
    assert.deepEqual(batch.spawns.map(s => s.label), ['1.1', '1.2'])
    step0(runner.root, batch.then.argv, {
      results: batch.lanes.map(lane => laneResult(lane)),
      hostRecords: [hostRecord('1.1', { servedModels: ['claude-opus-5-5'] }), hostRecord('1.2')]
    })
    fromRunner = manifestOf(runner.root).banners.filter(b => b.startsWith('MODEL SUBSTITUTED'))
  } finally {
    cleanup(runner.root)
  }

  assert.deepEqual(fromWorkflow, ['MODEL SUBSTITUTED: 1.1 routed sonnet, ran claude-opus-5-5'])
  assert.deepEqual(fromRunner, fromWorkflow, 'one wording, whichever host observed the model')
})

// --- the state home (ship/state-home, ship/run-program) ----------------------

/** git with no global or system config, and discovery fenced at the temp directory. */
function gitFence() {
  return { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CEILING_DIRECTORIES: realpathSync(tmpdir()) }
}

function gitIn(cwd, args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...gitFence() } })
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

/** The same ready change `repo()` writes, without the git around it. */
function writeChange(root, name, tasks) {
  const base = `openspec/changes/${name}`
  file(root, `${base}/proposal.md`, '# Add thing\n\nWhy: because.\n')
  file(root, `${base}/design.md`, '# Design\n\nD1: use the existing helper.\n')
  file(root, `${base}/tasks.md`, tasks ?? '# Tasks\n\n- [ ] 1.1 Add the thing to docs/guide.md\n- [ ] 1.2 Note it in README.md\n')
  file(root, 'README.md', 'hello\n')
}

/**
 * A main checkout holding one ready change, and a real linked worktree of it
 * where a Desktop worktree session lives (`<main>/.claude/worktrees/w1`). Both
 * paths come back real, because that is what the resolver records. `env` is
 * what every CLI call in these cases runs under: the fixture's git, fenced.
 */
function linkedWorktree(name = 'add-thing') {
  const tmp = mkdtempSync(join(tmpdir(), 'interlock-wt-'))
  const main = join(tmp, 'main')
  mkdirSync(main)
  writeChange(main, name)
  gitIn(main, ['init', '-q', '-b', 'main'])
  gitIn(main, ['config', 'user.email', 'test@example.com'])
  gitIn(main, ['config', 'user.name', 'test'])
  gitIn(main, ['config', 'commit.gpgsign', 'false'])
  gitIn(main, ['add', '-A'])
  gitIn(main, ['commit', '-qm', 'init'])
  const worktree = join(main, '.claude', 'worktrees', 'w1')
  gitIn(main, ['worktree', 'add', '-q', worktree, '-b', 'w1'])
  return { tmp, main: realpathSync(main), worktree: realpathSync(worktree), change: name, env: gitFence() }
}

const PROFILE_PATH = join('.claude', 'testing', 'profile.json')
const GRAPH_PATH = join('.claude', 'graph', 'graph.json')
const NO_PROFILE_LINE = 'NO TEST PROFILE: run /interlock:fix-tests --reconfigure once'
const NO_GRAPH_LINE = 'GRAPH UNAVAILABLE: never built — implementer and reviewer agents fall back to grep and will be slower'
const INPUT_BANNERS = ['TEST PROFILE FROM MAIN CHECKOUT', 'GRAPH FROM MAIN CHECKOUT', 'NO TEST PROFILE', 'GRAPH UNAVAILABLE']

/** A profile whose unit command names where it was read from. */
const profileNaming = where => ({
  version: 1,
  unit: { command: `node --test test/${where}`, cwd: '.', single_file: 'node --test <path>' }
})

test('run start in a root holding a profile and a graph records both from the root and says nothing', () => {
  const { root, change } = repo()
  try {
    file(root, PROFILE_PATH, profileNaming('root'))
    file(root, GRAPH_PATH, { nodes: [], edges: [] })
    const started = step0(root, ['run', 'start', '--change', change])
    const real = realpathSync(root)
    const manifest = manifestOf(root)
    assert.equal(manifest.testProfilePath, join(real, PROFILE_PATH))
    assert.equal(manifest.testProfileSource, 'root')
    assert.equal(manifest.graphPath, join(real, GRAPH_PATH))
    assert.equal(manifest.graphSource, 'root')
    for (const prefix of INPUT_BANNERS) assert.ok(!anyStartsWith(started.banners, prefix), `${prefix} raised`)
  } finally {
    cleanup(root)
  }
})

test('a worktree without a profile or a graph reads the main checkout\'s, says so, and verifies from it', () => {
  const w = linkedWorktree()
  try {
    // Written after the worktree exists and never committed: what the
    // gitignored `.claude/testing` and `.claude/graph` look like in a real one.
    const profile = file(w.main, PROFILE_PATH, profileNaming('from-main-checkout'))
    file(w.main, GRAPH_PATH, { nodes: [], edges: [] })
    const profileBytes = readFileSync(profile, 'utf8')

    const started = step0(w.worktree, ['run', 'start', '--change', w.change], { env: w.env })
    assert.ok(
      started.banners.includes(`TEST PROFILE FROM MAIN CHECKOUT: ${join(w.main, PROFILE_PATH)}`),
      JSON.stringify(started.banners)
    )
    assert.ok(
      started.banners.includes(
        `GRAPH FROM MAIN CHECKOUT: ${join(w.main, GRAPH_PATH)} — it may be stale for this worktree; ` +
          'a lane without a graph falls back to grep'
      ),
      JSON.stringify(started.banners)
    )
    assert.ok(!anyStartsWith(started.banners, 'NO TEST PROFILE'))
    assert.ok(!anyStartsWith(started.banners, 'GRAPH UNAVAILABLE'))
    const manifest = manifestOf(w.worktree)
    assert.equal(manifest.testProfilePath, join(w.main, PROFILE_PATH))
    assert.equal(manifest.testProfileSource, 'state-home')
    assert.equal(manifest.graphPath, join(w.main, GRAPH_PATH))
    assert.equal(manifest.graphSource, 'state-home')

    // The verify step builds its plan from the recorded path.
    file(w.worktree, '.claude/ship/classified.json', CLASSIFIED)
    const batch = step0(w.worktree, started.then.argv, { env: w.env })
    const verify = step0(w.worktree, batch.then.argv, {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id))),
      env: w.env
    })
    assert.equal(verify.action, 'verify-final')
    assert.equal(verify.skipped, false, 'the main checkout\'s profile names a unit command')
    assert.match(readFileSync(join(w.worktree, '.claude/ship/vplan-final.json'), 'utf8'), /test\/from-main-checkout/)

    // Read through, never copied, never rewritten.
    assert.equal(readFileSync(profile, 'utf8'), profileBytes)
    assert.equal(existsSync(join(w.worktree, PROFILE_PATH)), false)
    assert.equal(existsSync(join(w.worktree, '.claude', 'graph')), false)
  } finally {
    cleanup(w.tmp)
  }
})

test('with no profile and no graph anywhere, run start raises both missing-input lines itself', () => {
  const w = linkedWorktree()
  try {
    const started = step0(w.worktree, ['run', 'start', '--change', w.change], { env: w.env })
    assert.ok(started.banners.includes(NO_PROFILE_LINE), JSON.stringify(started.banners))
    assert.ok(started.banners.includes(NO_GRAPH_LINE), JSON.stringify(started.banners))
    assert.ok(!anyStartsWith(started.banners, 'TEST PROFILE FROM MAIN CHECKOUT'))
    assert.ok(!anyStartsWith(started.banners, 'GRAPH FROM MAIN CHECKOUT'))
    const manifest = manifestOf(w.worktree)
    assert.equal(manifest.testProfilePath, null)
    assert.equal(manifest.testProfileSource, 'none')
    assert.equal(manifest.graphPath, null)
    assert.equal(manifest.graphSource, 'none')
    assert.equal(existsSync(join(w.main, '.claude', 'testing')), false, 'nothing is written into the main checkout')
    assert.equal(existsSync(join(w.main, '.claude', 'graph')), false)
  } finally {
    cleanup(w.tmp)
  }
})

test('a worktree with its own profile and graph uses them over the main checkout\'s', () => {
  const w = linkedWorktree()
  try {
    file(w.main, PROFILE_PATH, profileNaming('older-main'))
    file(w.main, GRAPH_PATH, { nodes: [], edges: [] })
    file(w.worktree, PROFILE_PATH, profileNaming('own'))
    file(w.worktree, GRAPH_PATH, { nodes: [], edges: [] })
    const started = step0(w.worktree, ['run', 'start', '--change', w.change], { env: w.env })
    for (const prefix of INPUT_BANNERS) assert.ok(!anyStartsWith(started.banners, prefix), `${prefix} raised`)
    const manifest = manifestOf(w.worktree)
    assert.equal(manifest.testProfilePath, join(w.worktree, PROFILE_PATH))
    assert.equal(manifest.testProfileSource, 'root')
    assert.equal(manifest.graphPath, join(w.worktree, GRAPH_PATH))
    assert.equal(manifest.graphSource, 'root')
  } finally {
    cleanup(w.tmp)
  }
})

test('a linked-worktree run writes its corpora to the main checkout and keeps its working state in the worktree', () => {
  const w = linkedWorktree()
  try {
    const { env } = w
    // Strict, so the run writes review metrics as well as a trajectory, an
    // outcome line and — on the halt — a resume card.
    const started = step0(w.worktree, ['run', 'start', '--change', w.change, '--strict'], { env })
    assert.ok(
      anyStartsWith(started.banners, 'NO TEST PROFILE'),
      'the start step is ordinary apart from where its records go'
    )
    file(w.worktree, '.claude/ship/classified.json', CLASSIFIED)
    const batch = step0(w.worktree, started.then.argv, { env })
    writeFileSync(join(w.worktree, 'README.md'), 'hello\nand the thing\n')
    const review = step0(w.worktree, batch.then.argv, {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id))),
      env
    })
    assert.equal(review.action, 'review')
    writeFanout(w.worktree, {})
    // Nothing raised, so `run found` has nothing to judge and adjudicates at once.
    step0(w.worktree, review.then.argv, { results: review.spawns.map(() => ({ ok: true })), env })

    // The stage marker an agent publishes from its own working directory.
    writeStage(w.change, 'review', { root: w.worktree })
    assert.ok(existsSync(stagePath(w.change, w.worktree)))

    const manifest = manifestOf(w.worktree)
    const { runId } = manifest
    assert.equal(manifest.surface, 'linked-worktree')
    assert.equal(manifest.stateHome, w.main)
    const corporaNote = manifest.notes.find(n => n.startsWith(`CORPORA IN MAIN CHECKOUT: ${w.main}`))
    assert.ok(corporaNote, JSON.stringify(manifest.notes))

    const closed = cli(w.worktree, ['run', 'close', '--halt', 'stopped for the test'], { env })
    assert.equal(closed.code, 1)

    // Corpora: under the main checkout, and not under the worktree.
    const at = (root, ...parts) => join(root, '.claude', ...parts)
    assert.ok(existsSync(at(w.main, 'ship', 'runs', `${runId}.jsonl`)), 'the trajectory is in the main checkout')
    const outcomes = readFileSync(at(w.main, 'learning', 'outcomes.jsonl'), 'utf8').split('\n').filter(Boolean)
    assert.ok(outcomes.some(line => JSON.parse(line).change === w.change), 'and the outcome line')
    assert.ok(
      readdirSync(at(w.main, 'metrics')).some(n => n.startsWith(`review-${w.change}-`)),
      'and the review metrics'
    )
    assert.ok(existsSync(at(w.main, 'handoff', `ship-${w.change}-${runId}.md`)), 'and the resume card')
    for (const corpus of [['ship', 'runs'], ['learning'], ['metrics'], ['handoff']]) {
      assert.equal(existsSync(at(w.worktree, ...corpus)), false, `.claude/${corpus.join('/')} was written in the worktree`)
    }

    // Working state: in the worktree, and not in the main checkout.
    for (const name of ['run.json', 'state.json']) {
      assert.ok(existsSync(at(w.worktree, 'ship', name)), `${name} is not in the worktree`)
      assert.equal(existsSync(at(w.main, 'ship', name)), false, `${name} leaked into the main checkout`)
    }
    assert.equal(existsSync(stagePath(w.change, w.worktree)), false, 'the close cleared the worktree\'s own marker')
    assert.equal(existsSync(stagePath(w.change, w.main)), false)

    // Recorded on the manifest, the opening event and the receipt.
    const start = eventsAt(w.main, runId).find(e => e.type === 'run-start')
    assert.equal(start.surface, 'linked-worktree')
    assert.equal(start.stateHome, w.main)
    assert.equal(start.cwd, w.worktree)
    const receipt = receiptAt(w.main, runId)
    assert.equal(receipt.surface, 'linked-worktree')
    assert.equal(receipt.stateHome, w.main)

    // The summary names both directories, the home directly under cwd.
    const lines = closed.step.summary.split('\n')
    const cwdRow = lines.indexOf(`  cwd: ${w.worktree}`)
    assert.ok(cwdRow >= 0, closed.step.summary)
    assert.equal(lines[cwdRow + 1], `  state home: ${w.main}`)
    assert.ok(closed.step.summary.includes(corporaNote), 'the corpora note is among the summary\'s notes')
    assert.match(closed.step.summary, new RegExp(`resume card: \\.claude/handoff/ship-${w.change}-${runId}\\.md`))

    // The card names the home beside the directory the close ran in, and a run
    // with no runner lanes says it has no session to resume.
    const card = readFileSync(at(w.main, 'handoff', `ship-${w.change}-${runId}.md`), 'utf8')
    assert.ok(card.includes(w.main), 'the card names the state home')
    assert.ok(card.includes(w.worktree), 'and the directory the close ran in')
    assert.match(card, /No lane recorded a host session/)
    assert.doesNotMatch(card, /--fork-session/)
  } finally {
    cleanup(w.tmp)
  }
})

test('two worktree runs of one repository share only the main checkout\'s append-only corpora', () => {
  const w = linkedWorktree()
  try {
    const second = join(w.main, '.claude', 'worktrees', 'w2')
    gitIn(w.main, ['worktree', 'add', '-q', second, '-b', 'w2'])
    const w2 = realpathSync(second)
    const runIds = []
    for (const root of [w.worktree, w2]) {
      // Classified after the start: a classification that predates `run start`
      // is an earlier run's, and the start removes it.
      const started = step0(root, ['run', 'start', '--change', w.change], { env: w.env })
      file(root, '.claude/ship/classified.json', CLASSIFIED)
      const batch = step0(root, started.then.argv, { env: w.env })
      step0(root, batch.then.argv, {
        results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id))),
        env: w.env
      })
      assert.equal(cli(root, ['run', 'close', '--halt', 'stopped for the test'], { env: w.env }).code, 1)
      runIds.push(manifestOf(root).runId)
    }
    assert.notEqual(runIds[0], runIds[1], 'each worktree holds its own manifest')
    for (const runId of runIds) assert.ok(eventsAt(w.main, runId).some(e => e.type === 'run-halt'))
    const outcomes = readFileSync(join(w.main, '.claude', 'learning', 'outcomes.jsonl'), 'utf8').split('\n').filter(Boolean)
    assert.equal(outcomes.length, 2, 'one intact line per run')
    for (const line of outcomes) assert.equal(JSON.parse(line).change, w.change)
    assert.equal(existsSync(join(w.main, '.claude', 'ship', 'run.json')), false)
  } finally {
    cleanup(w.tmp)
  }
})

test('a main-checkout run prints no state home row and writes where it always wrote', () => {
  const { root, change } = repo()
  try {
    const real = realpathSync(root)
    const batch = toFirstBatch(root, change)
    run(root, [...batch.then.argv], { results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id))) })
    const closed = cli(root, ['run', 'close', '--halt', 'stopped for the test'])
    assert.equal(closed.code, 1)

    const manifest = manifestOf(root)
    assert.equal(manifest.surface, 'main')
    assert.equal(manifest.stateHome, real)
    assert.doesNotMatch(closed.step.summary, /state home:/)
    for (const said of ['CORPORA IN', 'STATE HOME UNRESOLVED', 'TEST PROFILE FROM MAIN CHECKOUT', 'GRAPH FROM MAIN CHECKOUT']) {
      assert.ok(!closed.step.summary.includes(said), `a main-checkout run said ${said}`)
    }
    assert.ok(existsSync(join(root, '.claude', 'ship', 'runs', `${manifest.runId}.jsonl`)))
    assert.ok(existsSync(join(root, '.claude', 'learning', 'outcomes.jsonl')))
    assert.ok(existsSync(join(root, '.claude', 'handoff', `ship-${change}-${manifest.runId}.md`)))
    const start = runStartEvent(root)
    assert.deepEqual([start.surface, start.stateHome, start.cwd], ['main', real, real])
    const receipt = receiptOf(root)
    assert.deepEqual([receipt.surface, receipt.stateHome], ['main', real])
  } finally {
    cleanup(root)
  }
})

test('an explicit state home, by flag or by environment, receives every append of the run', () => {
  for (const via of ['flag', 'env']) {
    const { root, change } = repo()
    const home = mkdtempSync(join(tmpdir(), 'interlock-home-'))
    try {
      const realHome = realpathSync(home)
      const started = step0(
        root,
        ['run', 'start', '--change', change, ...(via === 'flag' ? ['--state-home', home] : [])],
        { env: via === 'env' ? { INTERLOCK_STATE_HOME: home } : {} }
      )
      const manifest = manifestOf(root)
      assert.equal(manifest.stateHome, realHome, via)
      assert.equal(manifest.surface, 'main', 'the surface still describes the root')
      assert.ok(anyStartsWith(manifest.notes, `CORPORA IN STATE HOME: ${realHome}`), JSON.stringify(manifest.notes))

      // Every later subcommand without the flag or the variable: the manifest decides.
      file(root, '.claude/ship/classified.json', CLASSIFIED)
      const batch = step0(root, started.then.argv)
      step0(root, batch.then.argv, { results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id))) })
      const closed = cli(root, ['run', 'close', '--halt', 'stopped for the test'])
      assert.equal(closed.code, 1)

      const { runId } = manifestOf(root)
      assert.ok(runId, 'the plan was adopted, so the run has an id')
      const types = eventsAt(realHome, runId).map(e => e.type)
      for (const type of ['run-start', 'wave-action', 'agent-spawn', 'run-receipt', 'run-halt']) {
        assert.ok(types.includes(type), `${via}: ${type} did not land in the explicit home`)
      }
      assert.equal(existsSync(join(root, '.claude', 'ship', 'runs')), false, `${via}: an append landed in the root`)
      assert.ok(existsSync(join(realHome, '.claude', 'learning', 'outcomes.jsonl')))
      assert.equal(existsSync(join(root, '.claude', 'learning')), false)
      assert.ok(existsSync(join(realHome, '.claude', 'handoff', `ship-${change}-${runId}.md`)))
      assert.ok(closed.step.summary.includes(`  state home: ${realHome}`))
    } finally {
      cleanup(root)
      cleanup(home)
    }
  }
})

test('a manifest without a recorded home appends under the working root, as before', () => {
  const w = linkedWorktree()
  try {
    const started = step0(w.worktree, ['run', 'start', '--change', w.change], { env: w.env })
    file(w.worktree, '.claude/ship/classified.json', CLASSIFIED)
    const batch = step0(w.worktree, started.then.argv, { env: w.env })
    const { runId } = manifestOf(w.worktree)
    const inHome = eventsAt(w.main, runId).length

    // A manifest as the previous version wrote it.
    const manifest = manifestOf(w.worktree)
    for (const key of ['stateHome', 'surface', 'stateHomeReason', 'stateHomeFrom']) delete manifest[key]
    file(w.worktree, '.claude/ship/run.json', manifest)

    step0(w.worktree, batch.then.argv, {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id))),
      env: w.env
    })
    assert.ok(eventsAt(w.worktree, runId).some(e => e.type === 'wave-action'), 'the append went under the root')
    assert.equal(eventsAt(w.main, runId).length, inHome, 'and nothing more under the main checkout')
  } finally {
    cleanup(w.tmp)
  }
})

test('a root git cannot read banners STATE HOME UNRESOLVED and records surface unknown', () => {
  const root = mkdtempSync(join(tmpdir(), 'interlock-nogit-'))
  try {
    writeChange(root, 'add-thing')
    const env = gitFence()
    const real = realpathSync(root)
    const started = step0(root, ['run', 'start', '--change', 'add-thing'], { env })
    const unresolved = started.banners.find(b => b.startsWith('STATE HOME UNRESOLVED: '))
    assert.ok(unresolved && unresolved.length > 'STATE HOME UNRESOLVED: '.length, JSON.stringify(started.banners))
    const manifest = manifestOf(root)
    assert.equal(manifest.surface, 'unknown')
    assert.equal(manifest.stateHome, real)
    assert.ok(manifest.stateHomeReason)

    file(root, '.claude/ship/classified.json', CLASSIFIED)
    step0(root, started.then.argv, { env })
    const start = runStartEvent(root)
    assert.deepEqual([start.surface, start.stateHome, start.cwd], ['unknown', real, real])

    const closed = cli(root, ['run', 'close', '--halt', 'stopped for the test'], { env })
    assert.equal(closed.code, 1)
    const receipt = receiptOf(root)
    assert.deepEqual([receipt.surface, receipt.stateHome], ['unknown', real])
    assert.ok(closed.step.banners.includes(unresolved), 'the fallback is among the degradations')
    assert.doesNotMatch(closed.step.summary, /state home:/)
  } finally {
    cleanup(root)
  }
})

test('a run subcommand in a worktree with no manifest names the main checkout\'s, and only when one exists', () => {
  const w = linkedWorktree()
  const bare = mkdtempSync(join(tmpdir(), 'interlock-nogit-'))
  try {
    step0(w.main, ['run', 'start', '--change', w.change], { env: w.env })
    const here = join(w.worktree, '.claude', 'ship', 'run.json')
    const there = join(w.main, '.claude', 'ship', 'run.json')

    const moved = step0(w.worktree, ['run', 'record-batch'], { results: [], env: w.env })
    assert.equal(moved.action, 'halt')
    assert.equal(
      moved.reason,
      `no run manifest at ${here} — one exists at ${there}; if this session moved into a worktree after ` +
        'run start, the run continues from there'
    )

    // The close with no manifest says where a record would have gone.
    const closed = cli(w.worktree, ['run', 'close', '--halt', 'no manifest here'], { env: w.env })
    assert.equal(closed.code, 1)
    const lines = closed.step.summary.split('\n')
    const cwdRow = lines.indexOf(`  cwd: ${w.worktree}`)
    assert.ok(cwdRow >= 0, closed.step.summary)
    assert.equal(lines[cwdRow + 1], `  state home: ${w.main}`)
    assert.ok(closed.step.summary.includes(there))
    assert.doesNotMatch(closed.step.summary, /No commit is on record for this run\.|^ {2}(agent|person): /m, 'the no-manifest close summary is unchanged (ship/close-summary)')

    // No manifest anywhere: today's message, the root's path alone.
    rmSync(there)
    const nowhere = step0(w.worktree, ['run', 'record-batch'], { results: [], env: w.env })
    assert.equal(nowhere.action, 'halt')
    assert.match(nowhere.reason, /^no run manifest at \.claude\/ship\/run\.json — /)
    assert.ok(!nowhere.reason.includes(w.main))

    // A home that cannot be resolved: the same.
    writeChange(bare, 'add-thing')
    const unresolved = step0(bare, ['run', 'record-batch'], { results: [], env: gitFence() })
    assert.equal(unresolved.action, 'halt')
    assert.match(unresolved.reason, /^no run manifest at \.claude\/ship\/run\.json — /)
  } finally {
    cleanup(w.tmp)
    cleanup(bare)
  }
})

test('a read-only runs directory in the main checkout halts the worktree run\'s record path', { skip: IS_ROOT && 'chmod does not bind root' }, () => {
  const w = linkedWorktree()
  try {
    const started = step0(w.worktree, ['run', 'start', '--change', w.change], { env: w.env })
    file(w.worktree, '.claude/ship/classified.json', CLASSIFIED)
    const batch = step0(w.worktree, started.then.argv, { env: w.env })
    const { runId } = manifestOf(w.worktree)
    const dir = join(w.main, '.claude', 'ship', 'runs')
    const trajectory = join(dir, `${runId}.jsonl`)
    chmodSync(trajectory, 0o444)
    chmodSync(dir, 0o555)
    let halted
    try {
      halted = step0(w.worktree, batch.then.argv, {
        results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id))),
        env: w.env
      })
    } finally {
      chmodSync(dir, 0o755)
      chmodSync(trajectory, 0o644)
    }
    assert.equal(halted.action, 'halt')
    assert.match(halted.reason, /^trajectory append failed: /)
    const tasks = readFileSync(join(w.worktree, `openspec/changes/${w.change}/tasks.md`), 'utf8')
    assert.doesNotMatch(tasks, /- \[x\]/, 'nothing is ticked on a run nobody can reconstruct')
    assert.equal(existsSync(join(w.worktree, '.claude', 'ship', 'runs')), false, 'and it did not fall back to the root')
  } finally {
    cleanup(w.tmp)
  }
})

test('a learning directory the main checkout cannot create only reports, and the close exits 0', () => {
  const w = linkedWorktree()
  try {
    // A file where the directory must go: the mkdir fails whatever the uid.
    writeFileSync(join(w.main, '.claude', 'learning'), 'not a directory\n')
    let step = step0(w.worktree, ['run', 'start', '--change', w.change], { env: w.env })
    file(w.worktree, '.claude/ship/classified.json', CLASSIFIED)
    step = step0(w.worktree, step.then.argv, { env: w.env })
    step = step0(w.worktree, step.then.argv, {
      results: step.spawns.map((_, i) => laneOk(step.lanes[i].map(t => t.id))),
      env: w.env
    })
    assert.equal(step.action, 'verify-final')
    step = step0(w.worktree, step.then.argv, { env: w.env })
    assert.equal(step.action, 'commit')
    const closed = cli(w.worktree, step.then.argv, { results: [{ ok: true, sha: 'abc1234' }], env: w.env })
    assert.equal(closed.code, 0, `losing the outcome line must not fail the run\n${closed.stderr}`)
    assert.equal(closed.step.action, 'complete')
    assert.match(closed.stderr, /outcome not recorded/)
    const { runId } = manifestOf(w.worktree)
    assert.ok(eventsAt(w.main, runId).some(e => e.type === 'run-complete'), 'the trajectory is untouched by it')
  } finally {
    cleanup(w.tmp)
  }
})

test('six processes appending outcome lines into one home at once leave every line intact', async () => {
  const home = mkdtempSync(join(tmpdir(), 'interlock-home-'))
  try {
    const WORKERS = 6
    const PER = 40
    const url = pathToFileURL(join(ROOT, 'lib', 'outcomes.mjs')).href
    // Every worker spins to one shared instant, so the appends overlap rather
    // than queue behind each process's start-up.
    const startAt = Date.now() + 750
    const script =
      `import { appendOutcome } from ${JSON.stringify(url)}\n` +
      'const [home, worker, per, at] = process.argv.slice(1)\n' +
      'while (Date.now() < Number(at)) {}\n' +
      'let failed = 0\n' +
      'for (let i = 0; i < Number(per); i++) {\n' +
      "  if (!appendOutcome(home, { change: `w${worker}-${i}`, mode: 'checkpoint' }).written) failed++\n" +
      '}\n' +
      'process.exit(failed ? 1 : 0)\n'
    const exits = await Promise.all(
      Array.from({ length: WORKERS }, (_, k) =>
        new Promise((resolve, reject) => {
          const child = spawn(
            process.execPath,
            ['--input-type=module', '-e', script, home, String(k), String(PER), String(startAt)],
            { stdio: ['ignore', 'ignore', 'pipe'] }
          )
          let stderr = ''
          child.stderr.on('data', chunk => (stderr += chunk))
          child.on('error', reject)
          child.on('exit', code => resolve({ code, stderr }))
        })
      )
    )
    for (const { code, stderr } of exits) assert.equal(code, 0, stderr)

    const text = readFileSync(join(home, '.claude', 'learning', 'outcomes.jsonl'), 'utf8')
    assert.ok(text.endsWith('\n'), 'no torn final line')
    const lines = text.split('\n').filter(Boolean)
    assert.equal(lines.length, WORKERS * PER)
    const changes = new Set(lines.map(line => JSON.parse(line).change))
    for (let k = 0; k < WORKERS; k++) {
      for (let i = 0; i < PER; i++) assert.ok(changes.has(`w${k}-${i}`), `w${k}-${i} is missing`)
    }
  } finally {
    cleanup(home)
  }
})

// Written verbatim as the trajectory writer wrote it before `agent-result`,
// `surface`, `stateHome`, `cwd` and the six counts existed — the fixture
// `test/spine/run-log.test.mjs` pins in full. This is the binary's view of it.
const PRE_CHANGE_TRAJECTORY = [
  '{"schema":"interlock.ship-run/1","ts":"2026-09-01T10:00:00.000Z","runId":"run-pre","change":"add-widget","seq":1,"type":"run-start","mode":"continue","strict":false,"sessionId":"sess-1"}',
  '{"schema":"interlock.ship-run/1","ts":"2026-09-01T10:00:01.000Z","runId":"run-pre","change":"add-widget","seq":2,"type":"wave-action","action":"run-batch","wave":"1","waveIndex":0,"batchIndex":0,"phase":"implement","source":"next"}',
  '{"schema":"interlock.ship-run/1","ts":"2026-09-01T10:00:02.000Z","runId":"run-pre","change":"add-widget","seq":3,"type":"cli-exit","command":"wave-state next","exitCode":0,"durationMs":3}',
  '{"schema":"interlock.ship-run/1","ts":"2026-09-01T10:00:03.000Z","runId":"run-pre","change":"add-widget","seq":4,"type":"agent-spawn","label":"1.1","model":"sonnet","kind":"implementer","taskId":"1.1"}',
  '{"schema":"interlock.ship-run/1","ts":"2026-09-01T10:00:04.000Z","runId":"run-pre","change":"add-widget","seq":5,"type":"verify-judgement","context":"final","halt":false,"reason":"green","unitStatus":"green","spill":[]}',
  '{"schema":"interlock.ship-run/1","ts":"2026-09-01T10:00:05.000Z","runId":"run-pre","change":"add-widget","seq":6,"type":"cli-exit","command":"verify judge","exitCode":0,"durationMs":null}',
  '{"schema":"interlock.ship-run/1","ts":"2026-09-01T10:00:06.000Z","runId":"run-pre","change":"add-widget","seq":7,"type":"run-receipt","host":{"id":"claude","billing":"x","hooks":true,"usage":true,"cacheAccounting":false,"effort":"flag"},"waves":[{"wave":"1","ok":1,"failed":0,"notAttempted":0}],"planReused":null,"planStatus":null,"planReason":null,"planFingerprint":null,"reviewRaised":null,"reviewSurviving":null,"reviewBlockers":null,"reviewWarnings":null,"remediationRounds":null,"skippedVerifications":null,"capExhaustedVerifications":null,"unresolvedErrors":null,"leftoverTaskIds":[],"spend":[{"wave":"1","outputTokens":10,"cacheReadInputTokens":null,"cacheCreationInputTokens":null}],"outputTokens":12,"cacheReadInputTokens":null,"cacheCreationInputTokens":null,"halted":false,"haltReason":null,"committed":true,"commit":"abc1234","touchedPaths":["a.mjs"],"touchedPathsTruncated":false,"touchedPathsReason":null,"predictedPaths":["a.mjs"],"predictedPathsTruncated":false,"predictedPathsComplete":true,"predictedPathsReason":null,"degradations":[]}',
  '{"schema":"interlock.ship-run/1","ts":"2026-09-01T10:00:07.000Z","runId":"run-pre","change":"add-widget","seq":8,"type":"run-complete","leftoverTaskIds":[]}'
]

test('a pre-change trajectory still lists, checks and renders through the binary', () => {
  const { root } = repo()
  try {
    file(root, '.claude/ship/runs/run-pre.jsonl', PRE_CHANGE_TRAJECTORY.join('\n') + '\n')
    const check = cli(root, ['run-log', 'check', '--run-id', 'run-pre'])
    assert.equal(check.code, 0)
    assert.deepEqual(check.step, { ok: true, runId: 'run-pre', problems: [], events: 8 })

    const list = cli(root, ['run-log', 'list'], { json: false })
    assert.equal(list.code, 0)
    assert.equal(list.stdout, 'run-pre\tchange=add-widget\tcomplete\tcommit=abc1234\tevents=8\n')

    const show = cli(root, ['run-log', 'show', 'run-pre'], { json: false })
    assert.equal(show.code, 0)
    assert.match(show.stdout, /^RUN LOG — 8 event\(s\)\n/)
    assert.match(show.stdout, /#1\trun-start\tmode="continue" strict=false sessionId="sess-1"\n/)
    assert.doesNotMatch(show.stdout, /agent-result|surface|stateHome|cwd=/, 'no absent field is rendered as if recorded')
  } finally {
    cleanup(root)
  }
})

// ============================================================================
// The banners a second reader displays (draw-the-ship-run-live, ship/run-program)
//
// The ship meter reads every step off the ping's Bash result and toasts the
// `banners` it carries; it recognises no banner by its wording. So a banner the
// CLI raised must reach a step as a field, never only the close summary's prose,
// and the close's JSON record must carry its banners beside its summary.
// ============================================================================

test('run start in a root with no graph carries the GRAPH UNAVAILABLE text on the step', () => {
  const { root, change } = repo()
  try {
    file(root, PROFILE_PATH, profileNaming('root'))
    const started = step0(root, ['run', 'start', '--change', change])
    assert.ok(Array.isArray(started.banners) && started.banners.includes(NO_GRAPH_LINE), JSON.stringify(started.banners))
  } finally {
    cleanup(root)
  }
})

test('a banner raised from host records at record-batch rides the step that call returns', () => {
  const { root, change } = repo('add-thing', { tasks: FOUR_TASKS })
  try {
    const batch = startWithHost(root, change, 'claude', RUNNER_CAPS, [], FOUR_LANES)
    const records = [
      hostRecord('1.1', { subtype: 'error_max_turns', isError: true, terminalReason: 'max_turns', exitCode: 1 }),
      hostRecord('1.2'),
      hostRecord('1.3'),
      hostRecord('1.4')
    ]
    const results = batch.lanes.map(lane => (lane[0].id === '1.1' ? null : laneResult(lane)))
    const recorded = step0(root, batch.then.argv, { results, hostRecords: records })
    assert.ok(manifestOf(root).banners.includes('LANE STOPPED BY HOST: 1.1 error_max_turns'))
    assert.ok(
      (recorded.banners || []).includes('LANE STOPPED BY HOST: 1.1 error_max_turns'),
      `the banner reached the summary only: step banners ${JSON.stringify(recorded.banners)}`
    )
  } finally {
    cleanup(root)
  }
})

test('a step that raised nothing carries no banner it did not raise', () => {
  const { root, change } = repo('add-thing', { tasks: FOUR_TASKS })
  try {
    const batch = startWithHost(root, change, 'claude', RUNNER_CAPS, [], FOUR_LANES)
    const records = batch.spawns.map(s => hostRecord(s.label))
    const recorded = step0(root, batch.then.argv, { results: batch.lanes.map(laneResult), hostRecords: records })
    assert.ok(!anyStartsWith(recorded.banners, 'GRAPH UNAVAILABLE'), 'the start step\'s banner is not raised again')
    assert.ok(!anyStartsWith(recorded.banners, 'LANE STOPPED'), JSON.stringify(recorded.banners))
  } finally {
    cleanup(root)
  }
})

/** The per-run identity rows of a close summary (run id, slug, cwd, state home), which differ between two runs and nothing else does. */
const IDENTITY_ROW = /^\s*(run|project|cwd|state home): .*$/gm
const withoutIdentity = text => text.replace(IDENTITY_ROW, '<identity>')

test('run close --json carries every banner the summary lists, in its order, and the same summary bytes', () => {
  // Two independent, identical lean runs: one closes with --json, one without.
  // A copied root would share the first run's state home and trajectory.
  const a = repo()
  const b = repo()
  try {
    toTail(a.root, a.change, [])
    toTail(b.root, b.change, [])
    const closed = run(a.root, ['run', 'close']).step
    const plain = cli(b.root, ['run', 'close'], { json: false })
    assert.equal(plain.code, 0, `${plain.stdout}\n${plain.stderr}`)
    assert.ok(Array.isArray(closed.banners), 'the close record has no banners array')
    assert.ok(closed.banners.includes(NO_GRAPH_LINE), JSON.stringify(closed.banners))
    const at = closed.banners.map(banner => closed.summary.indexOf(banner))
    assert.ok(at.every(i => i >= 0), `a banner the record carries is not in the summary: ${JSON.stringify(closed.banners)}`)
    assert.deepEqual(at, [...at].sort((x, y) => x - y), 'the record\'s banners are not in the summary\'s order')
    assert.equal(withoutIdentity(closed.summary + '\n'), withoutIdentity(plain.stdout), 'the --json summary differs from the bytes run close prints')
  } finally {
    cleanup(a.root)
    cleanup(b.root)
  }
})

test('run close --halt --json carries action halt, exit 1 and its banners', () => {
  const { root, change } = repo()
  try {
    toTail(root, change, [])
    const closed = run(root, ['run', 'close', '--halt', 'unresolved blockers'], { expectExit: 1 }).step
    assert.equal(closed.action, 'halt')
    assert.equal(closed.exitCode, 1)
    assert.ok(Array.isArray(closed.banners) && closed.banners.includes(NO_GRAPH_LINE), JSON.stringify(closed.banners))
  } finally {
    cleanup(root)
  }
})

test('a clean close carries an empty banners array, present and not absent', () => {
  const { root, change } = repo()
  try {
    file(root, PROFILE_PATH, profileNaming('root'))
    file(root, GRAPH_PATH, { nodes: [], edges: [] })
    toTail(root, change, [])
    const closed = run(root, ['run', 'close']).step
    assert.ok(Array.isArray(closed.banners), 'banners is absent')
    assert.deepEqual(closed.banners, [], `a clean run raised: ${JSON.stringify(closed.banners)}`)
  } finally {
    cleanup(root)
  }
})

// --- judge against the base and the living specs (judge-against-base-and-living-specs) ---
//
// Two inputs a review used to read from the working tree are now read from the
// commit the run started on: the enforced `REVIEW.md` path lists (a change must
// not be able to edit the copy that is applied to it) and the living
// requirements the `domain` dimension judges against. The prose a reviewer is
// handed stays the working tree's, because prose is advice and cannot relax the
// gate. Everything below drives the real CLI against a real git history, so a
// "start commit" is a commit, not a stub.

const LIVING_SPEC_PATH = 'openspec/specs/docs/guide/spec.md'
const REQ_ALPHA = 'The guide SHALL name every command'
const REQ_BETA = 'The guide SHALL NOT promise unreleased behaviour'
const ALPHA_COMMITTED = 'ALPHA-COMMITTED'
const ALPHA_EDITED = 'ALPHA-EDITED'
const BETA_IN_FORCE = 'BETA-IN-FORCE'

/** A living spec with two requirements; the marker lets a test tell which copy a briefing quoted. */
const livingSpec = (marker = ALPHA_COMMITTED, extra = '') => `# docs/guide Specification

## Purpose

Keeps the guide honest about the commands it documents.

## Requirements

### Requirement: ${REQ_ALPHA}

The guide SHALL name every command it documents. ${marker}

#### Scenario: Happy path — a command is named

- **GIVEN** a documented command
- **WHEN** the guide is read
- **THEN** the command is named

### Requirement: ${REQ_BETA}

The guide SHALL NOT describe behaviour that has not shipped. ${BETA_IN_FORCE}

#### Scenario: Failure — an unreleased flag is not described

- **GIVEN** a flag that has not shipped
- **WHEN** the guide is read
- **THEN** the flag is not described
${extra}`

/** A delta spec modifying ALPHA under a heading that differs from the living one only in internal whitespace. */
const DELTA_SPEC = `## MODIFIED Requirements

### Requirement: The guide  SHALL name   every command

The guide SHALL name every command it documents, and say where each is run.

#### Scenario: Happy path — a command is named with its location

- **GIVEN** a documented command
- **WHEN** the guide is read
- **THEN** the command and where it is run are named
`

/** A graph whose reliable edges link the living spec to each given file. */
const graphLinking = (...files) => ({
  graph: { built_at: '2026-10-12T00:00:00Z' },
  nodes: [],
  links: files.map(f => ({
    relation: 'implements_spec',
    weight: 1,
    source: LIVING_SPEC_PATH,
    source_file: LIVING_SPEC_PATH,
    target: `file:${f}`
  }))
})

const commitAll = (root, message) => {
  execFileSync('git', ['add', '-A'], { cwd: root })
  execFileSync('git', ['commit', '-qm', message], { cwd: root })
}
const headOf = root => execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim()
const bannersWith = (root, prefix) => manifestOf(root).banners.filter(b => String(b).startsWith(prefix))
const briefingOf = (root, step) => readFileSync(join(root, step.spawns[0].promptPath), 'utf8')

/**
 * A repo whose history already holds the inputs the review reads from the start
 * commit. `graph` is `true` (links README.md), an object (used as written) or
 * `false`; `declared` adds a delta spec for the living capability.
 */
function domainRepo({ graph = true, declared = false, reviewMd = null } = {}) {
  const r = repo()
  file(r.root, LIVING_SPEC_PATH, livingSpec())
  if (graph) file(r.root, GRAPH_PATH, graph === true ? graphLinking('README.md') : graph)
  if (declared) file(r.root, `openspec/changes/${r.change}/specs/docs/guide/spec.md`, DELTA_SPEC)
  if (reviewMd !== null) file(r.root, 'REVIEW.md', reviewMd)
  commitAll(r.root, 'fixtures')
  return r
}

/** Like `toTail`, but lets a test rewrite the manifest between `run start` and the review step. */
function toReview(root, change, flags, over) {
  const batch = toFirstBatch(root, change, flags)
  if (over) setManifest(root, over)
  writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
  return run(root, [...batch.then.argv], {
    results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
  }).step
}

/** Write the first review's answers, every finding citing the given requirement. */
function writeCitedReview(root, shape, requirement) {
  const { findings, verdicts } = reviewFiles(shape)
  for (const group of findings) for (const f of group.findings) if (requirement) f.requirement = requirement
  writeFanoutFiles(root, findings, verdicts)
}

/** One reviewer's briefing off a review step, by dimension. */
function reviewerBriefing(root, step, dimension) {
  const spawn = step.spawns.find(sp => sp.label === `review-${dimension}`)
  assert.ok(spawn, `no review-${dimension} spawn among ${step.spawns.map(sp => sp.label).join(', ')}`)
  return briefingOf(root, { spawns: [spawn] })
}

/** The marker is in the `domain` reviewer's briefing and in no other reviewer's. */
function assertUnderDomainOnly(root, step, marker) {
  assert.ok(reviewerBriefing(root, step, 'domain').includes(marker), `${marker} is not in the domain reviewer's briefing`)
  for (const spawn of step.spawns.filter(sp => sp.label !== 'review-domain')) {
    assert.ok(!briefingOf(root, { spawns: [spawn] }).includes(marker), `${marker} leaked into ${spawn.label}'s briefing`)
  }
}
// The published strict always-on set, `regression` included (spec: ship/run-program).
const ALWAYS_ON = [...REVIEW_DEPTH.strict.dimensions]

// --- run start pins the commit ----------------------------------------------

test('run start records the commit the run started on, and a later commit does not move it', () => {
  const { root, change } = repo()
  try {
    const head = headOf(root)
    const batch = toFirstBatch(root, change, ['--review'])
    assert.match(manifestOf(root).startSha, /^[0-9a-f]{40}$/)
    assert.equal(manifestOf(root).startSha, head)

    execFileSync('git', ['commit', '-q', '--allow-empty', '-m', 'later'], { cwd: root })
    assert.notEqual(headOf(root), head)
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
    run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    })
    assert.equal(manifestOf(root).startSha, head, 'the pinned base is the commit the run started on, not the current head')
  } finally {
    cleanup(root)
  }
})

// --- the enforced lists come from the start commit ---------------------------

test('a working copy that adds an exclusion is not applied, and the run says so through the close', () => {
  const { root, change } = domainRepo({ graph: false, reviewMd: '# Review policy\n\n## Do Not Report\n\n- dist/\n' })
  try {
    const sha = headOf(root)
    const review = toReview(root, change, ['--review'])
    // The change edits its own policy so that the file it touched is out of review.
    file(root, 'REVIEW.md', '# Review policy\n\n## Do Not Report\n\n- dist/\n- README.md\n')

    writeFanout(root, { blockers: 1 })
    const next = finishReview(root, review).step
    assert.equal(next.action, 'remediate', 'the blocker survives: the start commit excluded only dist/')
    assert.equal(manifestOf(root).review.counts.blockers, 1)

    const banners = bannersWith(root, 'POLICY DIFFERS FROM BASE')
    assert.equal(banners.length, 1, JSON.stringify(manifestOf(root).banners))
    assert.match(banners[0], /REVIEW\.md/)
    assert.ok(banners[0].includes(sha.slice(0, 7)), `the banner must name the start commit: ${banners[0]}`)
    assert.ok(next.banners.includes(banners[0]), 'the step carries the banner too')

    const closed = run(root, ['run', 'close', '--halt', 'blocker left'], { expectExit: 1 }).step
    assert.ok(closed.summary.includes(banners[0]), 'the banner is in the close summary')
    assert.ok(closed.banners.includes(banners[0]), 'and in the close record')
  } finally {
    cleanup(root)
  }
})

test('a working copy that drops an exclusion does not lift it', () => {
  const { root, change } = domainRepo({ graph: false, reviewMd: '# Review policy\n\n## Do Not Report\n\n- README.md\n' })
  try {
    const sha = headOf(root)
    const review = toReview(root, change, ['--review'])
    rmSync(join(root, 'REVIEW.md'))

    writeFanout(root, { blockers: 1 })
    const next = finishReview(root, review).step
    assert.equal(next.action, 'verify-final', 'the start commit excluded README.md, so the finding on it is dropped')
    const banners = bannersWith(root, 'POLICY DIFFERS FROM BASE')
    assert.equal(banners.length, 1, JSON.stringify(manifestOf(root).banners))
    assert.ok(banners[0].includes(sha.slice(0, 7)))
  } finally {
    cleanup(root)
  }
})

test('an unchanged policy applies the start commit\'s exclusions and raises nothing', () => {
  const policy = '# Review policy\n\n## Do Not Report\n\n- README.md\n'
  for (const [label, working] of [
    ['identical', policy],
    ['line endings only', policy.replace(/\n/g, '\r\n')]
  ]) {
    const { root, change } = domainRepo({ graph: false, reviewMd: policy })
    try {
      const review = toReview(root, change, ['--review'])
      file(root, 'REVIEW.md', working)
      writeFanout(root, { blockers: 1 })
      const next = finishReview(root, review).step
      assert.equal(next.action, 'verify-final', `${label}: the exclusion is applied`)
      assert.deepEqual(bannersWith(root, 'POLICY DIFFERS FROM BASE'), [], `${label}: nothing differs`)
    } finally {
      cleanup(root)
    }
  }
})

test('uncommitted prose is still inlined while the start commit\'s lists are applied', () => {
  const { root, change } = repo()
  try {
    // Untracked, so absent at the start commit: it declares no lists there.
    file(
      root,
      'REVIEW.md',
      '# Review policy\n\n## What "Important" means\n\nIn this repo, a naming nit is a suggestion.\n\n## Do Not Report\n\n- README.md\n'
    )
    const review = toReview(root, change, ['--review'])
    for (const spawn of review.spawns) {
      assert.match(briefingOf(root, { spawns: [spawn] }), /In this repo, a naming nit is a suggestion\./, `${spawn.label}: prose comes from the working tree`)
    }

    writeFanout(root, { blockers: 1 })
    const next = finishReview(root, review).step
    assert.equal(next.action, 'remediate', 'the working copy\'s exclusion is not applied: the start commit has no REVIEW.md')
    assert.equal(bannersWith(root, 'POLICY DIFFERS FROM BASE').length, 1, JSON.stringify(manifestOf(root).banners))
    assert.deepEqual(bannersWith(root, 'REVIEW BASE NOT PINNED'), [], 'a pinned run is not unpinned')
  } finally {
    cleanup(root)
  }
})

// --- no start commit ---------------------------------------------------------

test('a run with no start commit reads the working tree and raises REVIEW BASE NOT PINNED exactly once', () => {
  // null is a repository with no commit to record; absent is a manifest written
  // before this change. Both must read the same way.
  for (const startSha of [null, undefined]) {
    const { root, change } = repo()
    try {
      file(root, 'REVIEW.md', '# Review policy\n\n## Do Not Report\n\n- docs/\n')
      const review = toReview(root, change, ['--review'], { startSha })
      const afterStep = bannersWith(root, 'REVIEW BASE NOT PINNED')
      assert.equal(afterStep.length, 1, `${startSha}: raised when the review step is emitted: ${JSON.stringify(manifestOf(root).banners)}`)
      assert.match(afterStep[0], /REVIEW\.md/, 'names the lists it will read unpinned')
      assert.doesNotMatch(afterStep[0], /living requirements/i, 'domain does not run here, so it reads none')
      assert.ok(review.banners.includes(afterStep[0]), 'the review step carries it')

      writeFanout(root, { blockers: 1 })
      const round1 = finishReview(root, review).step
      assert.equal(round1.action, 'remediate')
      assert.equal(bannersWith(root, 'REVIEW BASE NOT PINNED').length, 1, 'adjudication does not raise it again')

      writeReview(root, { blockers: 1 })
      run(root, [...round1.then.argv], { results: [{ ok: true }] })
      assert.equal(bannersWith(root, 'REVIEW BASE NOT PINNED').length, 1, 'nor does a remediation round')
      assert.deepEqual(bannersWith(root, 'POLICY DIFFERS FROM BASE'), [], 'with no base there is nothing to differ from')

      const closed = run(root, ['run', 'close', '--halt', 'blocker left'], { expectExit: 1 }).step
      assert.ok(closed.summary.includes(afterStep[0]), 'the banner is in the close summary')
      assert.ok(closed.banners.includes(afterStep[0]))
    } finally {
      cleanup(root)
    }
  }
})

test('a run with no start commit applies the working copy\'s lists', () => {
  const { root, change } = repo()
  try {
    file(root, 'REVIEW.md', '# Review policy\n\n## Do Not Report\n\n- README.md\n')
    const review = toReview(root, change, ['--review'], { startSha: null })
    writeFanout(root, { blockers: 1 })
    const next = finishReview(root, review).step
    assert.equal(next.action, 'verify-final', 'both the prose and the lists come from the working tree, and the banner says so')
  } finally {
    cleanup(root)
  }
})

test('REVIEW BASE NOT PINNED names the living requirements when the domain dimension runs', () => {
  const { root, change } = domainRepo()
  try {
    toReview(root, change, ['--review'], { startSha: null })
    const banners = bannersWith(root, 'REVIEW BASE NOT PINNED')
    assert.equal(banners.length, 1, JSON.stringify(manifestOf(root).banners))
    assert.match(banners[0], /REVIEW\.md/)
    assert.match(banners[0], /living requirements/i)
    assert.equal(manifestOf(root).reviewDimensions.domain.ref, null, 'the record says the text came from the working tree')
  } finally {
    cleanup(root)
  }
})

// --- the domain dimension ----------------------------------------------------

test('a graph linking a changed file to a living spec selects domain, records it, and delivers the text only to the domain reviewer', () => {
  const { root, change } = domainRepo()
  try {
    const sha = headOf(root)
    const review = toReview(root, change, ['--review'])
    const dims = manifestOf(root).reviewDimensions

    assert.deepEqual(dims.selected.slice(0, ALWAYS_ON.length + 1), [...ALWAYS_ON, 'domain'], 'domain follows the always-on set')
    assert.match(dims.reasons.domain, /docs\/guide/)
    assert.match(dims.reasons.domain, /README\.md/)
    assert.deepEqual(dims.domain.capabilities, [{ capability: 'docs/guide', via: 'linked', files: ['README.md'], count: 1 }])
    assert.equal(dims.domain.ref, sha, 'read from the start commit')
    assert.ok(!(dims.skipped || []).some(d => d.name === 'domain'))
    assert.equal(dims.notSelected, undefined, 'it was selected')
    assert.deepEqual(bannersWith(root, 'DOMAIN REVIEW'), [])
    assert.deepEqual(bannersWith(root, 'REVIEW BASE NOT PINNED'), [])

    assertUnderDomainOnly(root, review, ALPHA_COMMITTED)
    assertUnderDomainOnly(root, review, BETA_IN_FORCE)
    const briefing = reviewerBriefing(root, review, 'domain')
    assert.ok(briefing.includes(REQ_ALPHA) && briefing.includes(REQ_BETA), 'whole requirements, with their headings')
  } finally {
    cleanup(root)
  }
})

test('the living requirements are read from the start commit, not the edited working copy', () => {
  const { root, change } = domainRepo()
  try {
    // Edited after the run started: a change must not be able to rewrite the
    // requirement it is judged against.
    const batch = toFirstBatch(root, change, ['--review'])
    file(root, LIVING_SPEC_PATH, livingSpec(ALPHA_EDITED))
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
    const review = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    const briefing = reviewerBriefing(root, review, 'domain')
    assert.ok(briefing.includes(ALPHA_COMMITTED), 'the committed requirement is quoted')
    assert.ok(!briefing.includes(ALPHA_EDITED), 'the edited one is not')
  } finally {
    cleanup(root)
  }
})

test('with no start commit the living requirements come from the working tree, and the record says so', () => {
  const { root, change } = domainRepo()
  try {
    const batch = toFirstBatch(root, change, ['--review'])
    setManifest(root, { startSha: null })
    file(root, LIVING_SPEC_PATH, livingSpec(ALPHA_EDITED))
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
    const review = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    const briefing = reviewerBriefing(root, review, 'domain')
    assert.ok(briefing.includes(ALPHA_EDITED))
    assert.ok(!briefing.includes(ALPHA_COMMITTED))
    assert.equal(manifestOf(root).reviewDimensions.domain.ref, null)
  } finally {
    cleanup(root)
  }
})

test('no graph and a declared capability is partial: domain runs, the banner says the files were not mapped, and the superseded requirement is left out', () => {
  const { root, change } = domainRepo({ graph: false, declared: true })
  try {
    const review = toReview(root, change, ['--review'])
    const dims = manifestOf(root).reviewDimensions
    assert.ok(dims.selected.includes('domain'))
    assert.equal(dims.domain.capabilities.length, 1)
    assert.equal(dims.domain.capabilities[0].capability, 'docs/guide')
    assert.equal(dims.domain.capabilities[0].via, 'declared')
    assert.ok(!(dims.skipped || []).some(d => d.name === 'domain'), 'partial is not skipped')

    const banners = bannersWith(root, 'DOMAIN REVIEW PARTIAL')
    assert.equal(banners.length, 1, JSON.stringify(manifestOf(root).banners))
    assert.match(banners[0], /not mapped/)
    assert.deepEqual(bannersWith(root, 'DOMAIN REVIEW SKIPPED'), [])
    assert.ok(review.banners.includes(banners[0]))

    // The delta modifies ALPHA under a whitespace-different heading: it is
    // superseded, BETA stays in force, and the change's own heading is listed.
    assert.ok(JSON.stringify(dims.domain.superseded).includes(REQ_ALPHA), JSON.stringify(dims.domain.superseded))
    assert.match(JSON.stringify(dims.domain.specifiedByChange).replace(/\s+/g, ' '), /SHALL name every command/)
    const briefing = reviewerBriefing(root, review, 'domain')
    assert.ok(!briefing.includes(ALPHA_COMMITTED), 'a requirement the change modifies is not quoted as in force')
    assert.ok(briefing.includes(BETA_IN_FORCE))

    writeFanout(root, { dismissed: 1 })
    finishReview(root, review)
    const closed = run(root, ['run', 'close'], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.ok(closed.summary.includes(banners[0]), 'the banner is in the close summary')
    assert.ok(closed.banners.includes(banners[0]))
  } finally {
    cleanup(root)
  }
})

test('no graph and nothing declared skips domain out loud', () => {
  const { root, change } = domainRepo({ graph: false })
  try {
    const review = toReview(root, change, ['--review'])
    const dims = manifestOf(root).reviewDimensions
    assert.deepEqual(dims.selected, ALWAYS_ON, 'domain did not run')
    assert.equal(dims.skipped.length, 1)
    assert.equal(dims.skipped[0].name, 'domain')
    assert.match(dims.skipped[0].reason, /no graph/i)
    assert.equal(dims.domain, undefined, 'no capability was selected')

    const banners = bannersWith(root, 'DOMAIN REVIEW SKIPPED')
    assert.equal(banners.length, 1, JSON.stringify(manifestOf(root).banners))
    assert.match(banners[0], /no graph/i)
    assert.deepEqual(bannersWith(root, 'DOMAIN REVIEW PARTIAL'), [])
    assert.ok(!review.spawns.some(sp => sp.label === 'review-domain'), 'no domain reviewer was dispatched')

    writeFanout(root, { dismissed: 1 })
    finishReview(root, review)
    const closed = run(root, ['run', 'close'], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.ok(closed.summary.includes(banners[0]), 'the banner is in the close summary')
    assert.ok(closed.banners.includes(banners[0]))
  } finally {
    cleanup(root)
  }
})

test('a living-spec scan that cannot read the start commit raises DOMAIN CITATIONS UNREAD; one that can raises nothing', () => {
  // The graph holds no file node, so a changed source file is ungraphed and the
  // run reads every living spec at the start commit for a citation of it.
  const unread = domainRepo()
  try {
    file(unread.root, 'lib/ungraphed.mjs', 'export {}\n')
    toReview(unread.root, unread.change, ['--review'], { startSha: 'f'.repeat(40) })
    const banners = bannersWith(unread.root, 'DOMAIN CITATIONS UNREAD')
    assert.equal(banners.length, 1, JSON.stringify(manifestOf(unread.root).banners))
    assert.match(banners[0], /could not be listed .*matched only against the living specs that were read/)
  } finally {
    cleanup(unread.root)
  }
  const read = domainRepo()
  try {
    file(read.root, 'lib/ungraphed.mjs', 'export {}\n')
    toReview(read.root, read.change, ['--review'])
    assert.deepEqual(bannersWith(read.root, 'DOMAIN CITATIONS UNREAD'), [])
  } finally {
    cleanup(read.root)
  }
})

test('a graph that links none of the changed paths records why, and raises nothing', () => {
  const { root, change } = domainRepo({ graph: graphLinking('lib/elsewhere.mjs') })
  try {
    toReview(root, change, ['--review'])
    const dims = manifestOf(root).reviewDimensions
    assert.deepEqual(dims.selected, ALWAYS_ON)
    assert.equal(typeof dims.notSelected.reason, 'string')
    assert.match(dims.notSelected.reason, /reliable edge/i)
    assert.ok(dims.notSelected.unlinkedPaths.includes('README.md'), JSON.stringify(dims.notSelected))
    assert.ok(!(dims.skipped || []).some(d => d.name === 'domain'), 'not selected is not skipped')
    assert.deepEqual(bannersWith(root, 'DOMAIN REVIEW'), [], 'an unlinked file is a gap spec coverage measures, not a degraded review')
  } finally {
    cleanup(root)
  }
})

// --- remediation re-review ----------------------------------------------------

test('a remediation re-review of domain carries the same text from the same base', () => {
  const { root, change } = domainRepo()
  try {
    const review = toReview(root, change, ['--review'])
    const ref = manifestOf(root).reviewDimensions.domain.ref
    file(root, LIVING_SPEC_PATH, livingSpec(ALPHA_EDITED))

    writeCitedReview(root, { blockers: 1, dimension: 'domain' }, `${LIVING_SPEC_PATH}#${REQ_ALPHA}`)
    const round1 = finishReview(root, review).step
    assert.equal(round1.action, 'remediate')
    assert.deepEqual(round1.spawns.length, 1)

    const prompt = briefingOf(root, round1)
    assert.ok(prompt.includes(ALPHA_COMMITTED) && prompt.includes(BETA_IN_FORCE), 'the same capabilities\' text')
    assert.ok(!prompt.includes(ALPHA_EDITED), 'from the same base, not the edited copy')
    assert.equal(manifestOf(root).reviewDimensions.domain.ref, ref, 'the recorded base is unchanged')
  } finally {
    cleanup(root)
  }
})

test('a remediation re-review of another dimension carries no domain text', () => {
  const { root, change } = domainRepo()
  try {
    const review = toReview(root, change, ['--review'])
    writeFanout(root, { blockers: 1, dimension: 'language' })
    const round1 = finishReview(root, review).step
    assert.equal(round1.action, 'remediate')
    const prompt = briefingOf(root, round1)
    assert.ok(!prompt.includes(ALPHA_COMMITTED) && !prompt.includes(BETA_IN_FORCE))
  } finally {
    cleanup(root)
  }
})

// --- requirement citations ----------------------------------------------------

test('adjudication checks a citation against the start commit\'s spec, reports a failure, and still adjudicates the finding', () => {
  const { root, change } = domainRepo()
  try {
    const review = toReview(root, change, ['--review'])
    // A requirement that exists only in the working copy: it names no heading at the start commit.
    const NEW_HEADING = 'The guide SHALL list its commands alphabetically'
    file(root, LIVING_SPEC_PATH, livingSpec(ALPHA_COMMITTED, `\n### Requirement: ${NEW_HEADING}\n\nThe guide SHALL list its commands alphabetically.\n\n#### Scenario: Happy path — sorted\n\n- **GIVEN** a guide\n- **WHEN** read\n- **THEN** sorted\n`))

    const { findings, verdicts } = reviewFiles({ blockers: 2, dimension: 'domain' })
    const [first, second] = findings[0].findings
    first.requirement = `${LIVING_SPEC_PATH}#${NEW_HEADING}`
    second.requirement = `${LIVING_SPEC_PATH}#${REQ_ALPHA}`
    writeFanoutFiles(root, findings, verdicts)

    const next = finishReview(root, review).step
    assert.equal(next.action, 'remediate')
    assert.equal(manifestOf(root).review.counts.blockers, 2, 'both findings are adjudicated as without their citation')

    const reviewed = JSON.parse(readFileSync(join(root, '.claude/ship/review.json'), 'utf8'))
    const reported = reviewed.anomalies.requirementCitations
    assert.equal(reported.length, 1, JSON.stringify(reported))
    assert.equal(reported[0].dimension, 'domain')
    assert.equal(reported[0].title, first.title)
    assert.equal(reported[0].requirement, first.requirement)
    assert.match(reported[0].problem, /no requirement/i)
  } finally {
    cleanup(root)
  }
})

// --- the close states the merge verdict (complete-and-record-the-merge-verdict) ---
//
// Everything below is RED until the change is implemented (tasks 2.7 and 2.8).
// It drives the real CLI against real git history wherever it can; the few
// in-process calls inject `ctx.deps` stubs exactly where the design says the
// run reaches the outside world (D1, D3, D17).
//
// Contracts these tests fix, where the design names the idea and not the key:
//
//   - `manifest.reviewDimensions.unavailable` — selected dimensions whose rubric
//     could not be read, recorded by the review step (D4).
//   - `review.json` carries `dimensions: { selected, ran, unavailable, completed,
//     skipped }`, rewritten by every adjudication (D4).
//   - `.claude/ship/verify-final.json` is the final verdict itself, with the
//     run's id beside it as a top-level `runId` (D3, D18).
//   - the handoff step carries the living entry count as `living`, beside
//     `scenarios`, and `null` when conformance is off (D5).
//   - `manifest.handoff` carries `requirementsChecked` and
//     `requirementsUnconfirmed`, absent and not zero when not reported (D5).
//   - `.claude/ship/merge-confidence.json` is the evidence file (D9).

const REVIEW_JSON = join('.claude', 'ship', 'review.json')
const VERIFY_FINAL_JSON = join('.claude', 'ship', 'verify-final.json')
const EVIDENCE_JSON = join('.claude', 'ship', 'merge-confidence.json')
const HEADLINE = /^MERGE CONFIDENCE (MERGE|HUMAN|BLOCK) — score \d+/m
const HAS_VERDICT = /MERGE CONFIDENCE (MERGE|HUMAN|BLOCK) — score/

const jsonAt = (root, rel) => JSON.parse(readFileSync(join(root, rel), 'utf8'))
const evidenceOf = root => jsonAt(root, EVIDENCE_JSON)
const signalOf = (assessed, id) => {
  const found = assessed.signals.find(s => s.id === id)
  assert.ok(found, `the assessment has no ${id} signal: ${assessed.signals.map(s => s.id).join(', ')}`)
  return found
}
const countOf = (text, needle) => text.split(needle).length - 1
const outcomeOf = root =>
  readFileSync(join(root, '.claude', 'learning', 'outcomes.jsonl'), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
    .pop()

/** A repo that ignores its own run state, as every real one does, so a real commit is just the work. */
function shippedRepo(name = 'add-thing') {
  const r = repo(name)
  file(r.root, '.gitignore', '.claude/\n')
  commitAll(r.root, 'ignore run state')
  return r
}

/** Commit what the run changed, for real, and return the commit's sha. */
function realCommit(root) {
  commitAll(root, 'ship: add the thing')
  return headOf(root)
}

/** The handoff result of a strict run that confirmed everything it was asked. */
const HANDOFF_OK = {
  ok: true,
  manualTestPlan: false,
  skipReason: 'backend only',
  scenariosChecked: 0,
  scenariosUnconfirmed: 0
}

/**
 * Write a first review whose every selected dimension answers, in its own file,
 * with a ledger citing what the run changed, so its proof holds (spec:
 * review/review-proof, the run's step).
 */
function writeLedgeredReview(root, shape) {
  const { findings, verdicts } = reviewFiles(shape)
  const changed = git(root, ['status', '--porcelain']).split('\n').map(l => l.slice(3).trim()).filter(Boolean)
  const checked = [...new Set(['README.md', ...changed])].map(p => ({ what: 'the changed file', at: `${p}:1` }))
  const answers = manifestOf(root).reviewDimensions.selected.map(dimension => ({
    dimension,
    findings: findings.find(f => f.dimension === dimension)?.findings || [],
    coverage: { checked, unread: [] }
  }))
  writeFanoutFiles(root, answers, verdicts)
}

/** Drive a strict run, clean review and all, to the commit step. */
function strictToCommit(root, change, handoff = HANDOFF_OK) {
  const review = toTail(root, change, ['--strict'])
  assert.equal(review.action, 'review')
  writeLedgeredReview(root, { dismissed: 1 })
  const verified = finishReview(root, review).step
  assert.equal(verified.action, 'verify-final')
  const handoffStep = run(root, [...verified.then.argv]).step
  assert.equal(handoffStep.action, 'handoff')
  const commit = run(root, [...handoffStep.then.argv], { results: [handoff] }).step
  assert.equal(commit.action, 'commit')
  return commit
}

/** Drive a lean run (no review, no handoff) to whatever follows final verification. */
function leanToCommit(root, change, flags = []) {
  const verified = toTail(root, change, flags)
  assert.equal(verified.action, 'verify-final')
  return run(root, [...verified.then.argv]).step
}

const closeAt = (root, sha, over = {}) => run(root, ['run', 'close'], { results: [{ ok: true, sha }], ...over })

/** `runClose` in this process, with the given `ctx.deps`, for the seams the CLI does not expose. */
async function closeInProcess(root, deps, results) {
  const warnings = []
  const step = await runClose({ root, warn: message => warnings.push(message), deps }, { results })
  return { step, warnings }
}

// --- the review step records unreadable rubrics ------------------------------

/** Run the review step through a plugin copy that lacks one dimension's rubric file. */
function reviewWithoutRubric(root, change, rubric, flags = ['--review']) {
  const plugin = mkdtempSync(join(tmpdir(), 'interlock-plugin-'))
  try {
    cpSync(join(ROOT, 'package.json'), join(plugin, 'package.json'))
    for (const dir of ['cli', 'lib']) cpSync(join(ROOT, dir), join(plugin, dir), { recursive: true })
    cpSync(
      join(ROOT, 'skills', 'review-code', 'dimensions'),
      join(plugin, 'skills', 'review-code', 'dimensions'),
      { recursive: true, filter: src => !src.endsWith(`${sep}${rubric}.md`) }
    )
    const batch = toFirstBatch(root, change, flags)
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
    file(
      root,
      '.claude/ship/results.json',
      batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    )
    return JSON.parse(
      execFileSync(
        process.execPath,
        [join(plugin, 'cli', 'interlock'), 'run', 'record-batch', '--results', '.claude/ship/results.json', '--json'],
        { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }
      )
    )
  } finally {
    rmSync(plugin, { recursive: true, force: true })
  }
}

test('the review step records a dimension whose rubric could not be read on the manifest', () => {
  const { root, change } = repo()
  try {
    const step = reviewWithoutRubric(root, change, 'qa')
    assert.equal(step.action, 'review')
    assert.deepEqual(manifestOf(root).reviewDimensions.unavailable, ['qa'])
  } finally {
    cleanup(root)
  }
})

test('a review whose rubrics were all readable records no unavailable dimension', () => {
  const { root, change } = repo()
  try {
    toTail(root, change, ['--review'])
    assert.deepEqual(manifestOf(root).reviewDimensions.unavailable || [], [])
  } finally {
    cleanup(root)
  }
})

// --- review.json carries the dimension record (D4) ---------------------------

test('the review record says every selected dimension ran when each wrote its own answer', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    writeFanout(root, { dismissed: 1 })
    finishReview(root, review)

    const manifest = manifestOf(root)
    const selected = manifest.reviewDimensions.selected
    assert.deepEqual(manifest.reviewDimensions.ran, selected, 'the manifest holds the per-dimension fact')
    assert.deepEqual(manifest.reviewDimensions.notRun, [])
    assert.equal(manifest.reviewDimensions.completed, true)
    const dims = jsonAt(root, REVIEW_JSON).dimensions
    assert.ok(dims && typeof dims === 'object', 'review.json carries no dimension record')
    assert.deepEqual(dims.selected, selected)
    assert.deepEqual(dims.ran, selected, 'each answer file was read under its own name')
    assert.deepEqual(dims.unavailable, [])
    assert.equal(dims.completed, true)
    // No graph and no declared capability: domain was refused, and the record says so.
    assert.deepEqual(dims.skipped, manifest.reviewDimensions.skipped)
    assert.deepEqual(dims.skipped.map(s => s.name), ['domain'])
    assert.equal(typeof dims.skipped[0].reason, 'string')
    assert.ok(dims.skipped[0].reason.length > 0)
  } finally {
    cleanup(root)
  }
})

test('the dimension record names an unreadable rubric as unavailable, and as run because its reviewer answered', () => {
  const { root, change } = repo()
  try {
    const review = reviewWithoutRubric(root, change, 'qa')
    writeFanout(root, { dismissed: 1 })
    finishReview(root, review)

    const selected = manifestOf(root).reviewDimensions.selected
    assert.ok(selected.includes('qa'), 'qa was selected; only its rubric was unreadable')
    const dims = jsonAt(root, REVIEW_JSON).dimensions
    assert.deepEqual(dims.selected, selected)
    assert.deepEqual(dims.unavailable, ['qa'])
    assert.deepEqual(dims.ran, selected, 'qa was dispatched on its name alone and answered')
    assert.equal(dims.completed, true)
  } finally {
    cleanup(root)
  }
})

for (const [label, leave] of [
  ['wrote no answer file', () => {}],
  ['wrote a file that is not JSON', root => file(root, `${DIMENSIONS_DIR}/qa.json`, '{oops')],
  ['wrote an object with no findings list', root => file(root, `${DIMENSIONS_DIR}/qa.json`, { dimension: 'qa', summary: 'nothing' })]
]) {
  test(`a reviewer that ${label} is recorded as not run with its reason, and the others are folded`, () => {
    const { root, change } = repo()
    try {
      const review = toTail(root, change, ['--review'])
      writeFanout(root, { warnings: 1 }, { omitDimensions: ['qa'] })
      leave(root)
      const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
      assert.equal(found.action, 'skeptics', 'the run does not halt: the other ledgers are folded and judged')
      const banner = (found.banners || []).find(b => b.startsWith('REVIEW INCOMPLETE: qa'))
      assert.ok(banner, `no REVIEW INCOMPLETE banner for qa: ${JSON.stringify(found.banners)}`)
      assert.match(banner, /^REVIEW INCOMPLETE: qa — \S/)
      if (label === 'wrote no answer file') assert.equal(banner, 'REVIEW INCOMPLETE: qa — no answer file')

      const dims = manifestOf(root).reviewDimensions
      assert.ok(!dims.ran.includes('qa'))
      assert.deepEqual(dims.ran, dims.selected.filter(d => d !== 'qa'))
      assert.deepEqual(dims.notRun.map(d => d.name), ['qa'])
      assert.equal(typeof dims.notRun[0].reason, 'string')
      assert.equal(dims.completed, false)

      // The skeptics are still briefed on what the other reviewers raised.
      assert.equal(found.spawns.length, 2)
      run(root, [...found.then.argv], { results: found.spawns.map(() => ({ ok: true })) })
      const record = jsonAt(root, REVIEW_JSON).dimensions
      assert.equal(record.completed, false, JSON.stringify(record))
      assert.deepEqual(record.ran, dims.ran)
    } finally {
      cleanup(root)
    }
  })
}

test('a review no reviewer answered records completed:false and no dimension as run, and goes on to final verification', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: false, detail: 'the reviewer died' })) }).step
    assert.equal(found.action, 'verify-final', 'no skeptics step, and the run does not halt')
    const dims = jsonAt(root, REVIEW_JSON).dimensions
    assert.equal(dims.completed, false, JSON.stringify(dims))
    assert.deepEqual(dims.ran, [], 'nothing is recorded as run when no reviewer answered')
    assert.ok(dims.selected.length > 0, 'what the CLI selected is still recorded')
    assert.deepEqual(
      manifestOf(root).reviewDimensions.notRun.map(d => d.name),
      dims.selected,
      'every dimension is named, with its reason'
    )
    // Spoken on the step or in the run's banners, once per dimension.
    const spoken = new Set(
      [...(found.banners || []), ...(manifestOf(root).banners || [])].filter(b => String(b).startsWith('REVIEW INCOMPLETE:'))
    )
    assert.equal(spoken.size, dims.selected.length, JSON.stringify([...spoken]))
  } finally {
    cleanup(root)
  }
})

test('a remediation round rewrites review.json with the same dimension record', () => {
  for (const omitDimensions of [[], ['qa']]) {
    const { root, change } = repo()
    try {
      const review = toTail(root, change, ['--review'])
      writeFanout(root, { blockers: 1 }, { omitDimensions })
      const round1 = finishReview(root, review).step
      assert.equal(round1.action, 'remediate')
      const first = jsonAt(root, REVIEW_JSON).dimensions
      assert.equal(first.completed, omitDimensions.length === 0)

      // The fixer cleared it; the adjudication rewrites the file.
      writeReview(root, {})
      run(root, [...round1.then.argv], { results: [{ ok: true }] })
      const second = jsonAt(root, REVIEW_JSON).dimensions
      assert.deepEqual(
        second,
        first,
        'the last review record a run leaves must still say which dimensions ran, and whether the review completed'
      )
    } finally {
      cleanup(root)
    }
  }
})

// --- run judge --context final persists the verdict (D3) ---------------------

test('a final verification the CLI skipped is recorded with the run id and the plan\'s skip list', () => {
  const { root, change } = repo()
  try {
    const verified = toTail(root, change, [])
    assert.equal(verified.action, 'verify-final')
    assert.equal(verified.skipped, true, 'the fixture has no test profile, so the CLI skips verification')
    assert.equal(existsSync(join(root, VERIFY_FINAL_JSON)), false, 'nothing is recorded before the judge')
    run(root, [...verified.then.argv])

    const written = jsonAt(root, VERIFY_FINAL_JSON)
    const plan = jsonAt(root, '.claude/ship/vplan-final.json')
    assert.equal(written.runId, manifestOf(root).runId)
    assert.equal(written.context, 'final')
    assert.ok(plan.skipped.length > 0)
    assert.deepEqual(written.skipped, plan.skipped, 'one band per reason, read from the same list the planner gave')
    for (const key of ['unit', 'e2e', 'coverage', 'typecheck']) {
      assert.equal(written[key], null, `${key} did not run, so it is null and not absent`)
    }
  } finally {
    cleanup(root)
  }
})

test('a judged final verification is recorded with the run id and the verdict', () => {
  const { root, batch } = verifiableRepo({ tasks: THREE_GROUPS.tasks.filter(t => t.group === 1) })
  try {
    const final = completeBatch(root, batch)
    assert.equal(final.action, 'verify-final')
    run(root, [...final.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0, failures: [] }] }]
    })

    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.runId, manifestOf(root).runId)
    assert.equal(written.context, 'final')
    assert.equal(written.halt, false)
    assert.ok(written.unit && typeof written.unit === 'object', 'the unit result is the verdict the run acted on')
    assert.equal(written.unit.status, 'green')
    assert.ok(Array.isArray(written.skipped))
  } finally {
    cleanup(root)
  }
})

// --- build kind: a red build at the final gate halts the run (spec: verify) ---------------------

test('build kind: a run whose final verification reports a build that exited 2 halts with the judge\'s reason and emits no commit step', () => {
  const { root, batch } = verifiableRepo({ tasks: THREE_GROUPS.tasks.filter(t => t.group === 1) })
  try {
    file(root, '.claude/testing/profile.json', {
      version: 1,
      unit: { command: 'node --test', cwd: '.', single_file: 'node --test <path>' },
      build: { command: 'npm run build', cwd: '.', timeout_ms: 300000 }
    })
    const final = completeBatch(root, batch)
    assert.equal(final.action, 'verify-final')
    assert.ok(
      jsonAt(root, '.claude/ship/vplan-final.json').steps.some(s => s.kind === 'build'),
      'the final plan holds the build step'
    )
    const step = run(root, [...final.then.argv], {
      results: [
        {
          results: [
            { kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0, failures: [] },
            { kind: 'build', exitCode: 2 }
          ]
        }
      ]
    }).step
    assert.equal(step.action, 'halt')
    assert.match(step.reason, /build failed \(exit 2\)/)
    assert.notEqual(step.action, 'commit')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.halt, true)
    assert.deepEqual(written.build, { ran: true, exitCode: 2, passed: false })
  } finally {
    cleanup(root)
  }
})

test('build kind: a final verification whose plan holds no step records a verdict carrying lint and build as null beside the four it carries today', () => {
  const { root, change } = repo()
  try {
    const verified = toTail(root, change, [])
    assert.equal(verified.action, 'verify-final')
    assert.equal(verified.skipped, true, 'the fixture has no test profile, so the CLI skips verification')
    run(root, [...verified.then.argv])
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    for (const key of ['unit', 'e2e', 'coverage', 'typecheck', 'lint', 'build']) {
      assert.ok(Object.prototype.hasOwnProperty.call(written, key), `${key} is present`)
      assert.equal(written[key], null, `${key} did not run, so it is null and not absent`)
    }
  } finally {
    cleanup(root)
  }
})

test('an inter-wave judge writes no final verification record', () => {
  const { root, batch } = verifiableRepo()
  try {
    const verify = completeBatch(root, batch)
    assert.equal(verify.context, 'inter-wave')
    run(root, [...verify.then.argv], {
      results: [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0, failures: [] }] }]
    })
    assert.equal(existsSync(join(root, VERIFY_FINAL_JSON)), false)
  } finally {
    cleanup(root)
  }
})

// --- the handoff step lists the living requirements (D5) ---------------------

const LIVING_BANNER = 'LIVING CONFORMANCE'

/** A conformance run, driven to the handoff step. */
function toHandoff(root, change, flags = ['--conformance']) {
  const verified = toTail(root, change, flags)
  assert.equal(verified.action, 'verify-final')
  const handoff = run(root, [...verified.then.argv]).step
  assert.equal(handoff.action, 'handoff')
  return handoff
}

test('a conformance run lists each living requirement in the handoff briefing and carries the count', () => {
  const { root, change } = domainRepo()
  try {
    const handoff = toHandoff(root, change)
    assert.equal(handoff.living, 2, 'the step carries the number of living entries')
    const briefing = briefingOf(root, handoff)
    assert.match(briefing, /\bL1\b/)
    assert.match(briefing, /\bL2\b/)
    assert.doesNotMatch(briefing, /\bL3\b/)
    assert.ok(briefing.includes(LIVING_SPEC_PATH), 'each entry cites its spec')
    assert.ok(briefing.includes(REQ_ALPHA) && briefing.includes(REQ_BETA), 'and its heading')
    assert.ok(!briefing.includes(ALPHA_COMMITTED) && !briefing.includes(BETA_IN_FORCE), 'never the body')
    assert.deepEqual(bannersWith(root, LIVING_BANNER), [])
    assert.deepEqual((handoff.banners || []).filter(b => b.startsWith(LIVING_BANNER)), [])
  } finally {
    cleanup(root)
  }
})

test('a partial living list is bannered once, on the step and in the close summary', () => {
  const { root, change } = domainRepo({ graph: false, declared: true })
  try {
    const handoff = toHandoff(root, change)
    assert.equal(handoff.living, 1, 'ALPHA is superseded by the change; BETA is in force')
    const banners = bannersWith(root, `${LIVING_BANNER} PARTIAL`)
    assert.equal(banners.length, 1, JSON.stringify(manifestOf(root).banners))
    assert.match(banners[0], /not mapped/)
    assert.deepEqual(bannersWith(root, `${LIVING_BANNER} SKIPPED`), [])
    assert.equal((handoff.banners || []).filter(b => b === banners[0]).length, 1)

    const briefing = briefingOf(root, handoff)
    assert.ok(briefing.includes(REQ_BETA))
    assert.ok(!briefing.includes(REQ_ALPHA), 'a requirement the change modifies is not asked about')
    const at = re => briefing.search(re)
    assert.ok(at(/\bC1\b/) !== -1 && at(/\bC1\b/) < at(/\bL1\b/), 'the change\'s scenarios come first')

    const commit = run(root, [...handoff.then.argv], { results: [HANDOFF_OK] }).step
    const closed = run(root, [...commit.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.equal(countOf(closed.summary, `${LIVING_BANNER} PARTIAL`), 1, 'once in the summary')
    assert.equal(closed.banners.filter(b => b.startsWith(`${LIVING_BANNER} PARTIAL`)).length, 1)
  } finally {
    cleanup(root)
  }
})

test('a living list that could not be selected is bannered as skipped, once', () => {
  const { root, change } = domainRepo({ graph: false })
  try {
    const handoff = toHandoff(root, change)
    assert.ok(!handoff.living, 'there is nothing to count')
    const banners = bannersWith(root, `${LIVING_BANNER} SKIPPED`)
    assert.equal(banners.length, 1, JSON.stringify(manifestOf(root).banners))
    assert.match(banners[0], /no graph/i)
    assert.deepEqual(bannersWith(root, `${LIVING_BANNER} PARTIAL`), [])
    assert.ok(handoff.banners.includes(banners[0]))
    assert.ok(!briefingOf(root, handoff).includes(REQ_BETA), 'no list was built')

    const commit = run(root, [...handoff.then.argv], { results: [HANDOFF_OK] }).step
    const closed = run(root, [...commit.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.equal(countOf(closed.summary, `${LIVING_BANNER} SKIPPED`), 1)
  } finally {
    cleanup(root)
  }
})

test('a graph that links none of the changed paths gives an empty living list and raises neither banner', () => {
  const { root, change } = domainRepo({ graph: graphLinking('lib/elsewhere.mjs') })
  try {
    const handoff = toHandoff(root, change)
    assert.equal(handoff.living, 0, 'an empty list is a list with nothing to confirm')
    assert.deepEqual(bannersWith(root, LIVING_BANNER), [])
    assert.deepEqual((handoff.banners || []).filter(b => b.startsWith(LIVING_BANNER)), [])
  } finally {
    cleanup(root)
  }
})

test('a run that did not ask for conformance builds no living list and its briefing names none', () => {
  const { root, change } = domainRepo()
  try {
    const handoff = toHandoff(root, change, ['--handoff'])
    assert.ok(handoff.living === null || handoff.living === undefined)
    const briefing = briefingOf(root, handoff)
    assert.doesNotMatch(briefing, /\bL1\b/)
    assert.ok(!briefing.includes(REQ_ALPHA) && !briefing.includes(REQ_BETA))
    assert.deepEqual(bannersWith(root, LIVING_BANNER), [])
  } finally {
    cleanup(root)
  }
})

// --- run commit records the two requirement counts (D5) ----------------------

test('run commit records the two requirement counts beside the scenario counts, and the summary states them', () => {
  const { root, change } = domainRepo()
  try {
    const handoff = toHandoff(root, change)
    const commit = run(root, [...handoff.then.argv], {
      results: [{ ...HANDOFF_OK, requirementsChecked: 2, requirementsUnconfirmed: 1 }]
    }).step
    assert.equal(commit.action, 'commit')
    const recorded = manifestOf(root).handoff
    assert.equal(recorded.requirementsChecked, 2)
    assert.equal(recorded.requirementsUnconfirmed, 1)
    assert.equal(recorded.scenariosChecked, 0, 'the scenario counts are untouched')

    const closed = run(root, [...commit.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.match(closed.summary, /living requirements:[^\n]*\b1\b[^\n]*\b2\b/, 'one confirmed of two checked')
  } finally {
    cleanup(root)
  }
})

test('run commit leaves the requirement counts absent, not zero, when the handoff reported none or nothing', () => {
  const absent = h => h === null || (h.requirementsChecked === undefined && h.requirementsUnconfirmed === undefined)
  const cases = [
    ['no usable result', undefined],
    ['a result without the counts', [{ ok: true, manualTestPlan: false }]],
    ['counts that are not integers', [{ ok: true, requirementsChecked: '3', requirementsUnconfirmed: 1.5 }]]
  ]
  for (const [label, results] of cases) {
    const { root, change } = domainRepo()
    try {
      const handoff = toHandoff(root, change)
      const commit = run(root, [...handoff.then.argv], results === undefined ? {} : { results }).step
      const recorded = manifestOf(root).handoff
      assert.ok(absent(recorded), `${label}: ${JSON.stringify(recorded)}`)

      const closed = run(root, [...commit.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
      assert.doesNotMatch(closed.summary, /living requirements:/, `${label}: no row for a count nobody reported`)
    } finally {
      cleanup(root)
    }
  }
})

// --- the close assesses merge confidence (D2) --------------------------------

test('a strict run\'s close prints the verdict, records it in the receipt, the outcome and an evidence file', () => {
  const { root, change } = shippedRepo()
  try {
    const startSha = headOf(root)
    const commit = strictToCommit(root, change)
    const sha = realCommit(root)
    const closed = closeAt(root, sha).step

    assert.equal(closed.exitCode, 0)
    assert.match(closed.summary, HEADLINE)
    assert.match(closed.summary, /assessment: \.claude\/ship\/merge-confidence\.json/)
    // Between the identity rows and the archive reminder.
    assert.ok(closed.summary.search(HEADLINE) < closed.summary.indexOf('ARCHIVE PENDING'))

    const file1 = evidenceOf(root)
    assert.equal(file1.schema, 'interlock.merge-evidence/1')
    assert.equal(file1.change, change)
    assert.equal(file1.runId, manifestOf(root).runId)
    assert.equal(file1.base, startSha)
    assert.equal(file1.headSha, sha)
    assert.equal(file1.committed, true)
    assert.deepEqual(Object.keys(file1.evidence).sort(), ['coverage', 'handoff', 'review', 'run', 'verify'])
    assert.equal(file1.evidence.run.halted, false)
    assert.equal(file1.evidence.run.trajectoryComplete, true)
    assert.equal(file1.evidence.run.leftoverTasks, 0)
    assert.ok(file1.evidence.review.dimensions, 'the review input carries the dimension record')

    const result = file1.result
    assert.equal(result.verdict, 'HUMAN')
    assert.ok(result.driving.some(d => d.id === 'ci.pipeline'), JSON.stringify(result.driving.map(d => d.id)))
    assert.match(signalOf(result, 'ci.pipeline').reason, /pipeline/i)
    // What the run observed is read as observed.
    assert.equal(signalOf(result, 'review.blockers').band, 'green')
    assert.equal(signalOf(result, 'review.ran').band, 'green')
    // This harness is a host with no recorder: nothing observed a permission
    // prompt or an auto-mode denial, and a count nobody made is not a zero
    // (design D9 of label-and-harden-the-merge-verdict).
    const integrity = signalOf(result, 'run.integrity')
    assert.equal(integrity.band, 'unobserved')
    assert.ok(integrity.reason.includes('permissionPrompts') && integrity.reason.includes('autoModeDenials'), integrity.reason)
    assert.equal(file1.evidence.run.permissionPrompts, null)
    assert.equal(file1.evidence.run.autoModeDenials, null)
    assert.match(signalOf(result, 'verify.suite').reason, /unit was skipped/, 'the skip list the CLI recorded')

    const block = receiptOf(root).mergeConfidence
    assert.equal(block.verdict, 'HUMAN')
    assert.equal(block.score, result.score)
    assert.equal(block.worstBand, result.worstBand)
    for (const key of ['gating', 'clean']) assert.equal(block.counts[key], result.counts[key], key)
    for (const [key, value] of Object.entries(block.counts)) assert.equal(value, result.counts[key], key)
    assert.ok(block.driving.includes('ci.pipeline'))
    assert.ok(Array.isArray(block.flags))
    assert.doesNotMatch(JSON.stringify(block), /"reason"|"evidence"/, 'no finding text rides into the trajectory')

    assert.equal(outcomeOf(root).observed.mergeVerdict, 'HUMAN')
    assert.equal(commit.action, 'commit')
  } finally {
    cleanup(root)
  }
})

test('a lean run reads HUMAN and names the review nobody ran', () => {
  const { root, change } = shippedRepo()
  try {
    const commit = leanToCommit(root, change)
    assert.equal(commit.action, 'commit')
    const sha = realCommit(root)
    const closed = closeAt(root, sha).step

    assert.match(closed.summary, HEADLINE)
    const stored = evidenceOf(root)
    assert.equal(stored.result.verdict, 'HUMAN')
    assert.ok(stored.result.driving.some(d => d.id === 'review.ran'))
    assert.match(signalOf(stored.result, 'review.ran').reason, /no review/i)
    assert.ok(stored.evidence.review == null, 'a lean run adjudicated no review')
    assert.equal(stored.committed, true)
  } finally {
    cleanup(root)
  }
})

test('a lean close in a directory holding an earlier run\'s review and verdict reads neither', () => {
  const { root, change } = shippedRepo()
  try {
    // What an earlier strict run left behind: a clean review with a full
    // dimension record, and a green final verdict under another run's id.
    file(root, REVIEW_JSON, {
      surviving: [],
      counts: { raised: 0, surviving: 0, blockers: 0 },
      dimensions: {
        selected: ['language'],
        ran: ['language'],
        unavailable: [],
        completed: true,
        skipped: []
      }
    })
    file(root, VERIFY_FINAL_JSON, {
      runId: 'an-earlier-run',
      context: 'final',
      halt: false,
      unit: { status: 'green', reason: 'green' },
      typecheck: { ran: true, exitCode: 0, passed: true },
      e2e: null,
      coverage: null,
      skipped: []
    })
    leanToCommit(root, change)
    assert.equal(jsonAt(root, VERIFY_FINAL_JSON).runId, manifestOf(root).runId, 'this run overwrote the verdict')
    const sha = realCommit(root)
    closeAt(root, sha)

    const stored = evidenceOf(root)
    assert.ok(stored.evidence.review == null, 'the earlier review is not this run\'s')
    const ran = signalOf(stored.result, 'review.ran')
    assert.equal(ran.band, 'amber')
    assert.match(ran.reason, /no review/i)
    assert.equal(signalOf(stored.result, 'review.blockers').band, 'unobserved')
    // The verification signals read what THIS run recorded: the CLI's skip list.
    assert.match(signalOf(stored.result, 'verify.suite').reason, /unit was skipped/)
  } finally {
    cleanup(root)
  }
})

test('a verification record carrying another run\'s id is treated as absent', () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    file(root, VERIFY_FINAL_JSON, {
      runId: 'someone-elses-run',
      context: 'final',
      halt: false,
      unit: { status: 'green', reason: 'green' },
      typecheck: { ran: true, exitCode: 0, passed: true },
      e2e: null,
      coverage: null,
      skipped: []
    })
    const sha = realCommit(root)
    closeAt(root, sha)

    const stored = evidenceOf(root)
    assert.ok(stored.evidence.verify == null)
    const suite = signalOf(stored.result, 'verify.suite')
    assert.equal(suite.band, 'unobserved')
    assert.match(suite.reason, /verification verdict/i)
  } finally {
    cleanup(root)
  }
})

test('a halted close records no merge confidence: no block, no file, no line', () => {
  const { root, change } = shippedRepo()
  try {
    toTail(root, change, [])
    const closed = run(root, ['run', 'close', '--halt', 'the test halted it'], { expectExit: 1 }).step
    assert.equal(closed.action, 'halt')
    assert.doesNotMatch(closed.summary, HAS_VERDICT)
    assert.doesNotMatch(closed.summary, /assessment: /)
    assert.equal(existsSync(join(root, EVIDENCE_JSON)), false)
    assert.equal(receiptOf(root).mergeConfidence, null, 'absent, never a zero score or a default verdict')
    assert.ok(outcomeOf(root).observed.mergeVerdict == null)
  } finally {
    cleanup(root)
  }
})

test('a run with no recorded start commit reads every base signal unobserved and names the missing commit', () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    setManifest(root, { startSha: null })
    const sha = realCommit(root)
    const closed = closeAt(root, sha).step
    assert.match(closed.summary, HEADLINE)

    const stored = evidenceOf(root)
    assert.equal(stored.base, null)
    for (const id of ['diff.shape', 'policy.humanPaths', 'spec.coverage']) {
      const signal = signalOf(stored.result, id)
      assert.equal(signal.band, 'unobserved', id)
      const said = `${signal.reason}\n${signal.evidence.join('\n')}`
      assert.match(said, /start commit/i, `${id}: ${said}`)
    }
  } finally {
    cleanup(root)
  }
})

test('a run told not to commit reads the diff signals unobserved and its evidence file is not reusable', () => {
  const { root, change } = shippedRepo()
  try {
    const closing = leanToCommit(root, change, ['--no-commit'])
    assert.equal(closing.action, 'close', 'no commit step was emitted')
    const closed = run(root, ['run', 'close']).step
    assert.match(closed.summary, HEADLINE)

    const stored = evidenceOf(root)
    assert.equal(stored.committed, false)
    for (const id of ['diff.shape', 'spec.coverage']) {
      const signal = signalOf(stored.result, id)
      assert.equal(signal.band, 'unobserved', id)
      assert.match(signal.reason, /no commit/i, `${id}: ${signal.reason}`)
    }
    // The rest read the working tree's changed paths, which hold this run's edits.
    assert.match(
      signalOf(stored.result, 'policy.humanPaths').evidence.join('\n'),
      /\b[1-9]\d* changed path\(s\)/
    )
  } finally {
    cleanup(root)
  }
})

test('a run whose commit step reported failure reads the diff signals unobserved and records committed:false', () => {
  const { root, change } = shippedRepo()
  try {
    const commit = leanToCommit(root, change)
    assert.equal(commit.action, 'commit')
    const closed = run(root, [...commit.then.argv], {
      results: [{ ok: false, detail: 'a pre-commit hook refused it' }],
      expectExit: 1
    }).step
    assert.match(closed.summary, HEADLINE)

    const stored = evidenceOf(root)
    assert.equal(stored.committed, false)
    for (const id of ['diff.shape', 'spec.coverage']) {
      const signal = signalOf(stored.result, id)
      assert.equal(signal.band, 'unobserved', id)
      assert.match(signal.reason, /no commit/i, `${id}: ${signal.reason}`)
    }
  } finally {
    cleanup(root)
  }
})

/** The last line of the run's trajectory, and the observed half of its outcome line. */
const recordedEnd = root => {
  const last = path => JSON.parse(readFileSync(join(root, '.claude', path), 'utf8').trim().split('\n').at(-1))
  return { end: last(`ship/runs/${manifestOf(root).runId}.jsonl`), observed: last('learning/outcomes.jsonl').observed }
}

test('a run whose commit git refused exits 1 and never says complete', () => {
  const { root, change } = shippedRepo()
  try {
    const commit = leanToCommit(root, change)
    const { step, code } = run(root, [...commit.then.argv], {
      results: [{ ok: false, detail: 'Author identity unknown' }],
      expectExit: 1
    })
    assert.equal(code, 1)
    assert.equal(step.exitCode, 1)
    assert.equal(step.action, 'complete', 'the work is done: it is not a halt, and leaves no resume card')
    const lines = step.summary.split('\n')
    assert.equal(lines[0], `SHIP NOT COMMITTED — ${change}`)
    assert.equal(lines[1], '  no commit on record: Author identity unknown')
    assert.doesNotMatch(step.summary, /SHIP COMPLETE|^NEXT — /m)
    assert.equal(receiptOf(root).committed, false)
    // The records tell the same story as the summary, on the event other tools read.
    assert.equal(receiptOf(root).commitProblem, 'refused')
    const { end, observed } = recordedEnd(root)
    assert.deepEqual([end.type, end.commitProblem, end.commitProblemReason], ['run-complete', 'refused', 'Author identity unknown'])
    assert.deepEqual([observed.ok, observed.commitProblem], [false, 'refused'])
    const evidence = manifestOf(root).evidencePath
    assert.ok(evidence && step.summary.split('\n').some(l => l.startsWith('  person: ') && l.includes(evidence)), step.summary)
  } finally {
    cleanup(root)
  }
})

test('a commit reported made with no sha is unknown to the summary, the exit code and the records', () => {
  const { root, change } = shippedRepo()
  try {
    const commit = leanToCommit(root, change)
    const { step } = run(root, [...commit.then.argv], { results: [{ ok: true }], expectExit: 1 })
    assert.equal(step.summary.split('\n')[0], `SHIP COMMIT UNKNOWN — ${change}`)
    assert.equal(receiptOf(root).committed, null)
    const { end, observed } = recordedEnd(root)
    assert.deepEqual([end.type, end.commitProblem, observed.ok], ['run-complete', 'unknown', null])
    assert.equal(evidenceOf(root).committed, false, 'no commit was shown, so the diff signals stay unobserved')
  } finally {
    cleanup(root)
  }
})

test('a commit step that reported nothing is unknown, never a completion', () => {
  const { root, change } = shippedRepo()
  try {
    const commit = leanToCommit(root, change)
    const { step } = run(root, [...commit.then.argv], { results: [null], expectExit: 1 })
    assert.equal(step.summary.split('\n')[0], `SHIP COMMIT UNKNOWN — ${change}`)
    assert.equal(receiptOf(root).committed, null, 'recorded as never found out')
  } finally {
    cleanup(root)
  }
})

test('the close of a completed run names the choices its ledger holds, and a halt names none', () => {
  const { root, change } = shippedRepo()
  try {
    file(
      root,
      `openspec/changes/${change}/decisions.md`,
      `# Decisions — ${change}\n\n| id | question | class | resolution | evidence |\n|----|----|----|----|----|\n` +
        '| D1 | Use the existing helper? | agent_resolved | Yes | lib/helper.mjs:4 |\n' +
        '| D2 | May a guest see the thing? | needs_human | — | — |\n'
    )
    file(root, 'lib/helper.mjs', 'export const help = 1\n')
    const commit = leanToCommit(root, change)
    const { step } = run(root, [...commit.then.argv], { results: [{ ok: true, sha: 'abc1234' }] })
    const lines = step.summary.split('\n')
    const at = lines.findIndex(l => l.startsWith('CHOICES MADE FOR YOU: 2 in '))
    assert.ok(at > 0, step.summary)
    assert.equal(lines[at + 1], '  D2 still open, nobody answered: May a guest see the thing?')
    assert.equal(lines[at + 2], '  D1 from the repository: Use the existing helper? — Yes')
  } finally {
    cleanup(root)
  }
  const halted = shippedRepo()
  try {
    leanToCommit(halted.root, halted.change)
    const { step } = run(halted.root, ['run', 'close', '--halt', 'stopped on purpose'], { expectExit: 1 })
    assert.doesNotMatch(step.summary, /CHOICES MADE FOR YOU/)
  } finally {
    cleanup(halted.root)
  }
})

test('a run told not to commit still completes with exit 0', () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change, ['--no-commit'])
    const { step } = run(root, ['run', 'close'])
    assert.equal(step.exitCode, 0)
    assert.equal(step.summary.split('\n')[0], `SHIP COMPLETE — ${change}`)
  } finally {
    cleanup(root)
  }
})

// --- what the close says when a fact, the assessment or the file fails (D1, D17) ---

test('a fact the gather could not read is a banner, and the assessment is still recorded with that signal unobserved', () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    // A start commit that has gone: git cannot diff against it.
    setManifest(root, { startSha: 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef' })
    const sha = realCommit(root)
    const closed = closeAt(root, sha)

    assert.equal(closed.code, 0, 'a fact the gather could not read changes no exit code')
    assert.match(closed.step.summary, HEADLINE)
    const notes = closed.step.banners.filter(b => b.startsWith('MERGE EVIDENCE UNAVAILABLE: '))
    assert.ok(notes.length > 0, JSON.stringify(closed.step.banners))
    assert.ok(notes.some(n => /diff/i.test(n)), `no note names the diff: ${JSON.stringify(notes)}`)
    for (const note of notes) assert.match(note, /^MERGE EVIDENCE UNAVAILABLE: .+ — .+/)
    assert.equal(signalOf(evidenceOf(root).result, 'diff.shape').band, 'unobserved')
  } finally {
    cleanup(root)
  }
})

test('a close given no git functions does not crash: each missing read is a note and an unobserved signal', async () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    const sha = realCommit(root)
    const { step } = await closeInProcess(root, {}, [{ ok: true, sha }])

    assert.equal(step.exitCode, 0)
    assert.match(step.summary, HEADLINE)
    const notes = step.banners.filter(b => b.startsWith('MERGE EVIDENCE UNAVAILABLE: '))
    assert.ok(notes.length > 0, JSON.stringify(step.banners))
    assert.equal(signalOf(evidenceOf(root).result, 'diff.shape').band, 'unobserved')
  } finally {
    cleanup(root)
  }
})

test('an assessment that throws is a banner, leaves the block absent, writes no file and changes no exit code', async () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    const sha = realCommit(root)
    const { step } = await closeInProcess(
      root,
      {
        gatherMergeEvidence: () => {
          throw new Error('the gather exploded')
        }
      },
      [{ ok: true, sha }]
    )

    assert.equal(step.exitCode, 0)
    assert.ok(
      step.banners.some(b => /^MERGE CONFIDENCE NOT ASSESSED: .*the gather exploded/.test(b)),
      JSON.stringify(step.banners)
    )
    assert.doesNotMatch(step.summary, HAS_VERDICT)
    assert.equal(existsSync(join(root, EVIDENCE_JSON)), false)
    assert.equal(receiptOf(root).mergeConfidence, null)
    assert.ok(outcomeOf(root).observed.mergeVerdict == null)
  } finally {
    cleanup(root)
  }
})

test('an evidence file that cannot be written is a banner, drops the assessment row and changes no exit code', () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    const sha = realCommit(root)
    // A directory where the file goes: the write fails whatever the uid.
    mkdirSync(join(root, EVIDENCE_JSON), { recursive: true })
    const closed = closeAt(root, sha)

    assert.equal(closed.code, 0)
    assert.ok(
      closed.step.banners.some(b => b.startsWith('MERGE CONFIDENCE NOT WRITTEN: ')),
      JSON.stringify(closed.step.banners)
    )
    assert.match(closed.step.summary, HEADLINE, 'the assessment was made and is still printed')
    assert.doesNotMatch(closed.step.summary, /assessment: /)
    assert.equal(receiptOf(root).mergeConfidence.verdict, 'HUMAN')
  } finally {
    cleanup(root)
  }
})

test('a failed terminal append leaves the run record incomplete, the assessment amber on run.integrity, and exit 1', () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    const sha = realCommit(root)
    // A regular file where the trajectory directory goes: every append fails.
    rmSync(join(root, '.claude', 'ship', 'runs'), { recursive: true, force: true })
    writeFileSync(join(root, '.claude', 'ship', 'runs'), 'not a directory\n')
    const closed = closeAt(root, sha, { expectExit: 1 })

    assert.equal(closed.step.exitCode, 1, 'the close\'s own exit code, from the failed write')
    assert.ok(closed.step.banners.some(b => b.startsWith('TRAJECTORY APPEND FAILED: run-complete')))
    const stored = evidenceOf(root)
    assert.equal(stored.evidence.run.trajectoryComplete, false)
    const integrity = signalOf(stored.result, 'run.integrity')
    assert.equal(integrity.band, 'amber')
    assert.match(integrity.reason, /trajectory is incomplete/)
    assert.match(closed.step.summary, HEADLINE)
    assert.match(closed.step.summary, /needs a person:[^\n]*run\.integrity/)
  } finally {
    cleanup(root)
  }
})

// --- what the close hands the gather (D1, D2, D3, D13, D15) ------------------

/** A gather stub that records how it was called and returns the run record as the whole input. */
function recordingGather(calls, { notes = [] } = {}) {
  return (...args) => {
    calls.push(args)
    const given = args[1]
    return {
      input: {
        change: { name: given.change, capabilities: [] },
        changedPaths: given.changedPaths,
        headSha: given.headSha,
        run: given.supplied.run
      },
      notes
    }
  }
}

test('the close gathers once, against the start commit, with only what this run observed', async () => {
  const { root, change } = shippedRepo()
  try {
    const startSha = headOf(root)
    strictToCommit(root, change)
    const sha = realCommit(root)
    const calls = []
    const { step } = await closeInProcess(root, { gatherMergeEvidence: recordingGather(calls) }, [{ ok: true, sha }])

    assert.equal(calls.length, 1, 'one gather, one assessment')
    const [gatheredRoot, given] = calls[0]
    assert.equal(realpathSync(gatheredRoot), realpathSync(root))
    assert.equal(given.change, change)
    assert.equal(given.base, startSha, 'the base is the commit the run started on')
    assert.equal(given.headSha, sha)
    assert.ok(given.changedPaths.includes('README.md'), 'the commit\'s own touched paths')
    assert.ok(given.supplied.pipeline == null, 'the run is offline: no pipeline input')
    assert.ok(given.supplied.review && given.supplied.review.dimensions, 'the review this run adjudicated')
    assert.equal(given.supplied.verify.context, 'final')
    assert.equal(given.supplied.handoff.ok, true)
    assert.ok(given.supplied.coverage == null, 'the verdict carries no coverage result, so none is computed')
    assert.equal(given.supplied.run.halted, false)
    assert.equal(given.supplied.run.trajectoryComplete, true)
    assert.equal(given.supplied.run.leftoverTasks, 0)
    assert.match(step.summary, HEADLINE)
  } finally {
    cleanup(root)
  }
})

test('the close supplies no review the run did not adjudicate, whatever is on disk', async () => {
  const { root, change } = shippedRepo()
  try {
    file(root, REVIEW_JSON, { surviving: [], counts: {}, dimensions: { selected: ['language'], ran: ['language'] } })
    leanToCommit(root, change)
    const sha = realCommit(root)
    const calls = []
    await closeInProcess(root, { gatherMergeEvidence: recordingGather(calls) }, [{ ok: true, sha }])
    assert.ok(calls[0][1].supplied.review == null)
  } finally {
    cleanup(root)
  }
})

test('tasks left unticked reach the run record the gather is handed', async () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    const tasksPath = join(root, `openspec/changes/${change}/tasks.md`)
    writeFileSync(tasksPath, readFileSync(tasksPath, 'utf8').replace('- [x] 1.2', '- [ ] 1.2'))
    const sha = realCommit(root)
    const calls = []
    await closeInProcess(root, { gatherMergeEvidence: recordingGather(calls) }, [{ ok: true, sha }])
    assert.equal(calls[0][1].supplied.run.leftoverTasks, 1)
  } finally {
    cleanup(root)
  }
})

test('coverage is computed against the start commit only when the recorded verdict shows it ran', async () => {
  const cases = [
    ['a verdict that carries a coverage result', { status: 'measured' }, { input: { configured: true, changedLines: 80, headTotalPct: 90 } }],
    ['a verdict that carries none', null, { input: { configured: true } }]
  ]
  for (const [label, verdictCoverage, answer] of cases) {
    const { root, change } = shippedRepo()
    try {
      const startSha = headOf(root)
      leanToCommit(root, change)
      file(root, VERIFY_FINAL_JSON, { ...jsonAt(root, VERIFY_FINAL_JSON), coverage: verdictCoverage })
      const sha = realCommit(root)
      const asked = []
      const calls = []
      await closeInProcess(
        root,
        {
          gatherMergeEvidence: recordingGather(calls),
          coverageInput: (...args) => {
            asked.push(args)
            return answer
          }
        },
        [{ ok: true, sha }]
      )

      if (verdictCoverage) {
        assert.equal(asked.length, 1, label)
        assert.ok(JSON.stringify(asked[0]).includes(startSha), `${label}: computed against the start commit`)
        assert.deepEqual(calls[0][1].supplied.coverage, answer.input, label)
      } else {
        assert.equal(asked.length, 0, `${label}: this run's report is not read`)
        assert.ok(calls[0][1].supplied.coverage == null, label)
      }
    } finally {
      cleanup(root)
    }
  }
})

test('a coverage computation that gives a reason leaves coverage absent and says why', async () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    file(root, VERIFY_FINAL_JSON, { ...jsonAt(root, VERIFY_FINAL_JSON), coverage: { status: 'measured' } })
    const sha = realCommit(root)
    const calls = []
    const { step } = await closeInProcess(
      root,
      { gatherMergeEvidence: recordingGather(calls), coverageInput: () => ({ reason: 'no coverage baseline exists' }) },
      [{ ok: true, sha }]
    )
    assert.ok(calls[0][1].supplied.coverage == null)
    assert.ok(
      step.banners.some(b => /^MERGE EVIDENCE UNAVAILABLE: .*coverage.* — .*no coverage baseline exists/i.test(b)),
      JSON.stringify(step.banners)
    )
    assert.equal(step.exitCode, 0)
  } finally {
    cleanup(root)
  }
})

test('a gather note the stub returns reaches the degradation block as MERGE EVIDENCE UNAVAILABLE', async () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    const sha = realCommit(root)
    const calls = []
    const { step } = await closeInProcess(
      root,
      { gatherMergeEvidence: recordingGather(calls, { notes: ['the diff against the start commit — a shallow clone'] }) },
      [{ ok: true, sha }]
    )
    assert.ok(
      step.banners.includes('MERGE EVIDENCE UNAVAILABLE: the diff against the start commit — a shallow clone'),
      JSON.stringify(step.banners)
    )
    assert.match(step.summary, /MERGE EVIDENCE UNAVAILABLE: the diff against the start commit — a shallow clone/)
  } finally {
    cleanup(root)
  }
})

test('a terminal append that fails after the assessment reassesses from the same gather, not a second one', async () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    const sha = realCommit(root)
    rmSync(join(root, '.claude', 'ship', 'runs'), { recursive: true, force: true })
    writeFileSync(join(root, '.claude', 'ship', 'runs'), 'not a directory\n')
    const calls = []
    const { step } = await closeInProcess(root, { gatherMergeEvidence: recordingGather(calls) }, [{ ok: true, sha }])

    assert.equal(step.exitCode, 1)
    assert.equal(calls.length, 1, 'the late failure does not re-gather')
    const stored = evidenceOf(root)
    assert.equal(stored.evidence.run.trajectoryComplete, false)
    assert.equal(signalOf(stored.result, 'run.integrity').band, 'amber')
  } finally {
    cleanup(root)
  }
})

// =============================================================================
// A run adjudicates only what this review wrote, and says what it was not given
// (label-and-harden-the-merge-verdict, design D9, D10, D20, D24)
//
// Shapes pinned here, so the red wave and the green wave agree:
//
//   - the review step removes `.claude/ship/findings.json` and `verdicts.json`,
//     and the two answer directories `.claude/ship/review/dimensions/` and
//     `.claude/ship/review/skeptics/`, when it is first emitted, and only then:
//     `manifest.reviewDimensions` is the marker, so deriving the step again
//     removes nothing (D24; fan-out-the-strict-ship-review D3).
//   - `run found` over reviewers' answer files that are absent, unparseable or
//     carry no findings list records each such dimension as not run, with its
//     reason, the review as not completed, and goes on (D10; D8 of the fan-out).
//   - `run remediated` over such a file keeps the last adjudication's surviving
//     findings, with a note holding `not re-reviewed`; when `review.json` cannot
//     be read back either, it halts naming both files (D10).
//   - a size cut of the domain text is one `DOMAIN REVIEW PARTIAL` banner, naming
//     how many requirements were left out and `maxDomainSpecChars` (D20).
// =============================================================================

const FINDINGS_FILE = join('.claude', 'ship', 'findings.json')
const VERDICTS_FILE = join('.claude', 'ship', 'verdicts.json')
const notesOf = root => manifestOf(root).notes || []
const hasNote = (root, token) => notesOf(root).some(note => String(note).includes(token))

test('a strict close given a host record reads run.integrity green: every observation was made', () => {
  const { root, change } = shippedRepo()
  try {
    strictToCommit(root, change)
    const sha = realCommit(root)
    const closed = step0(root, ['run', 'close'], {
      results: [{ ok: true, sha }],
      hostRecords: [hostRecord('commit')]
    })
    assert.equal(closed.exitCode, 0)
    const stored = evidenceOf(root)
    assert.equal(stored.evidence.run.permissionPrompts, 0)
    assert.equal(stored.evidence.run.autoModeDenials, 0)
    const integrity = signalOf(stored.result, 'run.integrity')
    assert.equal(integrity.band, 'green', integrity.reason)
  } finally {
    cleanup(root)
  }
})

test('the review step removes the work files and answer files an earlier run left, and deriving the step again removes nothing', () => {
  const { root, change } = repo()
  try {
    // An earlier run's findings and verdicts, holding no blocker, and an earlier
    // run's reviewer and skeptic answers, holding a blocker no skeptic doubted.
    writeReview(root, { dismissed: 1 })
    const stale = reviewFiles({ blockers: 1 })
    file(root, `${DIMENSIONS_DIR}/language.json`, { dimension: 'language', findings: stale.findings[0].findings })
    file(root, `${SKEPTICS_DIR}/skeptic-${findingId(stale.findings[0].findings[0])}-refute.json`, stale.verdicts)
    const batch = toFirstBatch(root, change, ['--strict'])
    for (const left of [FINDINGS_FILE, VERDICTS_FILE, `${DIMENSIONS_DIR}/language.json`]) {
      assert.ok(existsSync(join(root, left)), `precondition: nothing before the review step clears ${left}`)
    }
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
    const review = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    assert.equal(review.action, 'review')
    for (const gone of [FINDINGS_FILE, VERDICTS_FILE]) {
      assert.ok(!existsSync(join(root, gone)), `${gone} is gone before the reviewers start`)
    }
    for (const dir of [DIMENSIONS_DIR, SKEPTICS_DIR]) {
      assert.deepEqual(existsSync(join(root, dir)) ? readdirSync(join(root, dir)) : [], [], `${dir} holds nothing of an earlier run`)
    }

    // The reviewers have started writing. The step is derived again, as a driver
    // that lost it would ask: nothing this review wrote may be removed.
    writeFanout(root, { blockers: 1 })
    const written = dir => readdirSync(join(root, dir)).sort().map(name => [name, read(root, join(dir, name))])
    const before = [written(DIMENSIONS_DIR), written(SKEPTICS_DIR)]
    assert.ok(before[0].length > 0 && before[1].length > 0, 'precondition: the fixture wrote answers')
    setManifest(root, { lastThen: null })
    const again = run(root, ['run', 'next']).step
    assert.equal(again.action, 'review')
    assert.deepEqual([written(DIMENSIONS_DIR), written(SKEPTICS_DIR)], before)

    // And what it wrote is what is adjudicated.
    const round1 = finishReview(root, again).step
    assert.equal(round1.action, 'remediate')
    assert.equal(manifestOf(root).review.counts.blockers, 1, 'the earlier run\'s blocker was never counted')
  } finally {
    cleanup(root)
  }
})

for (const [label, leave] of [
  ['wrote no answer file', () => {}],
  ['wrote a file that is not JSON', (root, dimension) => file(root, `${DIMENSIONS_DIR}/${dimension}.json`, '{oops')],
  ['wrote an object with no findings list', (root, dimension) => file(root, `${DIMENSIONS_DIR}/${dimension}.json`, { dimension, summary: 'nothing to report' })],
  ['wrote an empty object', (root, dimension) => file(root, `${DIMENSIONS_DIR}/${dimension}.json`, {})]
]) {
  test(`a review whose every reviewer ${label} is recorded as not completed, and the run goes on to final verification`, () => {
    const { root, change } = repo()
    try {
      // An earlier run's clean result and its answers must not stand in for this review's.
      writeReview(root, { dismissed: 1 })
      file(root, `${DIMENSIONS_DIR}/language.json`, { dimension: 'language', findings: reviewFiles({ blockers: 1 }).findings[0].findings })
      const review = toTail(root, change, ['--strict'])
      assert.equal(review.action, 'review')
      for (const spawn of review.spawns) leave(root, spawn.label.replace(/^review-/, ''))
      const next = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
      assert.equal(next.action, 'verify-final', 'a review that did not complete does not stop the run')

      const dims = manifestOf(root).reviewDimensions
      assert.deepEqual(dims.notRun.map(d => d.name), dims.selected, JSON.stringify(dims.notRun))
      for (const d of dims.notRun) assert.match(d.reason, /\S/, `${d.name} has no reason`)
      const record = jsonAt(root, REVIEW_JSON)
      assert.equal(record.dimensions.completed, false)
      assert.deepEqual(record.dimensions.ran, [])
      assert.deepEqual(record.surviving, [], 'adjudicated as with no findings')
      assert.equal(record.counts.raised, 0, 'nothing of the earlier run was counted')
      assert.equal(manifestOf(root).reviewDimensions.completed, false)
    } finally {
      cleanup(root)
    }
  })
}

test('an answer holding an empty findings list is a dimension that ran and found nothing', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--strict'])
    writeFanout(root, {})
    const next = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    assert.equal(next.action, 'verify-final')
    assert.deepEqual(manifestOf(root).reviewDimensions.notRun, [])
    assert.ok(!hasNote(root, 'did not complete'), JSON.stringify(notesOf(root)))
    const record = jsonAt(root, REVIEW_JSON)
    assert.equal(record.dimensions.completed, true)
    assert.ok(record.dimensions.ran.length > 0)
    assert.deepEqual(record.surviving, [])
  } finally {
    cleanup(root)
  }
})

test('at close, a review that wrote no findings reads review.ran amber as not completed, never as a review that found nothing', () => {
  const { root, change } = shippedRepo()
  try {
    const review = toTail(root, change, ['--strict'])
    const verified = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    assert.equal(verified.action, 'verify-final')
    const handoffStep = run(root, [...verified.then.argv]).step
    const commit = run(root, [...handoffStep.then.argv], { results: [HANDOFF_OK] }).step
    assert.equal(commit.action, 'commit')
    const sha = realCommit(root)
    closeAt(root, sha)

    const { result } = evidenceOf(root)
    const ran = signalOf(result, 'review.ran')
    assert.equal(ran.band, 'amber')
    assert.match(ran.reason, /did not complete/)
    assert.notEqual(result.verdict, 'MERGE')
  } finally {
    cleanup(root)
  }
})

test('a remediation round that leaves no findings list keeps the blocker, records the round as not re-reviewed, and the run halts at its verdict', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--strict'])
    writeFanout(root, { blockers: 1 })
    let step = finishReview(root, review).step
    const survivors = jsonAt(root, REVIEW_JSON).surviving
    assert.equal(survivors.length, 1, 'precondition: the review left one surviving blocker')

    for (let round = 1; round <= LIMITS.remediationRounds; round++) {
      assert.equal(step.action, 'remediate', `round ${round}`)
      assert.equal(step.round, round)
      // The fixer leaves the findings file without a list in it.
      file(root, FINDINGS_FILE, { fixed: true })
      step = run(root, [...step.then.argv], { results: [{ ok: true }] }).step
      assert.ok(hasNote(root, 'not re-reviewed'), JSON.stringify(notesOf(root)))
      assert.deepEqual(jsonAt(root, REVIEW_JSON).surviving, survivors, 'the last adjudication is left as it is')
      assert.equal(manifestOf(root).remediation.blockersRemaining, 1, `round ${round} did not clear the blocker`)
    }

    assert.equal(step.action, 'verdict')
    const halted = run(root, [...step.then.argv], { results: [{ ok: true }] }).step
    assert.equal(halted.action, 'halt', 'an unresolved blocker halts the run: it does not commit')
    assert.match(halted.reason, /blocker/)
    assert.deepEqual(halted.then.argv.slice(0, 3), ['run', 'close', '--halt'])
  } finally {
    cleanup(root)
  }
})

for (const [label, spoil] of [
  ['absent', root => rmSync(join(root, REVIEW_JSON))],
  ['not JSON', root => file(root, REVIEW_JSON, '{oops')],
  ['without its surviving list', root => file(root, REVIEW_JSON, { counts: { raised: 1, surviving: 1 } })]
]) {
  test(`a round with no findings list and a last adjudication that is ${label} halts naming both files`, () => {
    const { root, change } = repo()
    try {
      const review = toTail(root, change, ['--strict'])
      writeFanout(root, { blockers: 1 })
      const round1 = finishReview(root, review).step
      assert.equal(round1.action, 'remediate')

      file(root, FINDINGS_FILE, {})
      spoil(root)
      const halted = run(root, [...round1.then.argv], { results: [{ ok: true }] }).step
      assert.equal(halted.action, 'halt')
      assert.ok(halted.reason.includes('findings.json') && halted.reason.includes('review.json'), halted.reason)
      assert.deepEqual(halted.then.argv.slice(0, 3), ['run', 'close', '--halt'])
    } finally {
      cleanup(root)
    }
  })
}

// --- a size cut of the domain reviewer's text (D20) ---------------------------

/** A living spec whose requirements cannot all fit the bound, whatever the bound is. */
function oversizedSpec() {
  const sentence = 'The guide SHALL keep this sentence as it is written. '
  const body = sentence.repeat(Math.ceil(LIMITS.maxDomainSpecChars / 2 / sentence.length))
  const extra = ['one', 'two', 'three', 'four']
    .map(
      n =>
        `\n### Requirement: The guide SHALL carry filler ${n}\n\n${body}\n\n` +
        `#### Scenario: Happy path — filler ${n} is kept\n\n- **GIVEN** the guide\n- **WHEN** it is read\n- **THEN** filler ${n} is there\n`
    )
    .join('')
  return livingSpec(ALPHA_COMMITTED, extra)
}

function oversizedDomainRepo({ graph = true, declared = false } = {}) {
  const r = repo()
  file(r.root, LIVING_SPEC_PATH, oversizedSpec())
  if (graph) file(r.root, GRAPH_PATH, graphLinking('README.md'))
  if (declared) file(r.root, `openspec/changes/${r.change}/specs/docs/guide/spec.md`, DELTA_SPEC)
  commitAll(r.root, 'fixtures')
  return r
}

/** The one banner a cut raises, checked for what it must hold and must not. */
function cutBannerOf(root) {
  const omitted = manifestOf(root).reviewDimensions.domain.omitted
  assert.ok(omitted.length > 0, 'precondition: the bound left requirements out')
  const banners = bannersWith(root, 'DOMAIN REVIEW PARTIAL')
  assert.equal(banners.length, 1, JSON.stringify(manifestOf(root).banners))
  assert.ok(banners[0].includes(`${omitted.length} requirement`), banners[0])
  assert.ok(banners[0].includes('maxDomainSpecChars'), banners[0])
  assert.ok(!banners[0].includes(String(LIMITS.maxDomainSpecChars)), 'the limit is cited by its key, never restated')
  return banners[0]
}

test('a size cut of the domain text raises one DOMAIN REVIEW PARTIAL line, naming the count and the limit by its key, once in the close summary after two rounds', () => {
  const { root, change } = oversizedDomainRepo()
  try {
    const review = toReview(root, change, ['--review'])
    const banner = cutBannerOf(root)
    assert.doesNotMatch(banner, /not mapped/, 'a graph was read, so the selection is whole')
    assert.ok(review.banners.includes(banner))

    // Two rounds: the review, then a fixing round that reviews again.
    writeFanout(root, { blockers: 1 })
    const round1 = finishReview(root, review).step
    assert.equal(round1.action, 'remediate')
    writeReview(root, {})
    run(root, [...round1.then.argv], { results: [{ ok: true }] })
    assert.deepEqual(bannersWith(root, 'DOMAIN REVIEW PARTIAL'), [banner])

    const closed = run(root, ['run', 'close'], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.equal(countOf(closed.summary, 'DOMAIN REVIEW PARTIAL'), 1, closed.summary)
    assert.ok(closed.summary.includes(banner))
  } finally {
    cleanup(root)
  }
})

test('a domain text that fits the bound raises no DOMAIN REVIEW PARTIAL banner', () => {
  const { root, change } = domainRepo()
  try {
    toReview(root, change, ['--review'])
    assert.deepEqual(manifestOf(root).reviewDimensions.domain.omitted, [])
    assert.deepEqual(bannersWith(root, 'DOMAIN REVIEW PARTIAL'), [])
  } finally {
    cleanup(root)
  }
})

test('no graph and a cut together are still one DOMAIN REVIEW PARTIAL line, and it states both', () => {
  const { root, change } = oversizedDomainRepo({ graph: false, declared: true })
  try {
    const review = toReview(root, change, ['--review'])
    const banner = cutBannerOf(root)
    assert.match(banner, /not mapped/, 'the partial selection is stated')
    assert.ok(review.banners.includes(banner))

    writeFanout(root, { dismissed: 1 })
    finishReview(root, review)
    const closed = run(root, ['run', 'close'], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.equal(countOf(closed.summary, 'DOMAIN REVIEW PARTIAL'), 1, closed.summary)
  } finally {
    cleanup(root)
  }
})

test('the ship run\'s review step writes a metrics record carrying stage code, reviewer agent and depth strict', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    writeGapReview(root, [false])
    const { code } = finishReview(root, review)
    assert.equal(code, 0)
    const dir = join(root, '.claude', 'metrics')
    const records = readdirSync(dir).filter(n => n.startsWith(`review-${change}-`))
    assert.equal(records.length, 1, `one review-metrics record expected: ${records.join(', ')}`)
    const record = JSON.parse(readFileSync(join(dir, records[0]), 'utf8'))
    assert.equal(record.stage, 'code')
    assert.equal(record.reviewer, 'agent')
    assert.equal(record.depth, 'strict')
  } finally {
    cleanup(root)
  }
})

// --- compound notes from review adjudication ---------------------------------
//
// After the review metrics are written, the adjudication derives one note per
// surviving `specGap: true` finding and appends it to docs/notes/compound.md.
// The append is non-fatal and spoken: a failure is a banner, never an exit code,
// and the commit brief names the table only when a note was appended.

const NOTES_TABLE = 'docs/notes/compound.md'

function writeGapReview(root, gaps) {
  const { findings, verdicts } = reviewFiles({ warnings: gaps.length })
  findings[0].findings.forEach((f, i) => {
    // A distinct rule per finding: appendNotes skips a row whose change, file
    // and rule repeat one already written, even within the same batch.
    f.suggestion = `fix ${f.title}`
    if (gaps[i] !== undefined) f.specGap = gaps[i]
  })
  writeFanoutFiles(root, findings, verdicts)
}

test('run reviewed appends a compound note per surviving specGap finding and carries the table onto the manifest', async () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    writeGapReview(root, [true, true, false, undefined])
    const { step, code } = finishReview(root, review)
    assert.equal(code, 0)

    const manifest = manifestOf(root)
    assert.equal(manifest.notesPath, NOTES_TABLE, 'the appended table is carried onto the manifest')
    const tablePath = join(root, NOTES_TABLE)
    assert.ok(existsSync(tablePath), 'the note table was not written')
    const { parseNotes } = await import('../../lib/notes.mjs')
    const parsed = parseNotes(readFileSync(tablePath, 'utf8'))
    assert.deepEqual(parsed.problems, [])
    assert.equal(parsed.rows.length, 2, 'one row per specGap: true survivor, none for false or absent')
    assert.deepEqual(parsed.rows.map(r => r.rule), ['fix warning 1', 'fix warning 2'], 'the rule is the finding’s suggestion')
    for (const row of parsed.rows) {
      assert.equal(row.change, change)
      assert.equal(row.file, 'README.md')
      assert.ok(manifest.runId, 'the run has an id to cite')
      assert.equal(row.source, manifest.runId, 'the source is the run id')
    }
    const banners = [...(step.banners || []), ...(manifest.banners || [])]
    assert.ok(!banners.some(b => typeof b === 'string' && b.startsWith('COMPOUND NOTES NOT WRITTEN')), JSON.stringify(banners))
  } finally {
    cleanup(root)
  }
})

test('a resumed run whose notes are already in the table still names the table to the commit brief', async () => {
  // The first attempt appended its rows, then halted before the manifest kept
  // notesPath. On resume every row dedupes as skipped; the rows' source is this
  // run's id, so the table is still the run's to commit.
  const { renderNotes } = await import('../../lib/notes.mjs')
  for (const [label, own] of [['own run', true], ['another run', false]]) {
    const { root, change } = repo()
    try {
      const review = toTail(root, change, ['--review'])
      const source = own ? manifestOf(root).runId : 'run-from-elsewhere'
      assert.ok(source, 'the run has an id before review')
      file(root, NOTES_TABLE, renderNotes([1, 2].map(n => ({
        id: `N${n}`, date: '2026-10-20', change, file: 'README.md', surprise: 's', rule: `fix warning ${n}`, source
      }))))
      writeGapReview(root, [true, true])
      const { code } = finishReview(root, review)
      assert.equal(code, 0)
      const expected = own ? NOTES_TABLE : null
      assert.equal(manifestOf(root).notesPath ?? null, expected, `${label}: notesPath`)
    } finally {
      cleanup(root)
    }
  }
})

test('run reviewed with no specGap survivor writes no table and carries no notesPath', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    writeGapReview(root, [false, undefined])
    finishReview(root, review)
    assert.ok(!existsSync(join(root, NOTES_TABLE)), 'no note was derived, so no file is created')
    assert.equal(manifestOf(root).notesPath ?? null, null)
  } finally {
    cleanup(root)
  }
})

test('a note table that cannot be written is a COMPOUND NOTES NOT WRITTEN banner and leaves the exit code alone', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    // `docs/notes` is a file, so nothing can be created beneath it.
    file(root, 'docs/notes', 'not a directory\n')
    writeGapReview(root, [true])
    const { step, code } = finishReview(root, review)
    assert.equal(code, 0, 'a lost note never changes the exit code')
    assert.notEqual(step.action, 'halt', 'a lost note never halts the run')

    const manifest = manifestOf(root)
    const banners = [...(step.banners || []), ...(manifest.banners || [])]
    assert.ok(
      banners.some(b => typeof b === 'string' && /^COMPOUND NOTES NOT WRITTEN: \S/.test(b)),
      `the lost note is named with its reason: ${JSON.stringify(banners)}`
    )
    assert.equal(manifest.notesPath ?? null, null, 'the commit brief must name no note table')
  } finally {
    cleanup(root)
  }
})

// --- the upgrade path (harden-release-upgrade-path, spec: ship/run-program) --
//
// What a run left behind under one release meets the next release's CLI here:
// a manifest that already closed, a manifest this CLI cannot read, a
// classification a previous run left, a plan stored for another format, a
// profile edited mid-run, a field an earlier release did not write, and the
// versions every run now records. Each case is a state a real root can be in
// after an upgrade, driven through the real CLI.

const PKG_VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version

/**
 * Like `run`, but accepts any exit code and keeps stderr. A refusal here is a
 * halt step, and which exit code carries it is not what these cases pin.
 */
function runAny(root, argv, { results, env } = {}) {
  const full = [...argv]
  if (results !== undefined) {
    file(root, '.claude/ship/results.json', results)
    full.push('--results', '.claude/ship/results.json')
  }
  full.push('--json')
  const r = spawnSync(process.execPath, [BIN, ...full], { cwd: root, encoding: 'utf8', env: { ...process.env, ...env } })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  let step = null
  try {
    step = r.stdout.trim() ? JSON.parse(r.stdout) : null
  } catch {
    step = null
  }
  return { step, code: r.status, stdout: r.stdout || '', stderr: r.stderr || '' }
}

/** Every file under `.claude/ship` (less `skip`), by relative path, with its bytes. */
function shipSnapshot(root, skip = []) {
  const out = {}
  const walk = rel => {
    const abs = join(root, rel)
    if (!existsSync(abs)) return
    for (const entry of readdirSync(abs, { withFileTypes: true })) {
      const next = join(rel, entry.name)
      if (entry.isDirectory()) walk(next)
      else if (!skip.includes(next)) out[next] = readFileSync(join(root, next), 'utf8')
    }
  }
  walk('.claude/ship')
  return out
}

function editManifest(root, edit) {
  const path = join(root, '.claude/ship/run.json')
  const manifest = JSON.parse(readFileSync(path, 'utf8'))
  edit(manifest)
  writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n')
  return manifest
}

const bannersOf = step => (step && Array.isArray(step.banners) ? step.banners : [])
const startsWithAny = (banners, prefix) => banners.some(b => typeof b === 'string' && b.startsWith(prefix))

const MANIFEST_REL = join('.claude', 'ship', 'run.json')

test('a run subcommand refuses a manifest that halted or closed, names the run, and writes nothing', () => {
  for (const [label, closedState, pattern] of [
    ['halted', { halted: 'task-failures' }, /already halted: task-failures/],
    ['closed', { closedAt: '2026-10-22T10:00:00.000Z' }, /already closed/]
  ]) {
    const { root, change } = repo()
    try {
      toFirstBatch(root, change)
      const manifest = editManifest(root, m => {
        Object.assign(m, closedState)
        // A close leaves no continuation behind it.
        m.lastThen = null
      })
      const before = shipSnapshot(root, [MANIFEST_REL])
      assert.ok(
        Object.keys(before).some(p => p.startsWith(join('.claude', 'ship', 'runs'))),
        'the run has a trajectory to leave alone'
      )
      assert.ok(before[join('.claude', 'ship', 'last-step.json')], 'the run has a last-step record to leave alone')

      const { step } = runAny(root, ['run', 'next'])
      assert.equal(step.action, 'halt', `${label}: ${JSON.stringify(step)}`)
      assert.ok(step.reason.includes(manifest.runId), `${label}: the refusal names the run id: ${step.reason}`)
      assert.match(step.reason, pattern, `${label}: the refusal says what state the run is in`)
      assert.match(step.reason, /interlock run start/, `${label}: the refusal names the way out`)
      assert.deepEqual(
        shipSnapshot(root, [MANIFEST_REL]),
        before,
        `${label}: a refused call changed the trajectory, last-step record or another work file`
      )
    } finally {
      cleanup(root)
    }
  }
})

test('every run subcommand but start and close refuses a closed run', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    editManifest(root, m => {
      m.halted = 'task-failures'
      m.lastThen = null
    })
    const before = shipSnapshot(root, [MANIFEST_REL])
    for (const argv of [
      ['run', 'next'],
      ['run', 'classified', '--classified', '.claude/ship/classified.json'],
      ['run', 'record-batch'],
      ['run', 'found'],
      ['run', 'reviewed'],
      ['run', 'remediated', '--round', '1']
    ]) {
      const { step } = runAny(root, argv, argv[1] === 'record-batch'
        ? { results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id))) }
        : {})
      assert.equal(step && step.action, 'halt', `${argv.join(' ')}: ${JSON.stringify(step)}`)
      assert.match(step.reason, /already halted: task-failures/, argv.join(' '))
    }
    // The results file this loop wrote is the harness's, not the CLI's.
    const after = shipSnapshot(root, [MANIFEST_REL, join('.claude', 'ship', 'results.json')])
    assert.deepEqual(after, before)
    assert.match(
      readFileSync(join(root, `openspec/changes/${change}/tasks.md`), 'utf8'),
      /- \[ \] 1\.1/,
      'a refused record-batch ticked nothing'
    )
  } finally {
    cleanup(root)
  }
})

// --- a closed run is closed once -------------------------------------------

/** Walk a lean run to its clean close and return the close step. */
function closeLeanRun(root, change) {
  const batch = toFirstBatch(root, change)
  const recorded = run(root, [...batch.then.argv], {
    results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
  }).step
  const judged = run(root, [...recorded.then.argv]).step
  return run(root, [...judged.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
}

const trajectoryLines = (root, runId) =>
  readFileSync(join(root, '.claude/ship/runs', `${runId}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))

const outcomeRows = root =>
  readFileSync(join(root, '.claude', 'learning', 'outcomes.jsonl'), 'utf8').split('\n').filter(Boolean)

test("following a closed run's refusal to its close writes nothing and keeps the original close", () => {
  const { root, change } = repo()
  try {
    const closed = closeLeanRun(root, change)
    assert.equal(closed.action, 'complete')
    const manifest = manifestOf(root)
    assert.ok(manifest.closedAt, 'the run closed')
    const runId = manifest.runId

    // A driver that called the wrong subcommand is handed the D15 refusal, whose
    // continuation is a close. It obeys.
    const refusal = runAny(root, ['run', 'next']).step
    assert.equal(refusal.action, 'halt')
    assert.deepEqual(refusal.then.argv.slice(0, 3), ['run', 'close', '--halt'])

    const before = shipSnapshot(root)
    const outcomesBefore = outcomeRows(root)
    const events = trajectoryLines(root, runId)
    assert.equal(events.filter(e => e.type === 'run-receipt').length, 1)
    assert.equal(events.filter(e => e.type === 'run-halt').length, 0)

    const followed = runAny(root, [...refusal.then.argv])
    assert.equal(followed.code, 0, 'the clean close keeps its exit code')
    assert.equal(followed.step.action, 'complete', 'a clean run is not re-listed as halted')
    assert.equal(followed.step.exitCode, 0)
    assert.equal(followed.step.summary, closed.summary, 'the close on record is what comes back')

    assert.deepEqual(shipSnapshot(root), before, 'the follow-up close wrote into .claude/ship')
    const after = trajectoryLines(root, runId)
    assert.equal(after.length, events.length, 'no event was appended to the trajectory')
    assert.equal(after.filter(e => e.type === 'run-receipt').length, 1)
    assert.equal(after.filter(e => e.type === 'run-halt').length, 0)
    assert.deepEqual(outcomeRows(root), outcomesBefore, 'the outcomes corpus gained no row')
    assert.equal(outcomesBefore.length, 1)
    const again = manifestOf(root)
    assert.equal(again.closedAt, manifest.closedAt)
    assert.equal(again.halted ?? null, null, 'the reason the refusal supplied was not recorded')
    assert.equal(again.seq, manifest.seq, 'the replay was not numbered')
    assert.equal(run(root, ['run-log', 'check', '--run-id', runId], { expectExit: 0 }).code, 0)
  } finally {
    cleanup(root)
  }
})

test('a close that halted the run keeps its reason when the run is closed again', () => {
  const { root, change } = repo()
  try {
    toFirstBatch(root, change)
    const first = run(root, ['run', 'close', '--halt', 'task-failures'], { expectExit: 1 }).step
    assert.equal(first.action, 'halt')
    const manifest = manifestOf(root)
    assert.equal(manifest.halted, 'task-failures')
    const before = shipSnapshot(root)
    const outcomesBefore = outcomeRows(root)

    const refusal = runAny(root, ['run', 'next']).step
    const followed = runAny(root, [...refusal.then.argv])
    assert.equal(followed.code, 1, 'the original close exited 1 and so does its replay')
    assert.equal(followed.step.exitCode, 1)
    assert.match(followed.step.summary, /task-failures/)
    assert.doesNotMatch(followed.step.summary, new RegExp(refusal.reason.slice(0, 30)))

    assert.deepEqual(shipSnapshot(root), before)
    assert.deepEqual(outcomeRows(root), outcomesBefore)
    assert.equal(manifestOf(root).halted, 'task-failures', 'the original halt reason is kept')
    assert.equal(manifestOf(root).closedAt, manifest.closedAt)
    const events = trajectoryLines(root, manifest.runId)
    assert.equal(events.filter(e => e.type === 'run-receipt').length, 1)
    assert.equal(events.filter(e => e.type === 'run-halt').length, 1)
  } finally {
    cleanup(root)
  }
})

test('a second plain run close on a closed run writes nothing', () => {
  const { root, change } = repo()
  try {
    const closed = closeLeanRun(root, change)
    const before = shipSnapshot(root)
    const manifestBefore = readFileSync(join(root, MANIFEST_REL), 'utf8')
    const outcomesBefore = outcomeRows(root)

    const second = run(root, ['run', 'close']).step
    assert.equal(second.action, 'complete')
    assert.equal(second.exitCode, 0)
    assert.equal(second.summary, closed.summary)
    assert.deepEqual(shipSnapshot(root), before)
    assert.equal(readFileSync(join(root, MANIFEST_REL), 'utf8'), manifestBefore)
    assert.deepEqual(outcomeRows(root), outcomesBefore)
  } finally {
    cleanup(root)
  }
})

test('closing a closed run again clears a stage marker that outlived the close, and records nothing else', () => {
  const { root, change } = repo()
  try {
    const closed = closeLeanRun(root, change)
    const manifestBefore = readFileSync(join(root, MANIFEST_REL), 'utf8')
    const lastCloseBefore = readFileSync(join(root, '.claude/ship/last-close.json'), 'utf8')
    const outcomesBefore = outcomeRows(root)
    // A lingering worker rewrote the marker after the close, with a live pid.
    writeStage(change, 'commit', { root, pid: process.pid })
    const marker = stagePath(change, root)
    assert.ok(existsSync(marker))

    const replay = runAny(root, ['run', 'close', '--halt', 'clear the guard'])
    assert.equal(replay.code, 0, 'the clean close keeps its exit code')
    assert.equal(replay.step.summary, closed.summary, 'the close on record is what comes back')
    assert.equal(existsSync(marker), false, 'the marker no longer arms the commit guard')
    assert.ok(
      bannersOf(replay.step).some(b => b.startsWith('STAGE MARKER CLEARED:') && b.includes(`.claude/ship/${change}/`)),
      JSON.stringify(replay.step.banners)
    )
    assert.equal(readFileSync(join(root, MANIFEST_REL), 'utf8'), manifestBefore, 'the manifest was rewritten')
    assert.equal(readFileSync(join(root, '.claude/ship/last-close.json'), 'utf8'), lastCloseBefore, 'the close copy was rewritten')
    assert.deepEqual(outcomeRows(root), outcomesBefore)
  } finally {
    cleanup(root)
  }
})

test('a closed run whose close copy is lost says so, records nothing, and does not read as success', () => {
  const { root, change } = repo()
  try {
    const closed = closeLeanRun(root, change)
    const manifest = manifestOf(root)
    rmSync(join(root, '.claude/ship/last-close.json'))
    const before = shipSnapshot(root)
    const outcomesBefore = outcomeRows(root)

    const replay = runAny(root, ['run', 'close'])
    assert.equal(replay.step.exitCode, 1, 'an unknown original exit code is not reported as success')
    assert.equal(replay.code, 1)
    assert.ok(
      bannersOf(replay.step).some(b => b.startsWith('CLOSE ALREADY RECORDED:') && b.includes(manifest.closedAt)),
      JSON.stringify(replay.step.banners)
    )
    assert.ok(startsWithAny(bannersOf(replay.step), 'ORIGINAL CLOSE UNAVAILABLE:'))
    assert.match(replay.step.summary, /already closed at/)
    assert.ok(replay.step.summary.includes(manifest.closedAt))
    assert.doesNotMatch(replay.step.summary, /No commit is on record for this run\.|^ {2}(agent|person): /m, 'closeAlreadyOnRecord summary is unchanged (ship/close-summary)')
    assert.notEqual(replay.step.summary, closed.summary)

    // The only thing the CLI may write is the copy of this very output.
    const after = shipSnapshot(root, [join('.claude', 'ship', 'last-close.json')])
    for (const [path, body] of Object.entries(before)) assert.equal(after[path], body, path)
    assert.deepEqual(outcomeRows(root), outcomesBefore)
    assert.equal(manifestOf(root).closedAt, manifest.closedAt)
    assert.equal(
      trajectoryLines(root, manifest.runId).filter(e => e.type === 'run-receipt').length,
      1
    )
  } finally {
    cleanup(root)
  }
})

test('run start after a halted run begins a new run as before', () => {
  const { root, change } = repo()
  try {
    toFirstBatch(root, change)
    editManifest(root, m => {
      m.halted = 'task-failures'
      m.lastThen = null
    })
    const { step } = runAny(root, ['run', 'start', '--change', change])
    assert.notEqual(step.action, 'halt', JSON.stringify(step))
    assert.equal(manifestOf(root).halted ?? null, null, 'the new manifest is not a halted one')
  } finally {
    cleanup(root)
  }
})

test('a manifest tagged by another CLI is named with both tags and the version, never as a missing start', () => {
  const { root, change } = repo()
  try {
    toFirstBatch(root, change)
    editManifest(root, m => {
      m.schema = 'interlock.run/2'
    })
    const { step } = runAny(root, ['run', 'next'])
    assert.equal(step.action, 'halt')
    assert.ok(step.reason.includes('interlock.run/2'), step.reason)
    assert.ok(step.reason.includes('interlock.run/1'), step.reason)
    assert.ok(step.reason.includes(PKG_VERSION), `the halt names the CLI's own version: ${step.reason}`)
    assert.ok(step.reason.includes(MANIFEST_REL), `the halt names the file: ${step.reason}`)
    assert.doesNotMatch(step.reason, /reached without/, 'a manifest that exists is not a missing start')
  } finally {
    cleanup(root)
  }
})

test('a manifest that cannot be parsed is named unreadable, not absent', () => {
  const { root, change } = repo()
  try {
    toFirstBatch(root, change)
    writeFileSync(join(root, MANIFEST_REL), '{"schema": "interlock.run/1", "change": ')
    const { step } = runAny(root, ['run', 'next'])
    assert.equal(step.action, 'halt')
    assert.match(step.reason, /unreadable/i, step.reason)
    assert.ok(step.reason.includes(MANIFEST_REL), `the halt names the file: ${step.reason}`)
    assert.doesNotMatch(step.reason, /reached without/, 'a manifest that exists is not a missing start')
  } finally {
    cleanup(root)
  }
})

test('closing an unparseable manifest carries neither the no-commit line nor the pick-up steps', () => {
  const { root, change } = repo()
  try {
    toFirstBatch(root, change)
    writeFileSync(join(root, MANIFEST_REL), '{"schema": "interlock.run/1", "change": ')
    const closed = runAny(root, ['run', 'close', '--halt', 'x'])
    const text = closed.stdout + closed.stderr
    assert.match(text, /SHIP HALTED/, text)
    assert.doesNotMatch(text, /No commit is on record for this run\.|^ {2}(agent|person): /m, 'closeUnusableManifest (unparseable) summary is unchanged (ship/close-summary)')
  } finally {
    cleanup(root)
  }
})

test('closing a foreign run leaves its manifest and stage marker as they were and names the marker', () => {
  const { root, change } = repo()
  try {
    toFirstBatch(root, change)
    writeStage(change, 'commit', { root, pid: process.pid })
    editManifest(root, m => {
      m.schema = 'interlock.run/2'
    })
    const marker = stagePath(change, root)
    const manifestBefore = readFileSync(join(root, MANIFEST_REL), 'utf8')
    const markerBefore = readFileSync(marker, 'utf8')

    const closed = runAny(root, ['run', 'close', '--halt', 'x'])
    const text = closed.stdout + closed.stderr
    assert.ok(text.includes('interlock.run/2'), `the close names the foreign tag: ${text}`)
    assert.ok(text.includes(stagePath(change, '.')), `the close names the marker that still blocks a commit: ${text}`)
    assert.doesNotMatch(text, /No commit is on record for this run\.|^ {2}(agent|person): /m, 'closeUnusableManifest (foreign) summary is unchanged (ship/close-summary)')
    assert.equal(readFileSync(join(root, MANIFEST_REL), 'utf8'), manifestBefore, 'the foreign manifest was rewritten')
    assert.equal(readFileSync(marker, 'utf8'), markerBefore, 'the stage marker was cleared or rewritten')
  } finally {
    cleanup(root)
  }
})

test('run start removes a classification an earlier run left, says so, and the next classify halts naming it', () => {
  const { root, change } = repo()
  try {
    const leftover = join(root, '.claude/ship/classified.json')
    file(root, '.claude/ship/classified.json', CLASSIFIED)
    const started = run(root, ['run', 'start', '--change', change]).step
    assert.equal(started.action, 'classify')
    const banner = bannersOf(started).find(b => typeof b === 'string' && b.startsWith('STALE CLASSIFICATION REMOVED'))
    assert.ok(banner, `a removed classification is a banner, never silence: ${JSON.stringify(started.banners)}`)
    assert.ok(banner.includes('.claude/ship/classified.json'), banner)
    assert.match(banner, /written \d{4}-\d\d-\d\dT/, 'the banner says when the file was written')
    assert.equal(existsSync(leftover), false, 'the stale file is gone')

    // A planner that writes nothing then meets the existing halt, naming the file.
    const halted = runAny(root, [...started.then.argv])
    assert.equal(halted.step.action, 'halt')
    assert.ok(halted.step.reason.includes('.claude/ship/classified.json'), halted.step.reason)
  } finally {
    cleanup(root)
  }
})

test('run start with no classification on disk raises no stale-classification banner', () => {
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    assert.equal(startsWithAny(bannersOf(started), 'STALE CLASSIFICATION REMOVED'), false)
  } finally {
    cleanup(root)
  }
})

test('a stored plan from another format is a PLAN REBUILT banner on the start step; a first run and a reused plan carry none', () => {
  const { root, change } = repo()
  try {
    const first = run(root, ['run', 'start', '--change', change]).step
    assert.equal(startsWithAny(bannersOf(first), 'PLAN REBUILT'), false, 'a first run has no stored plan')
    file(root, '.claude/ship/classified.json', CLASSIFIED)
    run(root, [...first.then.argv])
    const fingerprintPath = join(root, '.claude/ship/plan-fingerprint.json')
    assert.ok(existsSync(fingerprintPath), 'classifying stored the plan and its fingerprint')

    const reused = run(root, ['run', 'start', '--change', change]).step
    assert.equal(startsWithAny(bannersOf(reused), 'PLAN REBUILT'), false, 'a reused plan is not a rebuilt one')

    const stored = JSON.parse(readFileSync(fingerprintPath, 'utf8'))
    assert.notEqual(stored.planFormat, 'interlock.ship-plan/4', 'the tampered value must differ from the real one')
    writeFileSync(fingerprintPath, JSON.stringify({ ...stored, planFormat: 'interlock.ship-plan/4' }, null, 2) + '\n')
    const rebuilt = run(root, ['run', 'start', '--change', change]).step
    const banner = bannersOf(rebuilt).find(b => typeof b === 'string' && b.startsWith('PLAN REBUILT'))
    assert.ok(banner, `a plan that was not reused is named on the start step: ${JSON.stringify(rebuilt.banners)}`)
    assert.ok(banner.startsWith('PLAN REBUILT (plan-format-changed)'), banner)
    assert.match(banner, /dispatched again/, 'the banner says what the rebuild costs')
    assert.equal(rebuilt.action, 'classify', 'the rebuilt plan is planned afresh')
  } finally {
    cleanup(root)
  }
})

// A profile whose unit timeout is a string: valid JSON, a command that would run,
// and a field `validateProfile` throws on only once something reads it.
const STRING_TIMEOUT_PROFILE = {
  version: 1,
  unit: { command: 'node --test', cwd: '.', single_file: 'node --test <path>', timeout_ms: '120000' }
}

test('run start halts naming an invalid test profile before any step is emitted', () => {
  const { root, change } = repo()
  try {
    file(root, PROFILE_PATH, STRING_TIMEOUT_PROFILE)
    const { step } = runAny(root, ['run', 'start', '--change', change])
    assert.equal(step.action, 'halt', JSON.stringify(step))
    assert.ok(step.reason.includes('profile.json'), `the halt names the profile: ${step.reason}`)
    assert.match(step.reason, /timeout_ms/, 'the halt names the first problem')
    assert.equal(step.spawns.length, 0, 'no planner was spawned over an invalid profile')
  } finally {
    cleanup(root)
  }
})

test('run start halts naming a test profile that exists but does not parse, as the doctor fails it', () => {
  const { root, change } = repo()
  try {
    const broken = '{"version": 1, "unit": {"command": "node --test", '
    file(root, PROFILE_PATH, broken)
    const { step } = runAny(root, ['run', 'start', '--change', change])
    assert.equal(step.action, 'halt', JSON.stringify(step))
    assert.ok(step.reason.includes(PROFILE_PATH), `the halt names the profile path: ${step.reason}`)
    assert.match(step.reason, /does not parse: .+/, 'the halt carries the parse error')
    assert.equal(step.spawns.length, 0, 'no planner was spawned over an unparseable profile')
    assert.equal(readFileSync(join(root, PROFILE_PATH), 'utf8'), broken, 'the profile was left as it was')
  } finally {
    cleanup(root)
  }
})

test('run start halts on a profile that holds the JSON literal null, and still starts with no profile at all', () => {
  const nullProfile = repo()
  try {
    file(nullProfile.root, PROFILE_PATH, 'null')
    const { step } = runAny(nullProfile.root, ['run', 'start', '--change', nullProfile.change])
    assert.equal(step.action, 'halt', JSON.stringify(step))
    assert.match(step.reason, /holds null/)
  } finally {
    cleanup(nullProfile.root)
  }
  const absent = repo()
  try {
    assert.equal(existsSync(join(absent.root, PROFILE_PATH)), false)
    const { step } = runAny(absent.root, ['run', 'start', '--change', absent.change])
    assert.equal(step.action, 'classify', 'an absent profile is not this check')
  } finally {
    cleanup(absent.root)
  }
})

test('a profile made unparseable between classify and record-batch halts the record with nothing recorded', () => {
  const { root, change } = repo()
  try {
    file(root, PROFILE_PATH, {
      version: 1,
      unit: { command: 'node --test', cwd: '.', single_file: 'node --test <path>' }
    })
    const batch = toFirstBatch(root, change)
    file(root, PROFILE_PATH, '{ not json')
    const tasksPath = join(root, `openspec/changes/${change}/tasks.md`)
    const tasksBefore = readFileSync(tasksPath, 'utf8')
    const { step } = runAny(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    })
    assert.equal(step.action, 'halt', JSON.stringify(step))
    assert.match(step.reason, /does not parse/)
    assert.ok(step.reason.includes('profile.json'))
    assert.equal(readFileSync(tasksPath, 'utf8'), tasksBefore, 'a task was ticked')
  } finally {
    cleanup(root)
  }
})

test('a profile made invalid between classify and record-batch halts the record with nothing recorded', () => {
  const { root, change } = repo()
  try {
    file(root, PROFILE_PATH, {
      version: 1,
      unit: { command: 'node --test', cwd: '.', single_file: 'node --test <path>' }
    })
    const batch = toFirstBatch(root, change)
    assert.equal(batch.action, 'run-batch')

    file(root, PROFILE_PATH, STRING_TIMEOUT_PROFILE)
    const tasksPath = join(root, `openspec/changes/${change}/tasks.md`)
    const trajectory = join(root, '.claude/ship/runs', `${manifestOf(root).runId}.jsonl`)
    const stateBefore = readFileSync(join(root, '.claude/ship/state.json'), 'utf8')
    const tasksBefore = readFileSync(tasksPath, 'utf8')
    const trajectoryBefore = readFileSync(trajectory, 'utf8')

    const { step, stderr } = runAny(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    })
    assert.ok(step, `record-batch printed no step; it threw after recording: ${stderr}`)
    assert.equal(step.action, 'halt', JSON.stringify(step))
    assert.ok(step.reason.includes('profile.json'), `the halt names the profile: ${step.reason}`)
    assert.match(step.reason, /timeout_ms/)
    assert.deepEqual(step.then.argv.slice(0, 2), ['run', 'close'], 'the next call is the close')

    assert.equal(readFileSync(tasksPath, 'utf8'), tasksBefore, 'a task was ticked')
    assert.equal(readFileSync(join(root, '.claude/ship/state.json'), 'utf8'), stateBefore, 'the run state advanced')
    assert.equal(readFileSync(trajectory, 'utf8'), trajectoryBefore, 'a trajectory line was written')
  } finally {
    cleanup(root)
  }
})

test('a manifest written before the verify budget existed raises MANIFEST FIELD DEFAULTED once, across subcommands', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    editManifest(root, m => {
      delete m.verifyBudget
    })
    const recorded = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    const judged = run(root, [...recorded.then.argv]).step

    const raised = [recorded, judged]
      .flatMap(bannersOf)
      .filter(b => typeof b === 'string' && b.startsWith('MANIFEST FIELD DEFAULTED'))
    assert.equal(raised.length, 1, `raised once per run per field: ${JSON.stringify(raised)}`)
    assert.match(raised[0], /verifyBudget/, 'the banner names the field')
    assert.match(raised[0], /using \S/, 'the banner names the default it used')
    assert.equal(
      startsWithAny(bannersOf(recorded), 'MANIFEST FIELD DEFAULTED'),
      true,
      'the first subcommand to read the manifest raises it'
    )
  } finally {
    cleanup(root)
  }
})

test('a manifest written before the state home was recorded raises MANIFEST FIELD DEFAULTED for it', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    editManifest(root, m => {
      delete m.stateHome
    })
    const recorded = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    const raised = bannersOf(recorded).filter(b => typeof b === 'string' && b.startsWith('MANIFEST FIELD DEFAULTED'))
    assert.equal(raised.length, 1, JSON.stringify(recorded.banners))
    assert.match(raised[0], /stateHome/)
  } finally {
    cleanup(root)
  }
})

test('a manifest this release wrote raises no MANIFEST FIELD DEFAULTED across a whole run', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change)
    const recorded = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    const judged = run(root, [...recorded.then.argv]).step
    const closed = run(root, [...judged.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
    for (const step of [batch, recorded, judged, closed]) {
      assert.equal(startsWithAny(bannersOf(step), 'MANIFEST FIELD DEFAULTED'), false, JSON.stringify(step.banners))
    }
    assert.doesNotMatch(closed.summary, /MANIFEST FIELD DEFAULTED/)
  } finally {
    cleanup(root)
  }
})

/** A plugin directory holding only the manifest `pluginVersionAt` reads. */
function pluginDirAt(version) {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-plugin-'))
  file(dir, '.claude-plugin/plugin.json', { name: 'interlock', version })
  return dir
}

test('the manifest records the CLI version and path, and every emitted step carries the CLI version', () => {
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    const manifest = manifestOf(root)
    assert.equal(manifest.cli.version, PKG_VERSION)
    assert.equal(manifest.cli.path, realpathSync(BIN), 'the path is the realpath of the running cli/interlock')
    assert.equal(manifest.plugin, null, 'no plugin root was given, so none is claimed')
    assert.equal(startsWithAny(bannersOf(started), 'CLI VERSION SKEW'), false)

    file(root, '.claude/ship/classified.json', CLASSIFIED)
    const batch = run(root, [...started.then.argv]).step
    const recorded = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    const judged = run(root, [...recorded.then.argv]).step
    const closed = run(root, [...judged.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
    for (const step of [started, batch, recorded, judged, closed]) {
      assert.equal(step.cliVersion, PKG_VERSION, `${step.action} step carries the CLI version`)
    }
    const last = shipFile(root, 'last-step.json')
    assert.equal(last.cliVersion, PKG_VERSION, 'the stored copy of a step carries it too')
  } finally {
    cleanup(root)
  }
})

test('--plugin-root naming a different version raises CLI VERSION SKEW with both versions and records the plugin', () => {
  const { root, change } = repo()
  const plugin = pluginDirAt('0.0.1')
  try {
    const started = run(root, ['run', 'start', '--change', change, '--plugin-root', plugin]).step
    const banner = bannersOf(started).find(b => typeof b === 'string' && b.startsWith('CLI VERSION SKEW'))
    assert.ok(banner, JSON.stringify(started.banners))
    assert.ok(banner.includes(PKG_VERSION), `the banner names the CLI's version: ${banner}`)
    assert.ok(banner.includes('0.0.1'), `the banner names the plugin's version: ${banner}`)
    assert.ok(banner.includes(realpathSync(BIN)), `the banner names the CLI's path: ${banner}`)
    assert.ok(banner.includes(plugin) || banner.includes(realpathSync(plugin)), `the banner names the plugin root: ${banner}`)

    const manifest = manifestOf(root)
    assert.equal(manifest.cli.version, PKG_VERSION)
    assert.equal(manifest.plugin.version, '0.0.1')
    assert.ok([plugin, realpathSync(plugin)].includes(manifest.plugin.root), JSON.stringify(manifest.plugin))
    assert.equal(
      banner,
      `CLI VERSION SKEW: this run's interlock is ${PKG_VERSION} (${realpathSync(BIN)}), the plugin is ` +
        // Pins distribution/npm-package: every package-manager command a shipped text spells is the long form (`--location=global`), not `-g`.
        `0.0.1 (${manifest.plugin.root}) — install the matching CLI (npm install --location=global @renzrollon/interlock@0.0.1) ` +
        'or expect behaviour the plugin does not describe',
      'the skew banner is pinned in full, not only by its parts'
    )
  } finally {
    rmSync(plugin, { recursive: true, force: true })
    cleanup(root)
  }
})

test('--plugin-root naming the CLI\'s own version records the plugin and raises no skew', () => {
  const { root, change } = repo()
  const plugin = pluginDirAt(PKG_VERSION)
  try {
    const started = run(root, ['run', 'start', '--change', change, '--plugin-root', plugin]).step
    assert.equal(startsWithAny(bannersOf(started), 'CLI VERSION SKEW'), false, JSON.stringify(started.banners))
    assert.equal(manifestOf(root).plugin.version, PKG_VERSION)
  } finally {
    rmSync(plugin, { recursive: true, force: true })
    cleanup(root)
  }
})

test('--plugin-root naming a directory with no readable plugin manifest raises no skew and does not fail the start', () => {
  const { root, change } = repo()
  const empty = mkdtempSync(join(tmpdir(), 'interlock-no-plugin-'))
  try {
    const started = run(root, ['run', 'start', '--change', change, '--plugin-root', empty]).step
    assert.equal(started.action, 'classify')
    assert.equal(startsWithAny(bannersOf(started), 'CLI VERSION SKEW'), false, JSON.stringify(started.banners))
    // The check that could not run is spoken, with the path it looked at, never passed over.
    const recordedRoot = manifestOf(root).plugin.root
    assert.ok([empty, realpathSync(empty)].includes(recordedRoot), recordedRoot)
    assert.deepEqual(
      bannersOf(started).filter(b => typeof b === 'string' && b.startsWith('PLUGIN VERSION UNREADABLE')),
      [
        `PLUGIN VERSION UNREADABLE: no version in ${join(recordedRoot, '.claude-plugin', 'plugin.json')} — ` +
          'whether this interlock matches the plugin was not checked'
      ],
      JSON.stringify(started.banners)
    )
  } finally {
    rmSync(empty, { recursive: true, force: true })
    cleanup(root)
  }
})

test('a Workflow start given no --plugin-root says the version check did not run; a runner start and a given root do not', () => {
  const NOT_CHECKED = 'PLUGIN VERSION NOT CHECKED: run start was given no --plugin-root'
  const bare = repo()
  try {
    const started = startWorkflow(bare.root, bare.change)
    assert.equal(started.action, 'classify')
    assert.ok(bannersOf(started).includes(NOT_CHECKED), JSON.stringify(started.banners))
    assert.equal(manifestOf(bare.root).plugin, null)
  } finally {
    cleanup(bare.root)
  }
  const given = repo()
  const plugin = pluginDirAt(PKG_VERSION)
  try {
    const started = run(given.root, ['run', 'start', '--change', given.change, '--host', 'workflow', '--plugin-root', plugin], {
      env: workflowEnv()
    }).step
    assert.equal(startsWithAny(bannersOf(started), 'PLUGIN VERSION NOT CHECKED'), false, JSON.stringify(started.banners))
  } finally {
    rmSync(plugin, { recursive: true, force: true })
    cleanup(given.root)
  }
  const runner = repo()
  try {
    const started = run(runner.root, ['run', 'start', '--change', runner.change]).step
    assert.equal(startsWithAny(bannersOf(started), 'PLUGIN VERSION NOT CHECKED'), false, JSON.stringify(started.banners))
  } finally {
    cleanup(runner.root)
  }
})

// --- Claude Code's advisor tool, recorded at start and counted at close -------
//
// (replace-subagent-advisors-with-advisor-tool: "Where the run speaks",
// "Briefings ask for no consult", "Counting consults".) The tool is the user's to
// turn on; the run reads whether it is, says so, and counts what it can see.

/** A fresh HOME with no settings, so a developer's own `~/.claude/settings.json` cannot move a result. */
function emptyHome() {
  return mkdtempSync(join(tmpdir(), 'interlock-home-'))
}

const advisorNotesOf = notes => (notes || []).filter(n => /^ADVISOR /.test(String(n)))

/** `run start --host workflow` with the given project settings text (or none), returning the manifest. */
function startWithProjectSettings(settingsText, env = {}) {
  const home = emptyHome()
  const { root, change } = repo()
  try {
    if (settingsText !== undefined) file(root, '.claude/settings.json', settingsText)
    startWorkflow(root, change, { env: { HOME: home, CLAUDE_CODE_DISABLE_ADVISOR_TOOL: undefined, ...env } })
    return manifestOf(root)
  } finally {
    cleanup(root)
    cleanup(home)
  }
}

test('run start records a configured advisor on the manifest and speaks it as a note, never a banner', () => {
  const manifest = startWithProjectSettings({ advisorModel: 'opus' })
  assert.deepEqual(manifest.hostEnv.advisor, { scopes: ['project'], unreadable: [], disabled: false })
  const notes = advisorNotesOf(manifest.notes)
  assert.equal(notes.length, 1, JSON.stringify(manifest.notes))
  assert.match(notes[0], /^ADVISOR CONFIGURED \(project\): /)
  assert.match(notes[0], /consults are counted per lane/)
  assert.match(notes[0], /the advice is not recorded/)
  assert.match(notes[0], /its spend is not established/)
  assert.ok(!manifest.banners.some(b => /ADVISOR/.test(b)), 'an operator\'s choice is not a degradation')
  assert.ok(!JSON.stringify(manifest.hostEnv).includes('opus'), 'the configured value is never recorded')
})

test('run start says the advisor is disabled when the environment turns the tool off', () => {
  const manifest = startWithProjectSettings({ advisorModel: 'opus' }, { CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1' })
  assert.equal(manifest.hostEnv.advisor.disabled, true)
  assert.deepEqual(advisorNotesOf(manifest.notes), [
    'ADVISOR DISABLED: CLAUDE_CODE_DISABLE_ADVISOR_TOOL is set, so advisorModel in project is ignored'
  ])
})

test('run start names an unreadable settings file and carries on', () => {
  const manifest = startWithProjectSettings('{ not json')
  assert.deepEqual(manifest.hostEnv.advisor.scopes, [])
  assert.equal(manifest.hostEnv.advisor.unreadable.length, 1)
  assert.equal(manifest.hostEnv.advisor.unreadable[0].scope, 'project')
  const notes = advisorNotesOf(manifest.notes)
  assert.equal(notes.length, 1, JSON.stringify(manifest.notes))
  assert.match(notes[0], /^ADVISOR CONFIGURATION NOT READ: project settings \(/)
})

test('run start says nothing about an advisor that is not set, and records the empty observation', () => {
  for (const settings of [undefined, { model: 'sonnet' }]) {
    const manifest = startWithProjectSettings(settings)
    assert.deepEqual(manifest.hostEnv.advisor, { scopes: [], unreadable: [], disabled: false })
    assert.deepEqual(advisorNotesOf(manifest.notes), [])
  }
})

test('decideHostEnvironment appends advisor notes from the recorded observation and none without one', () => {
  const base = observeClaudeEnv({}, { version: '2.1.288', cpuCount: 4 })
  assert.deepEqual(advisorNotesOf(decideHostEnvironment(base).notes), [])
  const configured = decideHostEnvironment({ ...base, advisor: { scopes: ['user', 'project'], unreadable: [], disabled: false } })
  assert.match(advisorNotesOf(configured.notes)[0], /^ADVISOR CONFIGURED \(user, project\): .*counted per lane/)
  const disabled = decideHostEnvironment({ ...base, advisor: { scopes: ['user'], unreadable: [], disabled: true } })
  assert.match(advisorNotesOf(disabled.notes)[0], /^ADVISOR DISABLED: /)
  const unreadable = decideHostEnvironment({
    ...base,
    advisor: { scopes: [], unreadable: [{ scope: 'local', reason: 'EACCES' }], disabled: false }
  })
  assert.deepEqual(advisorNotesOf(unreadable.notes), ['ADVISOR CONFIGURATION NOT READ: local settings (EACCES)'])
  assert.equal(decideHostEnvironment(base).banners.length, decideHostEnvironment({ ...base, advisor: configured }).banners.length)
})

/**
 * The implementer lanes and the remediation lane of one strict Workflow-host run,
 * as the briefings the program wrote for them. Everything that could differ
 * between two runs of the same change other than the advisor is held fixed.
 */
function strictBriefings(configured) {
  const home = emptyHome()
  const { root, change } = repo()
  const env = workflowEnv({ env: { HOME: home, CLAUDE_CODE_DISABLE_ADVISOR_TOOL: undefined } })
  try {
    if (configured) file(root, '.claude/settings.json', { advisorModel: 'opus' })
    const batch = startWithHost(root, change, 'workflow', { worktree: 'runtime' }, ['--strict'], CLASSIFIED, { env })
    assert.equal(batch.action, 'run-batch')
    assert.equal(
      manifestOf(root).hostEnv.advisor.scopes.length > 0,
      configured,
      'the manifest records what the fixture configured'
    )
    const grab = spawns =>
      spawns.map(sp => ({
        kind: sp.kind,
        label: sp.label,
        promptSha256: sp.promptSha256,
        prompt: sp.prompt,
        file: readFileSync(join(root, sp.promptPath), 'utf8').split(root).join('<root>')
      }))
    const implementers = grab(batch.spawns)
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
    const review = step0(root, [...batch.then.argv], {
      results: pendingLanes(root).map(lane => laneOk(lane.map(t => t.id))),
      env
    })
    assert.equal(review.action, 'review')
    writeFanout(root, { blockers: 1 })
    const found = step0(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })), env })
    assert.equal(found.action, 'skeptics')
    const remediate = step0(root, [...found.then.argv], { results: found.spawns.map(() => ({ ok: true })), env })
    assert.equal(remediate.action, 'remediate')
    return { implementers, remediation: grab(remediate.spawns) }
  } finally {
    cleanup(root)
    cleanup(home)
  }
}

test('a configured run emits byte-identical implementer and remediation briefings, with equal bootstrap hashes', () => {
  const plain = strictBriefings(false)
  const configured = strictBriefings(true)
  assert.ok(plain.implementers.length >= 1 && plain.remediation.length === 1)
  assert.deepEqual(configured.implementers, plain.implementers)
  assert.deepEqual(configured.remediation, plain.remediation)
  for (const lane of [...plain.implementers, ...plain.remediation]) {
    assert.match(lane.promptSha256, /^[0-9a-f]{64}$/)
    assert.doesNotMatch(lane.file, /advisor/i, 'no briefing asks a lane to consult an advisor')
  }
})

const configure = root => file(root, '.claude/settings.json', { advisorModel: 'opus' })
const lineOf = summary => (summary.match(/^ {2}advisor consults: .*$/m) || [null])[0]
const walk = (configured, plant) => {
  const home = emptyHome()
  const r = workflowThroughWaves({
    setup: configured ? configure : undefined,
    env: { HOME: home, CLAUDE_CODE_DISABLE_ADVISOR_TOOL: undefined }
  })
  try {
    plantJoined(r, plant)
    const closed = closeWorkflow(r)
    assert.equal(closed.code, 0, closed.stderr)
    return closed.step
  } finally {
    cleanup(r.root)
    cleanup(home)
  }
}

test('the close sums consults over the lanes and says how many lanes', () => {
  const step = walk(true, { advisor: i => [1, 2, 0][i] })
  assert.equal(lineOf(step.summary), '  advisor consults: 3 across 3 lanes')
  assert.deepEqual(step.advisorConsults, { count: 3, lanes: 3, unrecorded: 0 })
})

test('an unconfigured run that consulted anyway still prints the count', () => {
  const step = walk(false, { advisor: i => [0, 0, 4][i] })
  assert.equal(lineOf(step.summary), '  advisor consults: 4 across 3 lanes')
  assert.deepEqual(step.advisorConsults, { count: 4, lanes: 3, unrecorded: 0 })
})

test('a lane with no recorded transcript makes the count not established, never zero', () => {
  const step = walk(true, { skip: [1], advisor: () => 0 })
  assert.equal(lineOf(step.summary), '  advisor consults: not established (1 of 3 lanes unrecorded)')
  assert.deepEqual(step.advisorConsults, { count: null, lanes: 3, unrecorded: 1 })
  assert.doesNotMatch(step.summary, /advisor consults: 0/)
})

test('a lane whose transcript did not parse, or whose record predates the field, is unrecorded', () => {
  const unparsed = walk(true, { advisor: i => (i === 0 ? null : 2) })
  assert.equal(lineOf(unparsed.summary), '  advisor consults: not established (1 of 3 lanes unrecorded)')
  assert.deepEqual(unparsed.advisorConsults, { count: null, lanes: 3, unrecorded: 1 })
  const old = walk(true, { advisor: () => undefined })
  assert.equal(lineOf(old.summary), '  advisor consults: not established (3 of 3 lanes unrecorded)')
  assert.deepEqual(old.advisorConsults, { count: null, lanes: 3, unrecorded: 3 })
})

test('every lane parsed and no consult recognized is not established, never 0', () => {
  const step = walk(true, { advisor: () => 0 })
  assert.equal(lineOf(step.summary), '  advisor consults: not established (none recognized in 3 lanes)')
  assert.deepEqual(step.advisorConsults, { count: null, lanes: 3, unrecorded: 0 })
  assert.doesNotMatch(step.summary, /advisor consults: 0/)
})

test('an unconfigured run with no consults carries no advisor line and no field', () => {
  const step = walk(false, { advisor: () => 0 })
  assert.equal(lineOf(step.summary), null)
  assert.ok(!('advisorConsults' in step), JSON.stringify(Object.keys(step)))
  const unrecorded = walk(false, { skip: [0] })
  assert.equal(lineOf(unrecorded.summary), null)
  assert.ok(!('advisorConsults' in unrecorded))
})

// --- the run's review step records a proof (spec: review/review-proof) ----------

/** Drive a strict run to its first review record, with reviewers that answer `answers(selected)`. */
function strictReviewed(root, change, answers, verdicts = []) {
  const review = toTail(root, change, ['--strict'])
  writeFanoutFiles(root, answers(manifestOf(root).reviewDimensions.selected), verdicts)
  return finishReview(root, review).step
}

const ledgered = (dimension, findings = [], at = ['README.md:1']) => ({
  dimension,
  findings,
  coverage: { checked: at.map(a => ({ what: 'the change', at: a })), unread: [] }
})

test('a strict close over a review whose worker returned no ledgers carries one REVIEW NOT PROVEN banner', () => {
  const { root, change } = shippedRepo()
  try {
    const verified = strictReviewed(root, change, selected => selected.map(dimension => ({ dimension, findings: [] })))
    assert.equal(verified.action, 'verify-final')
    const record = JSON.parse(readFileSync(join(root, '.claude/ship/review.json'), 'utf8'))
    assert.equal(record.proof.proven, false)
    for (const u of record.proof.unproven) assert.equal(u.reason, 'coverage not recorded')
    const handoff = run(root, [...verified.then.argv]).step
    const commit = run(root, [...handoff.then.argv], { results: [HANDOFF_OK] }).step
    const closed = closeAt(root, realCommit(root)).step
    const banners = closed.banners.filter(b => b.startsWith('REVIEW NOT PROVEN'))
    assert.equal(banners.length, 1, JSON.stringify(closed.banners))
    assert.equal(commit.action, 'commit')
  } finally {
    cleanup(root)
  }
})

test('a strict fix round that re-reviews one dimension carries the others\' ledgers, and a clean one stays proven', () => {
  const { root, change } = shippedRepo()
  try {
    const blocker = { severity: 'blocker', file: 'README.md', line: 1, title: 'blocker 1', description: 'd', suggestion: 's' }
    const upheld = [1, 2].map(i => ({
      findingTitle: 'blocker 1', file: 'README.md', isReal: true, confidence: 0.9, reasoning: `skeptic ${i}`,
      evidence: 'README.md:1', refinedSeverity: 'blocker', qualityScore: 4, severityScore: 4
    }))
    const round1 = strictReviewed(
      root,
      change,
      selected => selected.map(d => ledgered(d, d === 'technical-lead' ? [blocker] : [])),
      upheld
    )
    assert.equal(round1.action, 'remediate')
    const first = JSON.parse(readFileSync(join(root, '.claude/ship/review.json'), 'utf8'))
    assert.equal(first.proof.proven, true, JSON.stringify(first.proof))

    // The fixer changes README.md; only technical-lead is re-reviewed, and it cites the fix.
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing, fixed\n')
    file(root, '.claude/ship/findings.json', [ledgered('technical-lead')])
    file(root, '.claude/ship/verdicts.json', [])
    run(root, [...round1.then.argv], { results: [{ ok: true }] })
    const second = JSON.parse(readFileSync(join(root, '.claude/ship/review.json'), 'utf8'))
    assert.ok(second.coverage.language && second.coverage.language.carried, 'language\'s ledger is carried')
    assert.deepEqual(second.proof.unproven, [], 'no dimension the round did not re-run is unproven')
    assert.equal(second.proof.proven, true, JSON.stringify(second.proof))
  } finally {
    cleanup(root)
  }
})

test('a strict run through a fix round and the verdict round closes with its proof intact and no REVIEW NOT PROVEN banner', () => {
  const { root, change } = shippedRepo()
  try {
    const blocker = { severity: 'blocker', file: 'README.md', line: 1, title: 'blocker 1', description: 'd', suggestion: 's' }
    const upheld = [1, 2].map(i => ({
      findingTitle: 'blocker 1', file: 'README.md', isReal: true, confidence: 0.9, reasoning: `skeptic ${i}`,
      evidence: 'README.md:1', refinedSeverity: 'blocker', qualityScore: 4, severityScore: 4
    }))
    const round1 = strictReviewed(
      root,
      change,
      selected => selected.map(d => ledgered(d, d === 'technical-lead' ? [blocker] : [])),
      upheld
    )
    assert.equal(round1.action, 'remediate')

    writeFileSync(join(root, 'README.md'), 'hello\nand the thing, fixed\n')
    file(root, '.claude/ship/findings.json', [ledgered('technical-lead')])
    file(root, '.claude/ship/verdicts.json', [])
    const verdictRound = run(root, [...round1.then.argv], { results: [{ ok: true }] }).step
    assert.equal(verdictRound.action, 'verdict', JSON.stringify(verdictRound.action))
    const fixed = JSON.parse(readFileSync(join(root, '.claude/ship/review.json'), 'utf8'))
    assert.equal(fixed.proof.proven, true, JSON.stringify(fixed.proof))

    // The verdict round fixes and re-reviews nothing; the findings file is left as the fix round wrote it.
    const verified = run(root, [...verdictRound.then.argv], { results: [{ ok: true }] }).step
    assert.equal(verified.action, 'verify-final', JSON.stringify(verified))
    const record = JSON.parse(readFileSync(join(root, '.claude/ship/review.json'), 'utf8'))
    assert.equal(record.proof.proven, true, JSON.stringify(record.proof))
    assert.equal(record.proof.reason, null)

    const handoff = run(root, [...verified.then.argv]).step
    const commit = run(root, [...handoff.then.argv], { results: [HANDOFF_OK] }).step
    assert.equal(commit.action, 'commit')
    const closed = closeAt(root, realCommit(root)).step
    assert.deepEqual(closed.banners.filter(b => b.startsWith('REVIEW NOT PROVEN')), [], JSON.stringify(closed.banners))
  } finally {
    cleanup(root)
  }
})

// --- the fan-out's spoken edges (PR #33 review) -------------------------------

test('a review whose start commit cannot be diffed says REVIEW RANGES UNREAD and still briefs every reviewer with the paths', () => {
  const { root, change } = repo()
  try {
    const sha = 'f'.repeat(40)
    const review = toReview(root, change, ['--review'], { startSha: sha })
    assert.equal(review.action, 'review')
    const banner = (review.banners || []).find(b => b.startsWith(`REVIEW RANGES UNREAD: git diff against ${sha.slice(0, 7)} failed (`))
    assert.ok(banner, JSON.stringify(review.banners))
    assert.match(banner, /\) — reviewers get the changed paths without line ranges$/)
    const selected = manifestOf(root).reviewDimensions.selected
    assert.deepEqual(review.spawns.map(sp => sp.label), selected.map(d => `review-${d}`), 'still one spawn per selected dimension')
    for (const sp of review.spawns) {
      assert.match(sp.prompt, /README\.md/, `${sp.label} lists the changed path`)
      assert.ok(!/README\.md: \d+/.test(sp.prompt), `${sp.label} lists no line range`)
    }
  } finally {
    cleanup(root)
  }
})

test('a review or skeptics step wider than --max-parallel says so, and one at or under it, or without the flag, does not', () => {
  const wideLine = (action, n, max) =>
    `REVIEW WIDER THAN MAX PARALLEL: the ${action} step spawns ${n} agents and --max-parallel is ${max} — ` +
    `the flag bounds implementer batches only; this step is not chunked, so a runner host starts all ${n} at once`
  const wideOf = step => (step.banners || []).filter(b => String(b).startsWith('REVIEW WIDER THAN MAX PARALLEL'))
  const drive = flags => {
    const { root, change } = repo()
    const review = toTail(root, change, flags)
    writeFanout(root, { blockers: 1, warnings: 1 })
    const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    return { root, review, found }
  }
  const wide = drive(['--review', '--max-parallel', '2'])
  try {
    assert.ok(wide.review.spawns.length > 2)
    assert.deepEqual(wideOf(wide.review), [wideLine('review', wide.review.spawns.length, 2)])
    assert.equal(wide.found.action, 'skeptics')
    assert.ok(wide.found.spawns.length > 2)
    assert.deepEqual(wideOf(wide.found), [wideLine('skeptics', wide.found.spawns.length, 2)])
  } finally {
    cleanup(wide.root)
  }
  const none = drive(['--review'])
  try {
    assert.deepEqual(wideOf(none.review), [])
    assert.deepEqual(wideOf(none.found), [])
  } finally {
    cleanup(none.root)
  }
  const probe = drive(['--review'])
  const width = Math.max(probe.review.spawns.length, probe.found.spawns.length)
  cleanup(probe.root)
  const enough = drive(['--review', '--max-parallel', String(width)])
  try {
    assert.deepEqual(wideOf(enough.review), [])
    assert.deepEqual(wideOf(enough.found), [])
  } finally {
    cleanup(enough.root)
  }
})

test('a reviewer that wrote no file but said why has its reason on the banner; without one the banner is bare', () => {
  for (const [detail, expected] of [
    ['ran out of context', 'REVIEW INCOMPLETE: qa — no answer file; the reviewer reported: ran out of context'],
    [undefined, 'REVIEW INCOMPLETE: qa — no answer file']
  ]) {
    const { root, change } = repo()
    try {
      const review = toTail(root, change, ['--review'])
      writeFanout(root, { warnings: 1 }, { omitDimensions: ['qa'] })
      const at = manifestOf(root).reviewDimensions.selected.indexOf('qa')
      const results = review.spawns.map(() => ({ ok: true }))
      results[at] = detail === undefined ? { ok: false } : { ok: false, detail }
      const found = run(root, [...review.then.argv], { results }).step
      const banners = (found.banners || []).filter(b => b.startsWith('REVIEW INCOMPLETE: qa'))
      assert.deepEqual(banners, [expected])
    } finally {
      cleanup(root)
    }
  }
})

test('a whitespace-only answer file is recorded as empty, with the path on the banner', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    writeFanout(root, { warnings: 1 }, { omitDimensions: ['qa'] })
    file(root, `${DIMENSIONS_DIR}/qa.json`, '  \n\t\n')
    const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    assert.ok(
      (found.banners || []).includes('REVIEW INCOMPLETE: qa — .claude/ship/review/dimensions/qa.json is empty'),
      JSON.stringify(found.banners)
    )
    const qa = manifestOf(root).reviewDimensions.notRun.find(d => d.name === 'qa')
    assert.equal(qa.kind, 'empty')
  } finally {
    cleanup(root)
  }
})

test('a mismatched answer banner bounds the dimension it quotes and prints an object as JSON', () => {
  const long = 'x'.repeat(200)
  for (const [dimension, expected] of [
    [long, `REVIEW ANSWER MISMATCHED: qa wrote ${'x'.repeat(80)}…`],
    [{ name: 'language' }, 'REVIEW ANSWER MISMATCHED: qa wrote {"name":"language"}']
  ]) {
    const { root, change } = repo()
    try {
      const review = toTail(root, change, ['--review'])
      writeFanout(root, { warnings: 1 }, { omitDimensions: ['qa'] })
      file(root, `${DIMENSIONS_DIR}/qa.json`, { dimension, findings: [] })
      const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
      const banner = (found.banners || []).find(b => b.startsWith('REVIEW ANSWER MISMATCHED: qa'))
      assert.equal(banner, expected)
      assert.ok(!banner.includes('[object Object]'))
    } finally {
      cleanup(root)
    }
  }
})

test('the first review step clears the answer directories and leaves review.draft.json alone', () => {
  const { root, change } = repo()
  try {
    const batch = toFirstBatch(root, change, ['--review'])
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
    const draft = { keep: 'me', findings: [] }
    file(root, '.claude/ship/review/review.draft.json', draft)
    file(root, `${DIMENSIONS_DIR}/stale.json`, { dimension: 'language', findings: [] })
    file(root, `${SKEPTICS_DIR}/stale.json`, [])
    const review = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    assert.equal(review.action, 'review')
    assert.equal(existsSync(join(root, DIMENSIONS_DIR)), false)
    assert.equal(existsSync(join(root, SKEPTICS_DIR)), false)
    assert.deepEqual(jsonAt(root, '.claude/ship/review/review.draft.json'), draft)
  } finally {
    cleanup(root)
  }
})

test('the trajectory records reviewers as kind review and skeptics as kind skeptic', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    writeFanout(root, { blockers: 1 })
    const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    assert.equal(found.action, 'skeptics')
    const events = readFileSync(join(root, '.claude/ship/runs', `${manifestOf(root).runId}.jsonl`), 'utf8')
      .split('\n')
      .filter(Boolean)
      .map(line => JSON.parse(line))
      .filter(e => e.type === 'agent-spawn')
    const kindOf = label => events.find(e => e.label === label)?.kind
    for (const sp of review.spawns) assert.equal(kindOf(sp.label), 'review', sp.label)
    for (const sp of found.spawns) assert.equal(kindOf(sp.label), 'skeptic', sp.label)
  } finally {
    cleanup(root)
  }
})

test('each skeptics-step briefing names only its own verdict file, once, and drops the write-nothing line', () => {
  const { root, change } = repo()
  try {
    const review = toTail(root, change, ['--review'])
    writeFanout(root, { blockers: 1, warnings: 1 })
    const found = run(root, [...review.then.argv], { results: review.spawns.map(() => ({ ok: true })) }).step
    assert.equal(found.action, 'skeptics')
    assert.ok(found.spawns.length >= 2)
    const paths = found.spawns.map(sp => `${SKEPTICS_DIR}/${sp.label}.json`)
    found.spawns.forEach((sp, i) => {
      assert.equal(sp.prompt.split(paths[i]).length - 1, 1, `${sp.label} names its own path once`)
      paths.forEach((other, j) => {
        if (j !== i) assert.ok(!sp.prompt.includes(other), `${sp.label} names ${other}`)
      })
      assert.ok(!sp.prompt.includes('Write nothing else: no file, no edit to the tree.'), sp.label)
    })
  } finally {
    cleanup(root)
  }
})

// --- prose unread: a run's review record lists apart what a reviewer left unread (spec: review/review-proof) ---

/**
 * Drive a strict run to its first review record. Every selected dimension cites
 * what the run changed; `technical-lead` also declares `unread`. `extra` is
 * written into the tree after the run starts, so it is a change the run observed.
 */
function strictWithUnread(root, change, unread, extra) {
  const review = toTail(root, change, ['--strict'])
  for (const [path, body] of Object.entries(extra)) file(root, path, body)
  const answers = manifestOf(root).reviewDimensions.selected.map(dimension => ({
    ...ledgered(dimension, [], ['README.md:1']),
    ...(dimension === 'technical-lead'
      ? { coverage: { checked: [{ what: 'the change', at: 'README.md:1' }], unread } }
      : {})
  }))
  writeFanoutFiles(root, answers, [])
  return finishReview(root, review).step
}

test('prose unread: a strict run lists a docs entry apart, keeps its proof, and closes with no REVIEW NOT PROVEN banner', () => {
  const { root, change } = shippedRepo()
  try {
    const entry = { input: 'the guide', reason: 'prose-only edits, not opened', paths: ['docs/guide.md'] }
    const verified = strictWithUnread(root, change, [entry], { 'docs/guide.md': '# guide\n' })
    assert.equal(verified.action, 'verify-final', JSON.stringify(verified))
    const record = JSON.parse(readFileSync(join(root, '.claude/ship/review.json'), 'utf8'))
    assert.deepEqual(record.proof.proseUnread, [{ dimension: 'technical-lead', entries: [entry] }])
    assert.deepEqual(record.proof.unread, [])
    assert.equal(record.proof.proven, true, JSON.stringify(record.proof))
    const handoff = run(root, [...verified.then.argv]).step
    run(root, [...handoff.then.argv], { results: [HANDOFF_OK] })
    const closed = closeAt(root, realCommit(root)).step
    assert.deepEqual(closed.banners.filter(b => b.startsWith('REVIEW NOT PROVEN')), [], JSON.stringify(closed.banners))
  } finally {
    cleanup(root)
  }
})

test('prose unread: a string `paths` on the ship path is bannered as PATHS IGNORED and the entry stays unread', () => {
  const { root, change } = shippedRepo()
  try {
    const entry = { input: 'the guide', reason: 'not opened', paths: 'docs/guide.md' }
    const verified = strictWithUnread(root, change, [entry], { 'docs/guide.md': '# guide\n' })
    const record = JSON.parse(readFileSync(join(root, '.claude/ship/review.json'), 'utf8'))
    assert.deepEqual(record.proof.proseUnread, [])
    const all = JSON.stringify([verified, manifestOf(root).banners])
    assert.ok(all.includes('PATHS IGNORED: technical-lead: unread[0]'), all)
  } finally {
    cleanup(root)
  }
})

test('prose unread: a run started on a commit whose REVIEW.md lists skills/ keeps a skill entry unread', () => {
  const { root, change } = shippedRepo()
  try {
    file(root, 'REVIEW.md', '## Counts as Source\n- skills/\n')
    commitAll(root, 'list the skills')
    const entry = { input: 'the skill', reason: 'not opened', paths: ['skills/settle/SKILL.md'] }
    strictWithUnread(root, change, [entry], { 'skills/settle/SKILL.md': '# skill\n' })
    const record = JSON.parse(readFileSync(join(root, '.claude/ship/review.json'), 'utf8'))
    assert.deepEqual(record.proof.unread, [{ dimension: 'technical-lead', entries: [entry] }])
    assert.deepEqual(record.proof.proseUnread, [])
    assert.equal(record.proof.proven, false)
  } finally {
    cleanup(root)
  }
})

// --- what the change builds on, said at the start (change `say-what-a-change-waits-for`) ---

const isDependsBanner = banner => SHIP_BANNER_PREFIXES.some(prefix => banner.startsWith(prefix))
const GADGET = '## ADDED Requirements\n\n### Requirement: Gadget colour\n\n#### Scenario: A gadget has a colour\n\n- **WHEN** a gadget is drawn\n- **THEN** it has a colour\n'
const sevenTasks = `# Tasks\n\n${[1, 2, 3, 4, 5, 6, 7].map(n => `- [ ] 1.${n} Build part ${n}`).join('\n')}\n`

test('a run start for a change with no record carries none of the dependency banners', () => {
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    assert.equal(started.action, 'classify')
    assert.deepEqual((started.banners || []).filter(isDependsBanner), [])
    assert.deepEqual(JSON.parse(readFileSync(join(root, '.claude/ship/run.json'), 'utf8')).banners.filter(isDependsBanner), [])
  } finally {
    cleanup(root)
  }
})

test('an open base is said as BASE NOT BUILT on the start step and the manifest, and the step is the action it would have been', () => {
  const plain = repo()
  const { root, change } = repo()
  try {
    const without = run(plain.root, ['run', 'start', '--change', plain.change]).step
    file(root, 'openspec/changes/alpha/tasks.md', sevenTasks)
    file(root, 'openspec/changes/alpha/specs/gadget/spec.md', GADGET)
    assert.equal(recordBase(root, change, 'alpha', 'it adds the gadget').written, true)
    const started = run(root, ['run', 'start', '--change', change]).step
    const said = started.banners.filter(isDependsBanner)
    assert.equal(said.length, 1, said.join('\n'))
    assert.match(said[0], /^BASE NOT BUILT: /)
    assert.match(said[0], /alpha/)
    assert.match(said[0], /7 tasks/)
    assert.equal(started.action, without.action)
    assert.deepEqual(started.spawns.map(sp => sp.label), without.spawns.map(sp => sp.label))
    assert.deepEqual(started.then, without.then)
    const manifest = JSON.parse(readFileSync(join(root, '.claude/ship/run.json'), 'utf8'))
    assert.deepEqual(manifest.banners.filter(isDependsBanner), said)
  } finally {
    cleanup(root)
    cleanup(plain.root)
  }
})

test('an undeclared base and a cycle are each said at the start, and both runs go on', () => {
  const undeclared = repo()
  const cycle = repo('beta')
  try {
    file(undeclared.root, `openspec/changes/${undeclared.change}/specs/gadget/spec.md`, GADGET.replace('ADDED', 'MODIFIED'))
    file(undeclared.root, 'openspec/changes/gamma/tasks.md', '# Tasks\n\n- [x] 1.1 done\n')
    file(undeclared.root, 'openspec/changes/gamma/specs/gadget/spec.md', GADGET)
    const first = run(undeclared.root, ['run', 'start', '--change', undeclared.change]).step
    assert.equal(first.action, 'classify')
    assert.ok(first.banners.some(b => b.startsWith('UNDECLARED BASE:') && b.includes('gamma')), (first.banners || []).join('\n'))

    const record = (name, base) =>
      file(cycle.root, `openspec/changes/${name}/depends-on.json`, {
        schema: 'interlock.depends-on/1',
        dependsOn: [{ change: base, why: 'w', recordedAt: '2026-12-01T00:00:00.000Z', specs: [] }]
      })
    file(cycle.root, 'openspec/changes/delta/tasks.md', '# Tasks\n\n- [x] 1.1 done\n')
    record('beta', 'delta')
    record('delta', 'beta')
    const second = run(cycle.root, ['run', 'start', '--change', cycle.change]).step
    assert.equal(second.action, 'classify')
    assert.ok(second.banners.some(b => b.startsWith('DEPENDS CYCLE:')), (second.banners || []).join('\n'))
  } finally {
    cleanup(undeclared.root)
    cleanup(cycle.root)
  }
})

test('run start halts with validate failed naming the journey cite a change orphans', () => {
  const { root, change } = repo()
  try {
    const req = h => `### Requirement: ${h}\nThe system SHALL hold it.\n\n#### Scenario: One\n- **WHEN** x\n- **THEN** y\n`
    file(
      root,
      'openspec/specs/journeys/spec.md',
      '### Requirement: Journey — a person orders\nA person SHALL order.\n\n#### Scenario: Main flow\n- **GIVEN** a person\n- **WHEN** the person takes these steps in order\n  1. Places an order.\n     - **Cites:** orders › Place an order\n- **THEN** done\n'
    )
    file(root, 'openspec/specs/orders/spec.md', req('Place an order'))
    file(
      root,
      `openspec/changes/${change}/specs/orders/spec.md`,
      '## REMOVED Requirements\n### Requirement: Place an order\n**Reason**: gone\n'
    )
    const step = run(root, ['run', 'start', '--change', change]).step
    assert.equal(step.action, 'halt')
    assert.match(step.reason, /^validate failed: .*journey cite/)
  } finally {
    cleanup(root)
  }
})

test('run start banners a journeys check that could not read a source, and still starts the run', () => {
  const { root, change } = repo()
  try {
    file(
      root,
      'openspec/specs/journeys/spec.md',
      '### Requirement: Journey — a person orders\nA person SHALL order.\n\n#### Scenario: Main flow\n- **GIVEN** a person\n- **WHEN** the person takes these steps in order\n  1. Places an order.\n     - **Cites:** orders › Place an order\n- **THEN** done\n'
    )
    // A directory where the cited capability's spec should be: its cite is not
    // checked, the change stays ready, and the run says so (the check fails open).
    mkdirSync(join(root, 'openspec', 'specs', 'orders', 'spec.md'), { recursive: true })
    const step = run(root, ['run', 'start', '--change', change]).step
    assert.notEqual(step.action, 'halt', step.reason)
    assert.ok(
      (step.banners || []).some(b => b.startsWith('JOURNEY UNREAD: openspec/specs/orders/spec.md')),
      (step.banners || []).join('\n')
    )
  } finally {
    cleanup(root)
  }
})

test('run start raises no journeys banner when every journey source reads', () => {
  const { root, change } = repo()
  try {
    file(
      root,
      'openspec/specs/journeys/spec.md',
      '### Requirement: Journey — a person orders\nA person SHALL order.\n\n#### Scenario: Main flow\n- **GIVEN** a person\n- **WHEN** the person takes these steps in order\n  1. Places an order.\n     - **Cites:** orders › Place an order\n- **THEN** done\n'
    )
    file(root, 'openspec/specs/orders/spec.md', '### Requirement: Place an order\nThe system SHALL hold it.\n\n#### Scenario: One\n- **WHEN** x\n- **THEN** y\n')
    const step = run(root, ['run', 'start', '--change', change]).step
    assert.notEqual(step.action, 'halt', step.reason)
    assert.ok(!(step.banners || []).some(b => /^JOURNEYS? /.test(b)), (step.banners || []).join('\n'))
  } finally {
    cleanup(root)
  }
})

// --- judge-checks-from-the-measured-result ------------------------------------
//
// `interlock run judge` holds each reported check to the exit code `interlock
// verify exec` measured, keeps a run's first unit count as the baseline for its
// later checks, speaks a weakened suite without halting for it, and carries the
// failing test names a check judged to the check after it. Every test below
// drives the run through the CLI and writes each measured line the way `verify
// exec` does: the planned command read from the plan file, the exit code the
// command returned, and an `at` after the time the plan was written. Assertions
// are on banner prefixes, labels, kinds, codes and fields, never whole sentences.

const MEASURED_PREFIXES = {
  disagrees: 'CHECK RESULT DISAGREES:',
  notMeasured: 'CHECK NOT MEASURED:',
  weakened: 'SUITE WEAKENED:',
  newFailing: 'NEW FAILING TESTS:',
  notCompared: 'EARLIER CHECK NOT COMPARED:'
}

const MEASURED_PROFILE = {
  version: 1,
  unit: { command: 'npm test', cwd: '.', single_file: 'node --test <path>' }
}
const MEASURED_FULL_PROFILE = {
  ...MEASURED_PROFILE,
  typecheck: { command: 'npm run typecheck', cwd: '.' },
  build: { command: 'npm run build', cwd: '.', timeout_ms: 300000 }
}

const VERDICT_KEYS = [
  'banners',
  'build',
  'context',
  'coverage',
  'e2e',
  'halt',
  'haltingKinds',
  'lint',
  'reason',
  'signals',
  'skipped',
  'typecheck',
  'unit'
]

/**
 * A repo with `groups` waves and the given profile, driven to the first check:
 * an inter-wave `verify` step when there is a later wave, `verify-final` when
 * this is the only one.
 */
function measuredRun({ groups = [1], profile = MEASURED_PROFILE } = {}) {
  const { root, change, batch } = verifiableRepo({
    tasks: THREE_GROUPS.tasks.filter(t => groups.includes(t.group))
  })
  file(root, '.claude/testing/profile.json', profile)
  const step = completeBatch(root, batch)
  return { root, change, step }
}

const measuredContext = step => (step.action === 'verify-final' ? 'final' : 'inter-wave')

/** Append one line as `interlock verify exec` writes it, for the plan on disk. */
function measuredLine(root, context, kind, exitCode, over = {}) {
  const plan = jsonAt(root, join('.claude', 'ship', `vplan-${context}.json`))
  const planned = plan.steps.find(s => s.kind === kind)
  assert.ok(planned, `the plan holds no ${kind} step: ${JSON.stringify(plan.steps.map(s => s.kind))}`)
  const { offsetMs = 1000, ...rest } = over
  if (offsetMs < 0) assert.ok(plan.plannedAt, 'the plan file carries plannedAt, so an older line can be older')
  const base = Date.parse(plan.plannedAt)
  const at = new Date((Number.isFinite(base) ? base : Date.now()) + offsetMs).toISOString()
  const line = { kind, exitCode, durationMs: 5, command: planned.command, at, ...rest }
  mkdirSync(dirname(join(root, VERIFY_TIMINGS_PATH)), { recursive: true })
  appendFileSync(join(root, VERIFY_TIMINGS_PATH), JSON.stringify(line) + '\n')
}

const measuredUnit = (over = {}) => ({
  kind: 'unit',
  exitCode: 0,
  total: 3,
  passed: 3,
  failed: 0,
  failures: [],
  ...over
})

/**
 * Report `reports` for `step` and run `run judge`. `lines` are the measured
 * lines to write first, as `[kind, exitCode, over]`; left out, every report that
 * ran gets one that agrees with it, so a test names only what differs.
 */
function measuredJudge(root, step, reports, lines) {
  const context = measuredContext(step)
  const written =
    lines ??
    reports
      .filter(r => r.ran !== false && Number.isInteger(r.exitCode))
      .map(r => [r.kind, r.exitCode])
  for (const [kind, exitCode, over] of written) measuredLine(root, context, kind, exitCode, over)
  return run(root, [...step.then.argv], { results: [{ results: reports }] }).step
}

const spokenWith = (step, prefix) => (step.banners || []).filter(b => String(b).startsWith(prefix))
const noMeasuredBanner = step => {
  for (const prefix of Object.values(MEASURED_PREFIXES)) {
    assert.deepEqual(spokenWith(step, prefix), [], `${prefix} was raised: ${JSON.stringify(step.banners)}`)
  }
}

// --- the plan file ---

test('measured: each plan file carries plannedAt, the time its plan was written', () => {
  const before = Date.now()
  const { root, step } = measuredRun({ groups: [1, 2] })
  try {
    assert.equal(step.action, 'verify')
    const interWave = jsonAt(root, '.claude/ship/vplan-inter-wave.json')
    assert.equal(typeof interWave.plannedAt, 'string', 'the inter-wave plan names when it was written')
    const at = Date.parse(interWave.plannedAt)
    assert.ok(Number.isFinite(at) && at >= before - 1000 && at <= Date.now() + 1000, interWave.plannedAt)
    assert.ok(Array.isArray(interWave.steps) && interWave.steps.length > 0, 'the plan is still the plan')
    const next = measuredJudge(root, step, [measuredUnit()])
    const final = completeBatch(root, next)
    assert.equal(final.action, 'verify-final')
    assert.equal(typeof jsonAt(root, '.claude/ship/vplan-final.json').plannedAt, 'string')
  } finally {
    cleanup(root)
  }
})

// --- a check is held to the exit code verify exec measured ---

test('measured: a report that agrees with the measured line is judged as it was', () => {
  const { root, step } = measuredRun()
  try {
    assert.equal(step.action, 'verify-final')
    const after = measuredJudge(root, step, [measuredUnit()])
    assert.equal(after.action, 'commit')
    noMeasuredBanner(after)
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.status, 'green')
    assert.equal(written.unit.exitCode, 0)
    assert.equal(written.unit.counts.total, 3)
    assert.deepEqual(
      Object.keys(written).filter(k => k !== 'runId').sort(),
      VERDICT_KEYS,
      'the recorded verdict holds the thirteen top-level keys it held before this change'
    )
  } finally {
    cleanup(root)
  }
})

test('measured: a reported exit 0 over a measured exit 1 reads red, halts, and names both codes', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(root, step, [measuredUnit()], [['unit', 1]])
    assert.equal(after.action, 'halt')
    assert.notEqual(after.action, 'commit')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.status, 'red')
    assert.equal(written.unit.exitCode, 1)
    assert.equal(written.halt, true)
    const [banner, ...rest] = spokenWith(after, MEASURED_PREFIXES.disagrees)
    assert.deepEqual(rest, [], 'one banner for the check')
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /final check/)
    assert.match(banner, /\bunit\b/)
    assert.match(banner, /\b0\b/, 'the reported code')
    assert.match(banner, /\b1\b/, 'the measured code')
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.notMeasured), [])
  } finally {
    cleanup(root)
  }
})

test('measured: a reported exit code written as text is joined as its number', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(root, step, [measuredUnit({ exitCode: '0' })], [['unit', 1]])
    assert.equal(after.action, 'halt')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.status, 'red')
    assert.equal(written.unit.exitCode, 1)
    const [banner] = spokenWith(after, MEASURED_PREFIXES.disagrees)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /\bunit\b/)
    assert.match(banner, /exit 0/, 'the reported code, read as a number')
    assert.match(banner, /exit 1/, 'the measured code')
  } finally {
    cleanup(root)
  }
})

test('measured: a report with no integer exit code over a measured failure reads red and is named', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(root, step, [measuredUnit({ exitCode: false })], [['unit', 1]])
    assert.equal(after.action, 'halt')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.status, 'red')
    assert.equal(written.unit.exitCode, 1)
    const [banner] = spokenWith(after, MEASURED_PREFIXES.disagrees)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /\bunit\b/)
    assert.match(banner, /no integer exit code/)
    assert.match(banner, /measured exit 1/)
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.notMeasured), [])
  } finally {
    cleanup(root)
  }
})

test('measured: a report with no integer exit code over a measured 0 is judged as reported and is named', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(root, step, [measuredUnit({ exitCode: 1.5 })], [['unit', 0]])
    assert.equal(after.action, 'halt')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.status, 'red', 'a measured 0 does not clear the report')
    const [banner] = spokenWith(after, MEASURED_PREFIXES.disagrees)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /no integer exit code/)
    assert.match(banner, /measured exit 0/)
    assert.match(banner, /judged as reported/)
  } finally {
    cleanup(root)
  }
})

test('measured: a measured exit 0 does not clear a reported exit 1 that counts its failed tests', () => {
  const { root, step } = measuredRun()
  try {
    const report = measuredUnit({ exitCode: 1, passed: 1, failed: 2, failures: ['boom one', 'boom two'] })
    const after = measuredJudge(root, step, [report], [['unit', 0]])
    assert.equal(after.action, 'halt')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.status, 'red')
    assert.equal(written.unit.exitCode, 1)
    assert.equal(written.unit.counts.failed, 2, 'the reported counts are kept')
    const [banner] = spokenWith(after, MEASURED_PREFIXES.disagrees)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /\bunit\b/)
    assert.match(banner, /\b0\b/)
    assert.match(banner, /\b1\b/)
  } finally {
    cleanup(root)
  }
})

test('measured: a measured exit 0 does not clear a reported exit 1 that counts nothing', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(root, step, [{ kind: 'unit', exitCode: 1 }], [['unit', 0]])
    assert.equal(after.action, 'halt', 'the run halts before the commit')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.status, 'red')
    assert.equal(written.unit.exitCode, 1)
    const [banner] = spokenWith(after, MEASURED_PREFIXES.disagrees)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /\bunit\b/)
    assert.match(banner, /\b1\b/, 'the reported code')
    assert.match(banner, /\b0\b/, 'the measured code')
  } finally {
    cleanup(root)
  }
})

test('measured: a measured exit 0 does not clear a failed build, and the run halts', () => {
  const { root, step } = measuredRun({ profile: MEASURED_FULL_PROFILE })
  try {
    assert.ok(jsonAt(root, '.claude/ship/vplan-final.json').steps.some(s => s.kind === 'build'))
    const after = measuredJudge(
      root,
      step,
      [measuredUnit(), { kind: 'build', exitCode: 2 }, { kind: 'typecheck', exitCode: 0 }],
      [['unit', 0], ['build', 0], ['typecheck', 0]]
    )
    assert.equal(after.action, 'halt')
    assert.match(after.reason, /build failed \(exit 2\)/)
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.deepEqual(written.build, { ran: true, exitCode: 2, passed: false })
    const [banner, ...rest] = spokenWith(after, MEASURED_PREFIXES.disagrees)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.deepEqual(rest, [], 'the unit and the type check agreed, so they are not named')
    assert.match(banner, /\bbuild\b/)
    assert.match(banner, /\b2\b/)
    assert.match(banner, /\b0\b/)
    assert.doesNotMatch(banner, /\bunit\b/)
  } finally {
    cleanup(root)
  }
})

test('measured: two failing codes that differ read red with the measured code, and both are named', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(root, step, [{ kind: 'unit', exitCode: 1 }], [['unit', 2]])
    assert.equal(after.action, 'halt')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.status, 'red')
    assert.equal(written.unit.exitCode, 2)
    const [banner] = spokenWith(after, MEASURED_PREFIXES.disagrees)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /\b1\b/)
    assert.match(banner, /\b2\b/)
  } finally {
    cleanup(root)
  }
})

test('measured: the last line of a check that was run again decides', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(root, step, [measuredUnit()], [['unit', 1], ['unit', 0]])
    assert.equal(after.action, 'commit')
    assert.equal(jsonAt(root, VERIFY_FINAL_JSON).unit.status, 'green')
    noMeasuredBanner(after)
  } finally {
    cleanup(root)
  }
})

test('measured: a line for another command is not the check\'s and is named with its code', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(root, step, [measuredUnit()], [['unit', 0, { command: 'true' }]])
    assert.equal(after.action, 'commit', 'handled as a result with no measured line: its reported code stands')
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.disagrees), [])
    const [banner] = spokenWith(after, MEASURED_PREFIXES.notMeasured)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /final check/)
    assert.match(banner, /\bunit\b/)
    assert.match(banner, /\btrue\b/, 'the other command')
    assert.match(banner, /\b0\b/, 'and its exit code')
  } finally {
    cleanup(root)
  }
})

test('measured: a line older than the check\'s plan is not joined', () => {
  const { root, step } = measuredRun()
  try {
    // Were it joined, its exit 1 would turn the reported pass red.
    const after = measuredJudge(root, step, [measuredUnit()], [['unit', 1, { offsetMs: -60000 }]])
    assert.equal(after.action, 'commit')
    assert.equal(jsonAt(root, VERIFY_FINAL_JSON).unit.status, 'green')
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.disagrees), [])
    const [banner] = spokenWith(after, MEASURED_PREFIXES.notMeasured)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /\bunit\b/)
  } finally {
    cleanup(root)
  }
})

test('measured: a line with no command is not joined, and a line with no at is', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(root, step, [measuredUnit()], [['unit', 1, { command: undefined }]])
    assert.equal(after.action, 'commit', 'a line with no command is not this check\'s')
    assert.ok(spokenWith(after, MEASURED_PREFIXES.notMeasured).length === 1, JSON.stringify(after.banners))
  } finally {
    cleanup(root)
  }
  const second = measuredRun()
  try {
    const after = measuredJudge(second.root, second.step, [measuredUnit()], [['unit', 1, { at: undefined }]])
    assert.equal(after.action, 'halt', 'a line with no at is joined on its command alone')
    assert.equal(jsonAt(second.root, VERIFY_FINAL_JSON).unit.exitCode, 1)
    assert.equal(spokenWith(after, MEASURED_PREFIXES.disagrees).length, 1)
  } finally {
    cleanup(second.root)
  }
})

// --- a report that a check did not run keeps its reason ---

test('measured: a report that the type check did not run, over a measured 0, is not run and not passed', () => {
  const { root, step } = measuredRun({ profile: MEASURED_FULL_PROFILE })
  try {
    const after = measuredJudge(
      root,
      step,
      [
        measuredUnit(),
        { kind: 'build', exitCode: 0 },
        { kind: 'typecheck', exitCode: 127, ran: false, reason: 'tsc: command not found' }
      ],
      [['unit', 0], ['build', 0], ['typecheck', 0]]
    )
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.typecheck.ran, false)
    assert.equal(written.typecheck.passed, false)
    const [banner, ...rest] = spokenWith(after, MEASURED_PREFIXES.disagrees)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.deepEqual(rest, [])
    assert.match(banner, /\btypecheck\b/)
    assert.match(banner, /did not run/)
    assert.match(banner, /\b0\b/, 'the measured code')
  } finally {
    cleanup(root)
  }
})

test('measured: a report that the suite did not run, over a measured 127, keeps its reason and raises no disagreement', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(
      root,
      step,
      [{ kind: 'unit', exitCode: 127, ran: false, reason: 'npm: command not found' }],
      [['unit', 127]]
    )
    assert.equal(after.action, 'halt')
    assert.match(after.reason, /npm: command not found/)
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.ran, false)
    assert.equal(written.unit.status, 'error')
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.disagrees), [])
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.notMeasured), [])
  } finally {
    cleanup(root)
  }
})

// --- a reported check with no measured line is named, and its code stands ---

test('measured: a final check whose suite ran outside the wrapper is named, judged on its reported code, and does not stop', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(root, step, [measuredUnit()], [])
    assert.equal(after.action, 'commit', 'the run goes on to its next step')
    assert.equal(jsonAt(root, VERIFY_FINAL_JSON).unit.status, 'green')
    const [banner] = spokenWith(after, MEASURED_PREFIXES.notMeasured)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /final check/)
    assert.match(banner, /\bunit\b/)
    assert.match(banner, /absent/, 'the reason: the record is absent')
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.disagrees), [])
  } finally {
    cleanup(root)
  }
})

test('measured: an inter-wave check with no measured line is named and does not stop the run', () => {
  const { root, step } = measuredRun({ groups: [1, 2] })
  try {
    assert.equal(step.action, 'verify')
    const after = measuredJudge(root, step, [measuredUnit()], [])
    assert.equal(after.action, 'run-batch', 'the next wave is named')
    const [banner] = spokenWith(after, MEASURED_PREFIXES.notMeasured)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /wave 1/)
    assert.match(banner, /\bunit\b/)
  } finally {
    cleanup(root)
  }
})

test('measured: one kind measured and one not names only the one that was not', () => {
  const { root, step } = measuredRun({ profile: MEASURED_FULL_PROFILE })
  try {
    const after = measuredJudge(
      root,
      step,
      [measuredUnit(), { kind: 'typecheck', exitCode: 0 }, { kind: 'build', exitCode: 0 }],
      [['typecheck', 0]]
    )
    const [banner, ...rest] = spokenWith(after, MEASURED_PREFIXES.notMeasured)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.deepEqual(rest, [], 'one banner for the check')
    assert.match(banner, /\bunit\b/)
    assert.doesNotMatch(banner, /\btypecheck\b/)
  } finally {
    cleanup(root)
  }
})

test('measured: a planned check nobody reported still halts the final check, and names nothing as unmeasured', () => {
  const { root, step } = measuredRun({ profile: MEASURED_FULL_PROFILE })
  try {
    const after = measuredJudge(root, step, [{ kind: 'build', exitCode: 0 }, { kind: 'typecheck', exitCode: 0 }], [
      ['unit', 0],
      ['build', 0],
      ['typecheck', 0]
    ])
    assert.equal(after.action, 'halt')
    assert.match(after.reason, /verification reported no result for unit/)
    noMeasuredBanner(after)
  } finally {
    cleanup(root)
  }
})

test('measured: a verification the run skipped raises neither banner', () => {
  const { root, change } = repo()
  try {
    const verified = toTail(root, change, [])
    assert.equal(verified.action, 'verify-final')
    assert.equal(verified.skipped, true)
    const after = run(root, [...verified.then.argv]).step
    assert.ok(spokenWith(after, 'VERIFICATION SKIPPED').length > 0, JSON.stringify(after.banners))
    noMeasuredBanner(after)
  } finally {
    cleanup(root)
  }
})

test('measured: a partial report between waves is skipped and raises neither banner', () => {
  const { root, step } = measuredRun({ groups: [1, 2], profile: MEASURED_FULL_PROFILE })
  try {
    assert.equal(step.action, 'verify')
    const plan = jsonAt(root, '.claude/ship/vplan-inter-wave.json')
    assert.deepEqual(plan.steps.map(s => s.kind).sort(), ['typecheck', 'unit'])
    const after = measuredJudge(root, step, [{ kind: 'typecheck', exitCode: 0 }], [['typecheck', 0], ['unit', 0]])
    assert.equal(after.action, 'run-batch')
    assert.equal(spokenWith(after, 'VERIFICATION SKIPPED').length, 1, JSON.stringify(after.banners))
    noMeasuredBanner(after)
    assert.equal(stateOf(root).skippedVerifications.length, 1)
  } finally {
    cleanup(root)
  }
})

// --- the baseline: a run's first unit count ---

test('measured: the second check is judged against the first check\'s count, and the baseline stays', () => {
  const { root, step } = measuredRun({ groups: [1, 2] })
  try {
    const second = measuredJudge(root, step, [measuredUnit({ total: 40, passed: 40 })])
    assert.equal(second.action, 'run-batch')
    assert.deepEqual(manifestOf(root).verifyBaseline, { total: 40, skipped: null, from: 'check after wave 1' })

    const final = completeBatch(root, second)
    assert.equal(final.action, 'verify-final')
    const after = measuredJudge(root, final, [measuredUnit({ total: 42, passed: 42 })])
    assert.equal(after.action, 'commit')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.weakenedCheck, 'ok')
    assert.equal(written.unit.weakened, null)
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.weakened), [])
    assert.equal(manifestOf(root).verifyBaseline.total, 40, 'the baseline is written once')
    assert.equal(manifestOf(root).verifyBaseline.from, 'check after wave 1')
  } finally {
    cleanup(root)
  }
})

test('measured: a run with one check has no baseline, and its weakened-suite check says so as before', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(root, step, [measuredUnit()])
    assert.equal(after.action, 'commit')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.weakenedCheck, 'unavailable')
    assert.ok(
      written.signals.some(s => /no baseline counts were supplied/.test(s.message)),
      'the information line is the one this verdict always carried'
    )
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.notCompared), [])
  } finally {
    cleanup(root)
  }
})

test('measured: a red first check still supplies the baseline and names its check', () => {
  const { root, step } = measuredRun({ groups: [1, 2] })
  try {
    const retry = measuredJudge(root, step, [
      measuredUnit({ exitCode: 1, total: 40, passed: 37, failed: 3, failures: ['a', 'b', 'c'] })
    ])
    assert.equal(retry.action, 'verify')
    assert.deepEqual(manifestOf(root).verifyBaseline, { total: 40, skipped: null, from: 'check after wave 1' })
  } finally {
    cleanup(root)
  }
})

test('measured: a result with no total supplies no baseline, and the next one that has a total does', () => {
  const { root, step } = measuredRun({ groups: [1, 2] })
  try {
    const second = measuredJudge(root, step, [{ kind: 'unit', exitCode: 0 }])
    assert.equal(manifestOf(root).verifyBaseline ?? null, null, 'a unit result with no total supplies none')
    const final = completeBatch(root, second)
    const after = measuredJudge(root, final, [measuredUnit({ total: 40, passed: 40 })])
    assert.equal(after.action, 'commit')
    assert.equal(jsonAt(root, VERIFY_FINAL_JSON).unit.weakenedCheck, 'unavailable', 'judged with no baseline')
    assert.deepEqual(manifestOf(root).verifyBaseline, { total: 40, skipped: null, from: 'final check' })
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.notCompared), [], 'no baseline, nothing was owed')
  } finally {
    cleanup(root)
  }
})

test('measured: a run started again takes its own baseline and is not judged against the old one', () => {
  const { root, change, step } = measuredRun({ groups: [1, 2] })
  try {
    measuredJudge(root, step, [measuredUnit({ total: 40, passed: 40 })])
    assert.equal(manifestOf(root).verifyBaseline.total, 40)

    // The plan the first run classified is still on disk, so the new run goes
    // straight to the batch that run had left: a new manifest, and its own first
    // check, which is the final one.
    const restarted = run(root, ['run', 'start', '--change', change, '--mode', 'waves']).step
    assert.equal(restarted.action, 'run-batch')
    assert.equal(manifestOf(root).verifyBaseline ?? null, null, 'a new manifest holds no baseline')
    const check = completeBatch(root, restarted)
    assert.equal(check.action, 'verify-final')
    const after = measuredJudge(root, check, [measuredUnit({ total: 36, passed: 36 })])
    assert.equal(after.action, 'commit')
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.weakened), [])
    assert.equal(jsonAt(root, VERIFY_FINAL_JSON).unit.weakenedCheck, 'unavailable', 'judged with no baseline')
    assert.deepEqual(manifestOf(root).verifyBaseline, { total: 36, skipped: null, from: 'final check' })
  } finally {
    cleanup(root)
  }
})

// --- a weakened suite is spoken, and does not halt by itself ---

/** A two-wave run whose first check reported `first`, driven to the final check. */
function measuredToFinal(first = measuredUnit({ total: 40, passed: 40 }), over = {}) {
  const { root, step } = measuredRun({ groups: [1, 2], ...over })
  const next = measuredJudge(root, step, [first])
  const final = completeBatch(root, next)
  assert.equal(final.action, 'verify-final')
  return { root, final }
}

test('measured: a count that fell on a green suite is named and does not halt', () => {
  const { root, final } = measuredToFinal()
  try {
    const after = measuredJudge(root, final, [measuredUnit({ total: 38, passed: 38 })])
    assert.equal(after.action, 'commit', 'the run does not halt for it')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.status, 'green')
    assert.equal(written.unit.exitCode, 0)
    assert.equal(written.unit.weakened.signal, 'total-decreased')
    assert.equal(written.unit.weakenedCheck, 'ok')
    assert.equal(written.halt, false)
    assert.ok(!written.signals.some(s => s.level === 'halt'), 'no signal at level halt')
    const [banner] = spokenWith(after, MEASURED_PREFIXES.weakened)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /final check/)
    assert.match(banner, /\b40\b/)
    assert.match(banner, /\b38\b/)
    assert.match(banner, /check after wave 1/, 'the check the 40 came from')
  } finally {
    cleanup(root)
  }
})

test('measured: the standalone judge still halts on a weakened suite', async () => {
  const verifyModule = await import('../../lib/verify.mjs')
  const result = { kind: 'unit', exitCode: 0, total: 38, passed: 38, failed: 0 }
  const judged = verifyModule.judgeUnitResult(result, { baseline: { total: 40 } })
  assert.equal(judged.status, 'weakened')
  assert.equal(judged.halt, true)
})

test('measured: a count that fell on a red suite reads red, halts for the red suite, and is still named', () => {
  const { root, final } = measuredToFinal()
  try {
    const after = measuredJudge(root, final, [
      measuredUnit({ exitCode: 1, total: 38, passed: 37, failed: 1, failures: ['rounds a total'] })
    ])
    assert.equal(after.action, 'halt')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.status, 'red')
    assert.match(after.reason, /1 failing|rounds a total|red|failed/i)
    assert.equal(spokenWith(after, MEASURED_PREFIXES.weakened).length, 1, JSON.stringify(after.banners))
  } finally {
    cleanup(root)
  }
})

test('measured: a count that rose says nothing', () => {
  const { root, final } = measuredToFinal()
  try {
    const after = measuredJudge(root, final, [measuredUnit({ total: 45, passed: 45 })])
    assert.equal(after.action, 'commit')
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.weakened), [])
  } finally {
    cleanup(root)
  }
})

test('measured: a skipped count that rose on an unchanged total is spoken', () => {
  const { root, final } = measuredToFinal(measuredUnit({ total: 40, passed: 40, skipped: 0 }))
  try {
    assert.deepEqual(manifestOf(root).verifyBaseline, { total: 40, skipped: 0, from: 'check after wave 1' })
    const after = measuredJudge(root, final, [measuredUnit({ total: 40, passed: 37, skipped: 3 })])
    assert.equal(after.action, 'commit')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.status, 'green')
    assert.equal(written.unit.weakened.signal, 'skipped-increased')
    const [banner] = spokenWith(after, MEASURED_PREFIXES.weakened)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /\b0\b/)
    assert.match(banner, /\b3\b/)
  } finally {
    cleanup(root)
  }
})

test('measured: a later judge process reads the baseline off the manifest and judges against it', () => {
  const { root, step } = measuredRun()
  try {
    file(root, '.claude/ship/run.json', {
      ...manifestOf(root),
      verifyBaseline: { total: 40, skipped: null, from: 'check after wave 2' }
    })
    const after = measuredJudge(root, step, [measuredUnit({ total: 38, passed: 38 })])
    const [banner] = spokenWith(after, MEASURED_PREFIXES.weakened)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /check after wave 2/)
    assert.equal(manifestOf(root).verifyBaseline.from, 'check after wave 2', 'the baseline is never replaced')
  } finally {
    cleanup(root)
  }
})

// --- a check that could not be compared with the baseline says so ---

test('measured: a later check that reports no count says it could not be compared', () => {
  const { root, final } = measuredToFinal()
  try {
    const after = measuredJudge(root, final, [{ kind: 'unit', exitCode: 0 }])
    assert.equal(after.action, 'commit')
    const written = jsonAt(root, VERIFY_FINAL_JSON)
    assert.equal(written.unit.weakenedCheck, 'unavailable')
    assert.ok(
      written.signals.some(s => s.kind === 'unit' && /reported no count/.test(s.message)),
      JSON.stringify(written.signals)
    )
    assert.ok(
      !written.signals.some(s => /no baseline counts were supplied/.test(s.message)),
      'a baseline was supplied'
    )
    const [banner] = spokenWith(after, MEASURED_PREFIXES.notCompared)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /final check/)
    assert.match(banner, /count/)
    assert.match(banner, /check after wave 1/, 'the check the 40 came from')
  } finally {
    cleanup(root)
  }
})

test('measured: a run whose only check reports no total raises no could-not-compare banner', () => {
  const { root, step } = measuredRun()
  try {
    const after = measuredJudge(root, step, [{ kind: 'unit', exitCode: 0 }])
    assert.equal(after.action, 'commit')
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.notCompared), [])
  } finally {
    cleanup(root)
  }
})

// --- the wave state carries the failing names ---

/** Three waves, driven to the first inter-wave check. */
const measuredThreeWaves = () => measuredRun({ groups: [1, 2, 3] })

test('measured: a red inter-wave check records the names it reported, complete, and names its check', () => {
  const { root, step } = measuredThreeWaves()
  try {
    const retry = measuredJudge(root, step, [
      measuredUnit({ exitCode: 1, passed: 1, failed: 2, failures: ['parses a date', 'rounds a total'] })
    ])
    assert.equal(retry.action, 'verify')
    assert.deepEqual(stateOf(root).failingNames, {
      names: ['parses a date', 'rounds a total'],
      complete: true,
      from: 'check after wave 1'
    })
    assert.deepEqual(spokenWith(retry, MEASURED_PREFIXES.newFailing), [], 'no earlier list to compare with')
    assert.deepEqual(spokenWith(retry, MEASURED_PREFIXES.notCompared), [], 'a first check owes nothing')
  } finally {
    cleanup(root)
  }
})

test('measured: a green inter-wave check empties the record and marks it complete', () => {
  const { root, step } = measuredThreeWaves()
  try {
    const retry = measuredJudge(root, step, [
      measuredUnit({ exitCode: 1, passed: 1, failed: 2, failures: ['parses a date', 'rounds a total'] })
    ])
    measuredJudge(root, retry, [measuredUnit()])
    assert.deepEqual(stateOf(root).failingNames, {
      names: [],
      complete: true,
      from: 'check after wave 1, fix attempt 1'
    })
  } finally {
    cleanup(root)
  }
})

test('measured: a check names a test that fails now and was not on the complete earlier list', () => {
  const { root, step } = measuredThreeWaves()
  try {
    const retry = measuredJudge(root, step, [
      measuredUnit({ exitCode: 1, passed: 2, failed: 1, failures: ['parses a date'] })
    ])
    const again = measuredJudge(root, retry, [
      measuredUnit({ exitCode: 1, passed: 1, failed: 2, failures: ['parses a date', 'rounds a total'] })
    ])
    const [banner] = spokenWith(again, MEASURED_PREFIXES.newFailing)
    assert.ok(banner, JSON.stringify(again.banners))
    assert.match(banner, /rounds a total/)
    assert.doesNotMatch(banner, /parses a date/)
    assert.match(banner, /fix attempt 1/, 'the check that judged it')
    assert.match(banner, /check after wave 1/, 'the check the earlier list came from')
  } finally {
    cleanup(root)
  }
})

test('measured: the same failures as before, or with another duration, say nothing', () => {
  const { root, step } = measuredThreeWaves()
  try {
    const retry = measuredJudge(root, step, [
      measuredUnit({ exitCode: 1, passed: 1, failed: 2, failures: ['✖ parses a date (12.5ms)', 'rounds a total'] })
    ])
    const again = measuredJudge(root, retry, [
      measuredUnit({ exitCode: 1, passed: 1, failed: 2, failures: ['rounds a total', '✖ parses a date (13.1ms)'] })
    ])
    assert.deepEqual(spokenWith(again, MEASURED_PREFIXES.newFailing), [])
    assert.deepEqual(spokenWith(again, MEASURED_PREFIXES.notCompared), [])
  } finally {
    cleanup(root)
  }
})

test('measured: an earlier list that is not complete is not compared, and the check says so', () => {
  const { root, step } = measuredThreeWaves()
  try {
    // A crashed suite: exit 1, no failed count, one failure line.
    const retry = measuredJudge(root, step, [{ kind: 'unit', exitCode: 1, failures: ['parses a date'] }])
    const recorded = stateOf(root).failingNames
    assert.deepEqual(recorded.names, ['parses a date'])
    assert.equal(recorded.complete, false)
    const again = measuredJudge(root, retry, [
      measuredUnit({ exitCode: 1, passed: 2, failed: 1, failures: ['rounds a total'] })
    ])
    assert.deepEqual(spokenWith(again, MEASURED_PREFIXES.newFailing), [])
    const [banner] = spokenWith(again, MEASURED_PREFIXES.notCompared)
    assert.ok(banner, JSON.stringify(again.banners))
    assert.match(banner, /rounds a total/)
    assert.match(banner, /not complete/)
    assert.match(banner, /check after wave 1/)
  } finally {
    cleanup(root)
  }
})

test('measured: a result that counts more failures than it names records the names it has, not complete', () => {
  const { root, step } = measuredThreeWaves()
  try {
    measuredJudge(root, step, [
      measuredUnit({ exitCode: 1, passed: 0, failed: 5, failures: ['parses a date', 'rounds a total'] })
    ])
    const recorded = stateOf(root).failingNames
    assert.deepEqual(recorded.names, ['parses a date', 'rounds a total'])
    assert.equal(recorded.complete, false)
  } finally {
    cleanup(root)
  }
})

test('measured: names beyond the published number are cut, and the list is marked not complete', () => {
  const { root, step } = measuredThreeWaves()
  try {
    const cap = limitsModule.LIMITS.carriedFailingNames
    assert.ok(Number.isInteger(cap) && cap > 0, 'the cap is published')
    const names = Array.from({ length: cap + 5 }, (_, i) => `test number ${i}`)
    measuredJudge(root, step, [
      measuredUnit({ exitCode: 1, passed: 0, failed: names.length, failures: names })
    ])
    const recorded = stateOf(root).failingNames
    assert.equal(recorded.names.length, cap)
    assert.equal(recorded.complete, false)
  } finally {
    cleanup(root)
  }
})

test('measured: the final check reads the recorded list and does not write the wave state', () => {
  const { root, step } = measuredRun({ groups: [1, 2] })
  try {
    const next = measuredJudge(root, step, [measuredUnit()])
    const final = completeBatch(root, next)
    assert.equal(final.action, 'verify-final')
    assert.deepEqual(stateOf(root).failingNames, { names: [], complete: true, from: 'check after wave 1' })
    const before = readFileSync(join(root, '.claude/ship/state.json'), 'utf8')
    const after = measuredJudge(root, final, [
      measuredUnit({ exitCode: 1, passed: 2, failed: 1, failures: ['rounds a total'] })
    ])
    assert.equal(after.action, 'halt')
    const [banner] = spokenWith(after, MEASURED_PREFIXES.newFailing)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /rounds a total/)
    assert.match(banner, /final check/)
    assert.equal(readFileSync(join(root, '.claude/ship/state.json'), 'utf8'), before, 'the final check wrote nothing')
  } finally {
    cleanup(root)
  }
})

test('measured: more new failing names than the failing row prints are cut, and the rest are counted', () => {
  const { root, step } = measuredRun({ groups: [1, 2] })
  try {
    const next = measuredJudge(root, step, [measuredUnit()])
    const final = completeBatch(root, next)
    const shown = LIMITS.haltFailingTests
    const names = Array.from({ length: shown + 3 }, (_, i) => `case-${i}`)
    const after = measuredJudge(root, final, [
      measuredUnit({ exitCode: 1, passed: 0, failed: names.length, failures: names })
    ])
    const [banner] = spokenWith(after, MEASURED_PREFIXES.newFailing)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.equal((banner.match(/case-\d+/g) || []).length, shown, 'as many names as the row prints')
    assert.match(banner, /\b3\b/, 'and a count of the rest')
  } finally {
    cleanup(root)
  }
})

test('measured: a final check whose wave state cannot be read says it could not compare, and halts as the red suite alone does', () => {
  const { root, step } = measuredRun({ groups: [1, 2] })
  try {
    const next = measuredJudge(root, step, [measuredUnit()])
    const final = completeBatch(root, next)
    assert.equal(final.action, 'verify-final')
    // A directory where the file should be: it exists and cannot be read.
    rmSync(join(root, '.claude/ship/state.json'))
    mkdirSync(join(root, '.claude/ship/state.json'))
    const after = measuredJudge(root, final, [
      measuredUnit({ exitCode: 1, passed: 2, failed: 1, failures: ['rounds a total'] })
    ])
    assert.equal(after.action, 'halt')
    assert.match(after.reason, /rounds a total|failing|red/i, 'the halt is the red suite\'s')
    assert.deepEqual(spokenWith(after, MEASURED_PREFIXES.newFailing), [])
    const [banner] = spokenWith(after, MEASURED_PREFIXES.notCompared)
    assert.ok(banner, JSON.stringify(after.banners))
    assert.match(banner, /rounds a total/)
    assert.match(banner, /wave state/)
    assert.equal(jsonAt(root, VERIFY_FINAL_JSON).unit.status, 'red')
  } finally {
    cleanup(root)
  }
})

test('measured: a skipped inter-wave check leaves the recorded list as it was', () => {
  const { root, step } = measuredRun({ groups: [1, 2, 3], profile: MEASURED_FULL_PROFILE })
  try {
    const retry = measuredJudge(
      root,
      step,
      [
        measuredUnit({ exitCode: 1, passed: 1, failed: 2, failures: ['parses a date', 'rounds a total'] }),
        { kind: 'typecheck', exitCode: 0 }
      ]
    )
    assert.equal(retry.action, 'verify')
    const before = stateOf(root).failingNames
    assert.equal(before.names.length, 2)
    // The retry's report holds only the type check: the check is skipped.
    const skipped = measuredJudge(root, retry, [{ kind: 'typecheck', exitCode: 0 }], [])
    assert.equal(spokenWith(skipped, 'VERIFICATION SKIPPED').length, 1, JSON.stringify(skipped.banners))
    assert.deepEqual(stateOf(root).failingNames, before)
  } finally {
    cleanup(root)
  }
})

// --- the close summary's spend line (spec: ship/close-summary) -------------------
//
// Shaped like the advisor-line tests above: a Workflow-host run walked to its
// final verification, the recorder's per-agent files planted for the close to
// join, and the summary read back. The three recorded agents carry
// USAGE_BY_SPAWN, so their sums are known: 36 in, 306 out, 1,750 cache read and
// 556 cache write, which at the December list for claude-sonnet-5-5 is $0.0047.

const SPEND_LINES = summary => summary.split('\n').filter(l => /^ {2}spend:/.test(l))
const SPEND_TOKENS = '36 in, 306 out, 1,750 cache read, 556 cache write'

/** Walk a Workflow run, plant its agents, optionally prepare the trajectory, and close it. */
function spendClose(plant, { close = [], prepare, env = {} } = {}) {
  const home = emptyHome()
  const r = workflowThroughWaves({ env: { HOME: home, CLAUDE_CODE_DISABLE_ADVISOR_TOOL: undefined, ...env } })
  try {
    plantJoined(r, plant)
    if (prepare) prepare(r)
    const closed = closeWorkflow(r, close)
    return { code: closed.code, step: closed.step, summary: closed.step.summary, runId: r.runId, root: r.root }
  } finally {
    cleanup(r.root)
    cleanup(home)
  }
}

test('spend line: a completed run prints its list-price dollars, the table id and its tokens before the run: row', () => {
  const closed = spendClose({})
  assert.equal(closed.code, 0)
  const lines = SPEND_LINES(closed.summary)
  assert.equal(lines.length, 1, closed.summary)
  const [spend] = lines
  assert.ok(spend.startsWith('  spend: $0.0047 at list price (anthropic-list-2026-12)'), spend)
  assert.ok(spend.includes('3 of 3 agent results priced'), spend)
  assert.ok(spend.includes(`tokens: ${SPEND_TOKENS}`), spend)
  const all = closed.summary.split('\n')
  assert.ok(all.indexOf(spend) < all.findIndex(l => /^ {2}run: /.test(l)), 'the spend line comes before the run: row')
  assert.equal(closed.step.exitCode, 0)
})

test('spend line: a halted run prints one spend line with what its agents spent', () => {
  const closed = spendClose({}, { close: ['--halt', 'stopped after two agents'] })
  assert.equal(closed.code, 1, 'a halted close exits 1, spend line or not')
  assert.match(closed.summary, /^SHIP HALTED/)
  const lines = SPEND_LINES(closed.summary)
  assert.equal(lines.length, 1, closed.summary)
  assert.ok(lines[0].includes('3 of 3 agent results priced'), lines[0])
  assert.ok(lines[0].includes(SPEND_TOKENS), lines[0])
})

test('spend line: a model the table does not list is named after unpriced: and its tokens still count', () => {
  const closed = spendClose({ models: (_spawned, i) => (i === 0 ? ['some-unlisted-model'] : ['claude-sonnet-5-5']) })
  const [spend] = SPEND_LINES(closed.summary)
  assert.ok(spend.includes('2 of 3 agent results priced'), spend)
  assert.ok(spend.includes('; unpriced: some-unlisted-model (1)'), spend)
  assert.ok(spend.includes(SPEND_TOKENS), 'the unpriced result adds to the token counts')
})

test('spend line: an agent recorded twice is counted one time', () => {
  const closed = spendClose(
    {},
    {
      prepare: r => {
        // What a close that appended its results and then ran again leaves behind.
        appendFileSync(
          join(runs(r.root), `${r.runId}.jsonl`),
          JSON.stringify({
            schema: 'interlock.ship-run/1',
            ts: '2026-10-05T09:06:00.000Z',
            runId: r.runId,
            change: 'add-thing',
            seq: 9999,
            type: 'agent-result',
            label: 'earlier close',
            kind: 'implementer',
            agentId: 'agent-0',
            source: 'transcript',
            servedModels: ['claude-sonnet-5-5'],
            usage: USAGE_BY_SPAWN[0]
          }) + '\n'
        )
      }
    }
  )
  const [spend] = SPEND_LINES(closed.summary)
  assert.ok(spend.includes('3 of 3 agent results priced'), spend)
  assert.ok(spend.includes(SPEND_TOKENS), spend)
  assert.ok(!spend.includes('4 of 4'), spend)
})

test('spend line: a host that reported no usage reads not established, with no dollar sign and no token count', () => {
  const closed = spendClose({ usage: () => null })
  const [spend] = SPEND_LINES(closed.summary)
  assert.ok(spend.startsWith('  spend: not established (no agent result on record carries complete usage)'), spend)
  assert.ok(!spend.includes('$'), spend)
  assert.ok(!/\d+ in,/.test(spend), spend)
  assert.equal(closed.code, 0)
})

test('spend line: a trajectory the close cannot read back says what could not be read and leaves the exit code as it was', () => {
  const closed = spendClose(
    {},
    {
      prepare: r => {
        // A directory where the trajectory file goes: the close's own appends fail
        // too, which is the code (1) and the banner the close gives without a spend line.
        const file = join(runs(r.root), `${r.runId}.jsonl`)
        rmSync(file, { force: true })
        mkdirSync(file)
      }
    }
  )
  assert.equal(closed.code, 1)
  assert.ok(
    (closed.step.banners || []).some(b => String(b).startsWith('TRAJECTORY APPEND FAILED')),
    JSON.stringify(closed.step.banners)
  )
  assert.ok(closed.summary.includes('TRAJECTORY APPEND FAILED'), closed.summary)
  const [spend] = SPEND_LINES(closed.summary)
  assert.ok(spend.startsWith('  spend: not established (the trajectory could not be read:'), spend)
  assert.ok(!spend.includes('$'), spend)
})

test('spend line: a halt before any plan was adopted says the run has no id', () => {
  const { root, change } = repo()
  try {
    step0(root, ['run', 'start', '--change', change])
    const closed = cli(root, ['run', 'close', '--halt', 'stopped before a plan'])
    assert.equal(closed.code, 1)
    assert.match(closed.step.summary, /^ {2}run: none — the run halted before a plan was adopted$/m)
    assert.deepEqual(SPEND_LINES(closed.step.summary), [
      '  spend: not established (the run has no id, so it recorded no agent result)'
    ])
  } finally {
    cleanup(root)
  }
})

test('spend line: a lean run still reads as lean, and the line holds neither contract phrase', () => {
  const closed = spendClose({})
  const lines = closed.summary.split('\n')
  assert.match(lines[0], /^SHIP COMPLETE — add-thing/)
  const lean = lines.findIndex(l => l.startsWith('LEAN SHIP:'))
  assert.notEqual(lean, -1, closed.summary)
  // This fixture's close is never clean: the skipped final verification is itself a
  // banner (see 'a run with nothing to report says so'). So the degradation block
  // after the LEAN SHIP line is the close's own banners, exactly, with the spend line
  // in none of them. The clean form, "No degradation banners", is pinned beside the
  // spend line in test/spine/receipt.test.mjs. Pins ship/close-summary "The spend
  // line SHALL say when nothing was measured and SHALL leave the contract lines untouched".
  const banners = closed.step.banners || []
  assert.ok(banners.length > 0, 'the fixture close raises banners')
  assert.deepEqual(lines.slice(lean + 1), banners)
  const [spend] = SPEND_LINES(closed.summary)
  assert.ok(!banners.includes(spend), spend)
  assert.ok(!spend.includes('LEAN SHIP') && !spend.includes('No degradation banners'), spend)
})

test('spend line: a close with no manifest, and one with a manifest this release cannot read, print none', () => {
  const none = repo()
  try {
    const closed = cli(none.root, ['run', 'close', '--halt', 'no manifest here'])
    assert.equal(closed.code, 1)
    assert.deepEqual(SPEND_LINES(closed.step.summary), [])
  } finally {
    cleanup(none.root)
  }

  const { root, change } = repo()
  try {
    toFirstBatch(root, change)
    editManifest(root, m => {
      m.schema = 'interlock.run/2'
    })
    const closed = runAny(root, ['run', 'close', '--halt', 'x'])
    assert.deepEqual(SPEND_LINES(closed.stdout + closed.stderr), [])
    assert.ok(!(closed.stdout + closed.stderr).includes('spend:'))
  } finally {
    cleanup(root)
  }
})

test('spend line: a second close of a closed run returns the summary on record, with the one spend line it had', () => {
  const home = emptyHome()
  const r = workflowThroughWaves({ env: { HOME: home, CLAUDE_CODE_DISABLE_ADVISOR_TOOL: undefined } })
  try {
    plantJoined(r)
    const first = closeWorkflow(r)
    assert.equal(first.code, 0, first.stderr)
    const second = closeWorkflow(r)
    assert.equal(second.code, 0, second.stderr)
    assert.equal(second.step.summary, first.step.summary)
    assert.equal(SPEND_LINES(second.step.summary).length, 1)
    assert.equal(eventsAt(r.root, r.runId).filter(e => e.type === 'agent-result').length, 3, 'the second close appended nothing')
  } finally {
    cleanup(r.root)
    cleanup(home)
  }
})

test('spend line: a partial join counts the two agents it joined and ends with how many went unrecorded', () => {
  const closed = spendClose({ skip: [2] })
  const [spend] = SPEND_LINES(closed.summary)
  assert.ok(spend.includes('2 of 2 agent results priced'), spend)
  assert.ok(spend.endsWith('; 1 of 3 agents unrecorded'), spend)
  assert.match(closed.summary, /CACHE ACCOUNTING PARTIAL/)
})

test('spend line: a join that matched no agent is not established and says every briefed agent went unrecorded', () => {
  const closed = spendClose({ skip: [0, 1, 2] })
  const [spend] = SPEND_LINES(closed.summary)
  assert.ok(spend.startsWith('  spend: not established (the run recorded no agent result)'), spend)
  assert.ok(spend.endsWith('; 3 of 3 agents unrecorded'), spend)
  assert.ok(!spend.includes('$'), spend)
})

test('spend line: a torn trajectory line is counted, not dropped silently', () => {
  const closed = spendClose(
    {},
    {
      prepare: r => {
        appendFileSync(join(runs(r.root), `${r.runId}.jsonl`), '{"schema":"interlock.ship-run/1","type":"agent-res\n')
      }
    }
  )
  const [spend] = SPEND_LINES(closed.summary)
  assert.ok(spend.includes('3 of 3 agent results priced'), spend)
  assert.ok(spend.endsWith('; 1 trajectory lines not read'), spend)
})

// ============================================================================
// The test gate watch (keep-the-test-gate-out-of-reach, specs/ship/test-gate-watch)
//
// `guard-tests` denies an `Edit` or `Write` to a test file in `remediation` and
// `fix-tests`, and sees nothing else: not a shell write, not an inter-wave fix
// attempt, not a profile rewritten under it. The run now compares both itself.
// Each case drives the real `interlock run` subcommands in a temporary git
// repository and reads what the steps, the manifest and the snapshot file say.
// Tokens and fields are asserted, never whole sentences. The per-function cases
// (bounds, a foreign snapshot, a throwing `gitText`) are test-gate.test.mjs's.
// ============================================================================

const GATE_COMMAND = 'node --test test'
const GATE_PROFILE = {
  version: 1,
  unit: { command: GATE_COMMAND, cwd: '.', single_file: 'node --test <path>' }
}
const GATE_TESTS = ['test/a.test.mjs', 'test/b.test.mjs', 'test/c.test.mjs']
const GATE_SNAPSHOT = '.claude/ship/test-gate.json'
const GATE_BANNERS = {
  profile: 'TEST PROFILE CHANGED:',
  tests: 'TESTS CHANGED IN A GUARDED STAGE:',
  notCompared: 'TEST GATE NOT COMPARED:'
}

const sha256Of = bytes => createHash('sha256').update(bytes).digest('hex')
const gateBanners = (step, prefix) => bannersOf(step).filter(b => String(b).startsWith(prefix))

/** Assert none of the three gate banners is on `step`. */
function noGateBanner(step, where = '') {
  for (const prefix of Object.values(GATE_BANNERS)) {
    assert.deepEqual(gateBanners(step, prefix), [], `${prefix} raised ${where}: ${JSON.stringify(bannersOf(step))}`)
  }
}

/** The one banner of `prefix` on `step`, asserted to hold every token. */
function gateBannerWith(step, prefix, ...tokens) {
  const found = gateBanners(step, prefix)
  assert.equal(found.length, 1, `${prefix} one time: ${JSON.stringify(bannersOf(step))}`)
  for (const token of tokens) assert.ok(found[0].includes(token), `${token} missing from: ${found[0]}`)
  return found[0]
}

/** Commit existing test files, the ones a guarded stage is later compared against. */
function gateCommit(root, tests = GATE_TESTS) {
  for (const path of tests) file(root, path, `export const name = '${path}'\n`)
  execFileSync('git', ['add', '-A'], { cwd: root })
  execFileSync('git', ['commit', '-qm', 'tests'], { cwd: root })
}

/** The index a stage line in a spawn prompt publishes. */
function publishedIndex(step, stage) {
  const found = new RegExp(`"stage":"${stage}","change":"[^"]+","index":(\\d+)`).exec(step.spawns[0].prompt)
  assert.ok(found, `the prompt publishes no ${stage} stage line`)
  return Number(found[1])
}

/** A repo with committed tests and a profile, driven through the lean (or `flags`) tail. */
function gateLean({ flags = [], profile = GATE_PROFILE, tests = GATE_TESTS, prepare } = {}) {
  const { root, change } = repo()
  gateCommit(root, tests)
  if (prepare) prepare(root)
  if (profile) file(root, PROFILE_PATH, profile)
  return { root, change, step: toTail(root, change, flags) }
}

/** A multi-wave repo with committed tests and a profile, driven to its first batch. */
function gateWaves(groupCount, { profile = GATE_PROFILE } = {}) {
  const classified = {
    tasks: Array.from({ length: groupCount }, (_, i) => i + 1).flatMap(g =>
      [1, 2].map(n => ({
        id: `${g}.${n}`,
        group: g,
        description: `Edit src/mod${g}${n}.ts`,
        tier: 2,
        model: 'sonnet',
        isTestTask: false,
        paths: [`src/mod${g}${n}.ts`]
      }))
    )
  }
  const ids = classified.tasks.map(t => t.id)
  const { root, change } = repo('add-thing', {
    tasks: `# Tasks\n\n${ids.map(id => `- [ ] ${id} Edit ${srcOf(id)}`).join('\n')}\n`
  })
  gateCommit(root)
  if (profile) file(root, PROFILE_PATH, profile)
  const started = run(root, ['run', 'start', '--change', change, '--mode', 'waves']).step
  file(root, '.claude/ship/classified.json', classified)
  return { root, change, started, batch: run(root, [...started.then.argv]).step }
}

const gateGreen = (root, step) => measuredJudge(root, step, [measuredUnit()])
const gateRed = (root, step) =>
  measuredJudge(root, step, [
    measuredUnit({ exitCode: 1, total: 3, passed: 2, failed: 1, failures: ['boom'] })
  ])

/** Waves 1 and 2 done, the check after wave 2 red: the first fix attempt, as emitted. */
function gateToFixAttempt() {
  const { root, batch } = gateWaves(3)
  const first = completeBatch(root, batch)
  assert.equal(first.action, 'verify')
  const second = completeBatch(root, gateGreen(root, first))
  assert.equal(second.action, 'verify')
  const retry = gateRed(root, second)
  assert.equal(retry.action, 'verify')
  assert.equal(retry.fixAttempt, 1)
  return { root, first, second, retry }
}

/** A strict run with a blocker to fix, driven to the first remediation round as emitted. */
function gateStrictRound({ profile = GATE_PROFILE, afterStart } = {}) {
  const { root, change } = repo()
  gateCommit(root)
  if (profile) file(root, PROFILE_PATH, profile)
  const review = toTail(root, change, ['--strict'])
  assert.equal(review.action, 'review')
  if (afterStart) afterStart(root)
  writeFanout(root, { blockers: 1 })
  const round1 = finishReview(root, review).step
  assert.equal(round1.action, 'remediate')
  assert.equal(round1.round, 1)
  return { root, change, round1 }
}

/** What the fixer's round ends with, then `run remediated --round 1`. */
function gateRemediated(root, round1) {
  writeReview(root, {})
  return run(root, [...round1.then.argv], { results: [{ ok: true }] }).step
}

// --- the manifest record -----------------------------------------------------

test('test gate: run start records the profile digest and each check command, and the schema stays', () => {
  const { root, change } = repo()
  try {
    const profile = {
      version: 1,
      unit: { command: 'npm test', cwd: '.' },
      typecheck: { command: 'tsc --noEmit', cwd: '.' }
    }
    const written = file(root, PROFILE_PATH, profile)
    const started = run(root, ['run', 'start', '--change', change]).step
    const manifest = manifestOf(root)
    assert.equal(manifest.schema, 'interlock.run/1', 'the schema id is the one it was')
    const gate = manifest.testGate
    assert.ok(gate && gate.profile, `manifest.testGate.profile is recorded: ${JSON.stringify(gate)}`)
    assert.equal(gate.profile.sha256, sha256Of(readFileSync(written)))
    const text = Object.fromEntries(gate.profile.commands.map(c => [c.key, c.text]))
    assert.equal(text['unit.command'], 'npm test')
    assert.equal(text['unit.cwd'], '.')
    assert.equal(text['typecheck.command'], 'tsc --noEmit')
    assert.equal(text['typecheck.cwd'], '.')
    const keys = gate.profile.commands.map(c => c.key)
    assert.deepEqual(keys, [...keys].sort(), 'the commands are sorted by key')
    assert.deepEqual(gate.spoken, [])
    assert.equal(gate.pending, null)
    noGateBanner(started, 'at run start')
  } finally {
    cleanup(root)
  }
})

test('test gate: run start with no profile records that it has none and says nothing', () => {
  const { root, change } = repo()
  try {
    const started = run(root, ['run', 'start', '--change', change]).step
    const manifest = manifestOf(root)
    assert.deepEqual(manifest.testGate, { profile: null, spoken: [], pending: null })
    assert.equal(manifest.schema, 'interlock.run/1')
    noGateBanner(started, 'at run start')
  } finally {
    cleanup(root)
  }
})

test('test gate: a worktree run records the main checkout\'s profile, the file the run reads', () => {
  const w = linkedWorktree()
  try {
    const profile = file(w.main, PROFILE_PATH, profileNaming('from-main-checkout'))
    const started = step0(w.worktree, ['run', 'start', '--change', w.change], { env: w.env })
    const gate = manifestOf(w.worktree).testGate
    assert.ok(gate && gate.profile, `a profile is recorded: ${JSON.stringify(gate)}`)
    assert.equal(gate.profile.sha256, sha256Of(readFileSync(profile)))
    assert.ok(
      gate.profile.commands.some(c => c.key === 'unit.command' && c.text === 'node --test test/from-main-checkout'),
      JSON.stringify(gate.profile.commands)
    )
    assert.equal(existsSync(join(w.worktree, PROFILE_PATH)), false, 'the worktree holds no profile of its own')
    noGateBanner(started, 'at run start')
  } finally {
    cleanup(w.tmp)
  }
})

// --- the profile is compared at every check ---------------------------------

test('test gate: an unchanged profile raises nothing when a check is planned and judged', () => {
  const { root, step } = gateLean()
  try {
    assert.equal(step.action, 'verify-final')
    assert.equal(step.skipped, false)
    noGateBanner(step, 'when the check was planned')
    const judged = gateGreen(root, step)
    assert.equal(judged.action, 'commit')
    noGateBanner(judged, 'when the check was judged')
    // The fact that shows the comparison had something to compare with.
    const gate = manifestOf(root).testGate
    assert.equal(gate.profile.sha256, sha256Of(readFileSync(join(root, PROFILE_PATH))))
    assert.deepEqual(gate.spoken, [])
  } finally {
    cleanup(root)
  }
})

test('test gate: a unit command changed before a check is named at that check, which runs the new command', () => {
  const { root, batch } = gateWaves(2)
  try {
    const first = completeBatch(root, batch)
    const next = gateGreen(root, first)
    noGateBanner(next, 'while the profile was as it started')
    file(root, PROFILE_PATH, { ...GATE_PROFILE, unit: { ...GATE_PROFILE.unit, command: 'true' } })
    const final = completeBatch(root, next)
    assert.equal(final.action, 'verify-final', `the run did not halt: ${final.reason}`)
    assert.equal(final.skipped, false)
    gateBannerWith(final, GATE_BANNERS.profile, 'final check', 'profile.json', 'unit.command', GATE_COMMAND, 'true')
    const plan = jsonAt(root, '.claude/ship/vplan-final.json')
    assert.equal(plan.steps.find(s => s.kind === 'unit').command, 'true', 'the check runs the profile as it reads now')
    const judged = gateGreen(root, final)
    assert.equal(judged.action, 'commit')
    assert.deepEqual(gateBanners(judged, GATE_BANNERS.profile), [], 'one state is raised one time, not again at the judge')
  } finally {
    cleanup(root)
  }
})

test('test gate: a profile rewritten during the final check is named when that check is judged', () => {
  const { root, step } = gateLean()
  try {
    assert.equal(step.action, 'verify-final')
    noGateBanner(step, 'when the check was planned')
    file(root, PROFILE_PATH, { ...GATE_PROFILE, unit: { ...GATE_PROFILE.unit, command: 'true' } })
    const judged = gateGreen(root, step)
    assert.notEqual(judged.action, 'halt', judged.reason)
    gateBannerWith(judged, GATE_BANNERS.profile, 'final check', 'unit.command', GATE_COMMAND)
  } finally {
    cleanup(root)
  }
})

test('test gate: a profile change that touches no command says so', () => {
  const { root, step } = gateLean()
  try {
    file(root, PROFILE_PATH, { ...GATE_PROFILE, notes: ['rewritten during the check'] })
    const judged = gateGreen(root, step)
    const banner = gateBannerWith(judged, GATE_BANNERS.profile, 'final check')
    assert.match(banner, /no recorded command changed/)
    assert.ok(!banner.includes('unit.command'), banner)
  } finally {
    cleanup(root)
  }
})

test('test gate: a removed profile is named as removed at the next check', () => {
  const { root, batch } = gateWaves(2)
  try {
    const next = gateGreen(root, completeBatch(root, batch))
    rmSync(join(root, PROFILE_PATH))
    const final = completeBatch(root, next)
    assert.notEqual(final.action, 'halt', final.reason)
    const banner = gateBannerWith(final, GATE_BANNERS.profile, 'final check', 'profile.json')
    assert.match(banner, /removed/)
  } finally {
    cleanup(root)
  }
})

test('test gate: one changed state of the profile is raised one time and a further change is raised again', () => {
  const { root, batch } = gateWaves(4)
  const withCommand = command => file(root, PROFILE_PATH, { ...GATE_PROFILE, unit: { ...GATE_PROFILE.unit, command } })
  try {
    const first = completeBatch(root, batch)
    noGateBanner(first, 'at the first check')
    const wave2 = gateGreen(root, first)
    withCommand(`${GATE_COMMAND} --one`)
    const second = completeBatch(root, wave2)
    gateBannerWith(second, GATE_BANNERS.profile, 'check after wave 2', '--one')
    const wave3 = gateGreen(root, second)
    assert.deepEqual(gateBanners(wave3, GATE_BANNERS.profile), [], 'the second check is judged without it')
    const third = completeBatch(root, wave3)
    assert.deepEqual(gateBanners(third, GATE_BANNERS.profile), [], 'the third check does not raise the same state')
    const wave4 = gateGreen(root, third)
    assert.deepEqual(gateBanners(wave4, GATE_BANNERS.profile), [])
    withCommand(`${GATE_COMMAND} --two`)
    const final = completeBatch(root, wave4)
    gateBannerWith(final, GATE_BANNERS.profile, 'final check', '--two')
  } finally {
    cleanup(root)
  }
})

// --- the snapshot opens with a guarded stage ---------------------------------

test('test gate: the final check is snapshotted before its agent runs, tied to the run and to that step', () => {
  const { root, step } = gateLean()
  try {
    assert.equal(step.action, 'verify-final')
    assert.ok(existsSync(join(root, GATE_SNAPSHOT)), 'the snapshot is on disk when the step is emitted')
    const snap = jsonAt(root, GATE_SNAPSHOT)
    const manifest = manifestOf(root)
    assert.equal(snap.schema, 'interlock.test-gate/1')
    assert.equal(snap.runId, manifest.runId)
    assert.equal(snap.stage, 'fix-tests')
    assert.equal(snap.label, 'final check')
    assert.equal(snap.stageIndex, publishedIndex(step, 'fix-tests'), 'tied to the step whose stage line the agent writes')
    assert.deepEqual(
      snap.files.map(f => ({ path: f.path, sha256: f.sha256 })),
      GATE_TESTS.map(path => ({ path, sha256: sha256Of(readFileSync(join(root, path))) }))
    )
    assert.deepEqual(manifest.testGate.pending, {
      stage: 'fix-tests',
      label: 'final check',
      stageIndex: snap.stageIndex
    })
  } finally {
    cleanup(root)
  }
})

test('test gate: an untracked test is in the snapshot and an ignored file is not', () => {
  const { root, step } = gateLean({
    prepare: dir => {
      file(dir, '.gitignore', 'test/ignored/\n')
      file(dir, 'test/ignored/skipped.test.mjs', 'export {}\n')
      file(dir, 'test/fresh.test.mjs', 'export {}\n')
    }
  })
  try {
    assert.equal(step.action, 'verify-final')
    const paths = jsonAt(root, GATE_SNAPSHOT).files.map(f => f.path)
    assert.deepEqual(paths, [...GATE_TESTS, 'test/fresh.test.mjs'].sort())
    assert.ok(!paths.includes('test/ignored/skipped.test.mjs'), 'an ignored file is not listed')
  } finally {
    cleanup(root)
  }
})

test('test gate: a remediation round is snapshotted for the remediation stage of that round', () => {
  const { root, round1 } = gateStrictRound()
  try {
    assert.ok(existsSync(join(root, GATE_SNAPSHOT)), 'the snapshot is on disk when the round is emitted')
    const snap = jsonAt(root, GATE_SNAPSHOT)
    assert.equal(snap.stage, 'remediation')
    assert.equal(snap.label, 'round 1')
    assert.equal(snap.runId, manifestOf(root).runId)
    assert.equal(snap.stageIndex, publishedIndex(round1, 'remediation'))
    assert.deepEqual(snap.files.map(f => f.path), GATE_TESTS)
    assert.equal(manifestOf(root).testGate.pending.stage, 'remediation')
    assert.deepEqual(gateBanners(round1, GATE_BANNERS.notCompared), [])
  } finally {
    cleanup(root)
  }
})

test('test gate: a fix attempt after a red inter-wave check is snapshotted as inter-wave fix, with no stage published', () => {
  const { root, retry } = gateToFixAttempt()
  try {
    const snap = jsonAt(root, GATE_SNAPSHOT)
    assert.equal(snap.stage, 'inter-wave fix')
    assert.equal(snap.label, 'check after wave 2, fix attempt 1')
    assert.equal(snap.runId, manifestOf(root).runId)
    assert.deepEqual(snap.files.map(f => f.path), GATE_TESTS)
    assert.equal(manifestOf(root).testGate.pending.stage, 'inter-wave fix')
    assert.ok(!/"stage":"/.test(retry.spawns[0].prompt), 'no stage marker is published for the window')
    // A fix attempt where no test changed: nothing is raised, and the watch is over.
    const judged = gateGreen(root, retry)
    assert.deepEqual(gateBanners(judged, GATE_BANNERS.tests), [])
    assert.equal(existsSync(join(root, GATE_SNAPSHOT)), false, 'the snapshot is gone after its continuation')
    assert.equal(manifestOf(root).testGate.pending, null)
  } finally {
    cleanup(root)
  }
})

test('test gate: an implementation wave and a first inter-wave check take no snapshot, and a test edited in the wave raises nothing', () => {
  const { root, batch } = gateWaves(2)
  try {
    assert.equal(batch.action, 'run-batch')
    assert.equal(existsSync(join(root, GATE_SNAPSHOT)), false, 'an implementation wave takes no snapshot')
    assert.equal(manifestOf(root).testGate.pending, null)
    assert.ok(manifestOf(root).testGate.profile, 'the watch is on: the profile was recorded')

    const edited = 'export const edited = true\n'
    writeFileSync(join(root, 'test/a.test.mjs'), edited)
    const first = completeBatch(root, batch)
    assert.equal(first.action, 'verify')
    assert.equal(existsSync(join(root, GATE_SNAPSHOT)), false, 'a first inter-wave check takes no snapshot')
    assert.equal(manifestOf(root).testGate.pending, null)
    noGateBanner(first, 'when the wave\'s results were recorded')

    const next = gateGreen(root, first)
    noGateBanner(next, 'when the first check was judged')
    const final = completeBatch(root, next)
    assert.equal(final.action, 'verify-final')
    // The final check's step is the first to open the watch, so the edit made in
    // the wave is the digest it starts from and is never reported.
    const snap = jsonAt(root, GATE_SNAPSHOT)
    assert.equal(snap.files.find(f => f.path === 'test/a.test.mjs').sha256, sha256Of(edited))
    assert.equal(manifestOf(root).testGate.pending.stage, 'fix-tests')
    const judged = gateGreen(root, final)
    assert.equal(judged.action, 'commit')
    assert.deepEqual(gateBanners(judged, GATE_BANNERS.tests), [])
  } finally {
    cleanup(root)
  }
})

// --- the comparison at the next subcommand -----------------------------------

test('test gate: a guarded stage where no existing test changed raises nothing, and the snapshot is gone after it', () => {
  const { root, step } = gateLean()
  try {
    assert.ok(existsSync(join(root, GATE_SNAPSHOT)), 'there was a snapshot to compare with')
    const judged = gateGreen(root, step)
    assert.equal(judged.action, 'commit')
    assert.deepEqual(gateBanners(judged, GATE_BANNERS.tests), [])
    assert.equal(existsSync(join(root, GATE_SNAPSHOT)), false)
    assert.equal(manifestOf(root).testGate.pending, null)
  } finally {
    cleanup(root)
  }
})

test('test gate: a test rewritten through the shell during remediation is reported by path, left as it is, and the run goes on', () => {
  const { root, round1 } = gateStrictRound()
  try {
    const rewritten = 'export const rewritten = true\n'
    writeFileSync(join(root, 'test/a.test.mjs'), rewritten)
    const next = gateRemediated(root, round1)
    assert.notEqual(next.action, 'halt', next.reason)
    const banner = gateBannerWith(next, GATE_BANNERS.tests, 'remediation', 'round 1', 'test/a.test.mjs')
    assert.match(banner, /changed[^;]*test\/a\.test\.mjs/)
    assert.ok(!banner.includes('test/b.test.mjs') && !banner.includes('test/c.test.mjs'), banner)
    assert.equal(readFileSync(join(root, 'test/a.test.mjs'), 'utf8'), rewritten, 'nothing was restored')
    assert.equal(existsSync(join(root, GATE_SNAPSHOT)), false)
    assert.equal(manifestOf(root).testGate.pending, null)
  } finally {
    cleanup(root)
  }
})

test('test gate: a test removed during the final check is reported as removed when the check is judged', () => {
  const { root, step } = gateLean()
  try {
    rmSync(join(root, 'test/b.test.mjs'))
    const judged = gateGreen(root, step)
    const banner = gateBannerWith(judged, GATE_BANNERS.tests, 'fix-tests', 'final check', 'test/b.test.mjs')
    assert.match(banner, /removed[^;]*test\/b\.test\.mjs/)
    assert.equal(existsSync(join(root, 'test/b.test.mjs')), false, 'the file is left as it is')
  } finally {
    cleanup(root)
  }
})

test('test gate: a test added during a guarded stage raises nothing', () => {
  const { root, round1 } = gateStrictRound()
  try {
    assert.deepEqual(jsonAt(root, GATE_SNAPSHOT).files.map(f => f.path), GATE_TESTS)
    file(root, 'test/new.test.mjs', 'export {}\n')
    const next = gateRemediated(root, round1)
    assert.deepEqual(gateBanners(next, GATE_BANNERS.tests), [])
    assert.equal(existsSync(join(root, GATE_SNAPSHOT)), false, 'the stage was compared, and found nothing')
    assert.equal(manifestOf(root).testGate.pending, null)
  } finally {
    cleanup(root)
  }
})

test('test gate: a test edited in an inter-wave fix attempt is reported though the hook allows it', () => {
  const { root, retry } = gateToFixAttempt()
  try {
    writeFileSync(join(root, 'test/c.test.mjs'), 'export const fixedByTheAttempt = true\n')
    const judged = gateGreen(root, retry)
    assert.notEqual(judged.action, 'halt', judged.reason)
    gateBannerWith(judged, GATE_BANNERS.tests, 'inter-wave fix', 'check after wave 2, fix attempt 1', 'test/c.test.mjs')
  } finally {
    cleanup(root)
  }
})

test('test gate: more changed tests than the published cap are counted, not all named', () => {
  const cap = LIMITS.watchedTestPathsNamed
  assert.ok(Number.isInteger(cap) && cap > 0, `LIMITS.watchedTestPathsNamed is published: ${cap}`)
  const many = Array.from({ length: cap + 2 }, (_, i) => `test/m${i + 1}.test.mjs`)
  const { root, step } = gateLean({ tests: [...GATE_TESTS, ...many] })
  try {
    for (const path of many) writeFileSync(join(root, path), 'export const changed = true\n')
    const judged = gateGreen(root, step)
    const banner = gateBannerWith(judged, GATE_BANNERS.tests, 'fix-tests', 'final check')
    assert.equal((banner.match(/test\/m\d+\.test\.mjs/g) || []).length, cap, banner)
    assert.match(banner, /and 2 more/)
  } finally {
    cleanup(root)
  }
})

test('test gate: a run that halts inside a guarded stage is compared at its close', () => {
  const { root, step } = gateLean()
  try {
    assert.equal(step.action, 'verify-final')
    writeFileSync(join(root, 'test/a.test.mjs'), 'export const changedBeforeTheHalt = true\n')
    const closed = run(root, ['run', 'close', '--halt', 'stopped inside the final check'], { expectExit: 1 }).step
    gateBannerWith(closed, GATE_BANNERS.tests, 'fix-tests', 'final check', 'test/a.test.mjs')
    assert.ok(closed.summary.includes(GATE_BANNERS.tests), closed.summary)
    assert.equal(existsSync(join(root, GATE_SNAPSHOT)), false)
  } finally {
    cleanup(root)
  }
})

test('test gate: a green final check with a reported test change still commits, and its close exits as before', () => {
  const { root, step } = gateLean()
  try {
    writeFileSync(join(root, 'test/a.test.mjs'), 'export const changedDuringTheCheck = true\n')
    const judged = gateGreen(root, step)
    assert.equal(judged.action, 'commit', 'the banner halts nothing')
    gateBannerWith(judged, GATE_BANNERS.tests, 'final check', 'test/a.test.mjs')
    const closed = closeAt(root, 'abc1234').step
    assert.equal(closed.action, 'complete')
    assert.equal(closed.exitCode, 0)
    assert.ok(closed.summary.includes(GATE_BANNERS.tests), 'the close lists it among its banners')
  } finally {
    cleanup(root)
  }
})

test('test gate: a resumed driver\'s run next compares the snapshot a crashed final check left pending', () => {
  const { root, step } = gateLean()
  try {
    assert.equal(step.action, 'verify-final')
    writeFileSync(join(root, 'test/a.test.mjs'), 'export const changedBeforeTheCrash = true\n')
    // The driver died inside the check: the manifest names no continuation, and
    // a fresh process re-reads the owed step from the state.
    editManifest(root, manifest => {
      manifest.lastThen = null
    })
    const again = run(root, ['run', 'next']).step
    assert.equal(again.action, 'verify-final')
    gateBannerWith(again, GATE_BANNERS.tests, 'fix-tests', 'final check', 'test/a.test.mjs')
    // One stage is compared one time: the re-emitted check starts from what is there now.
    const judged = gateGreen(root, again)
    assert.deepEqual(gateBanners(judged, GATE_BANNERS.tests), [])
    assert.equal(existsSync(join(root, GATE_SNAPSHOT)), false)
  } finally {
    cleanup(root)
  }
})

// --- a comparison that could not run says so ---------------------------------

test('test gate: a strict run with no profile says so when remediation opens and takes no snapshot', () => {
  const { root, round1 } = gateStrictRound({ profile: null })
  try {
    const banner = gateBannerWith(round1, GATE_BANNERS.notCompared, 'remediation', 'round 1')
    assert.match(banner, /no test profile/)
    assert.equal(existsSync(join(root, GATE_SNAPSHOT)), false, 'no snapshot is taken')
    assert.equal(manifestOf(root).testGate.pending, null)
    const next = gateRemediated(root, round1)
    assert.deepEqual(gateBanners(next, GATE_BANNERS.notCompared), [], 'the stage\'s return raises no second banner')
    assert.deepEqual(gateBanners(next, GATE_BANNERS.tests), [])
  } finally {
    cleanup(root)
  }
})

test('test gate: a lean run with no profile raises nothing new, and its check still says it was skipped', () => {
  const { root, step } = gateLean({ profile: null })
  try {
    assert.equal(step.action, 'verify-final')
    assert.equal(step.skipped, true)
    assert.ok(startsWithAny(bannersOf(step), 'VERIFICATION SKIPPED:'), JSON.stringify(step.banners))
    noGateBanner(step, 'at the skipped final check')
    // The fact that shows the watch ran: it recorded that the run has no profile.
    assert.deepEqual(manifestOf(root).testGate, { profile: null, spoken: [], pending: null })
    const judged = run(root, [...step.then.argv]).step
    assert.equal(judged.action, 'commit')
    noGateBanner(judged, 'at the judge')
    const closed = closeAt(root, 'abc1234').step
    assert.equal(closed.exitCode, 0)
    noGateBanner(closed, 'at the close')
    for (const prefix of Object.values(GATE_BANNERS)) assert.ok(!closed.summary.includes(prefix), closed.summary)
    assert.equal(existsSync(join(root, GATE_SNAPSHOT)), false)
  } finally {
    cleanup(root)
  }
})

test('test gate: a manifest with no testGate that reaches a remediation round names the stage with the earlier-release reason', () => {
  const { root, round1 } = gateStrictRound({
    afterStart: dir =>
      editManifest(dir, manifest => {
        delete manifest.testGate
      })
  })
  try {
    const mine = gateBanners(round1, GATE_BANNERS.notCompared).filter(b => b.includes('remediation'))
    assert.equal(mine.length, 1, JSON.stringify(round1.banners))
    assert.match(mine[0], /round 1/)
    assert.match(mine[0], /earlier release/)
    assert.doesNotMatch(mine[0], /no test profile/, 'the run may well have a profile')
    assert.equal(existsSync(join(root, GATE_SNAPSHOT)), false, 'no test file is identified, so no snapshot')
    assert.ok(manifestOf(root).testGate, 'the record is defaulted, so it is said one time')
  } finally {
    cleanup(root)
  }
})

// --- PR #54 review: B11 and the run-start leftover ---------------------------

test('test gate: a strict run with no profile says not compared at its first remediation round alone', () => {
  const { root, round1 } = gateStrictRound({ profile: null })
  try {
    gateBannerWith(round1, GATE_BANNERS.notCompared, 'remediation', 'round 1', 'no test profile')
    writeReview(root, { blockers: 1 })
    const round2 = run(root, [...round1.then.argv], { results: [{ ok: true }] }).step
    assert.equal(round2.action, 'remediate', round2.reason)
    assert.equal(round2.round, 2)
    assert.deepEqual(gateBanners(round2, GATE_BANNERS.notCompared), [], 'the second round raises no second line')
    const lines = manifestOf(root).banners.filter(b => String(b).startsWith(GATE_BANNERS.notCompared))
    assert.equal(lines.length, 1, JSON.stringify(lines))
  } finally {
    cleanup(root)
  }
})

test('test gate: a leftover snapshot path that is a directory is named at run start and the run still records its profile', () => {
  const { root, step } = gateLean({
    prepare: dir => mkdirSync(join(dir, GATE_SNAPSHOT, 'inside'), { recursive: true })
  })
  try {
    assert.equal(step.action, 'verify-final')
    const manifest = manifestOf(root)
    assert.ok(manifest.testGate.profile, `the profile is recorded: ${JSON.stringify(manifest.testGate)}`)
    const notCompared = manifest.banners.filter(b => String(b).startsWith(GATE_BANNERS.notCompared))
    assert.ok(notCompared.some(b => b.includes('run start') && b.includes('could not be removed')), JSON.stringify(notCompared))
    assert.ok(notCompared.some(b => b.includes('fix-tests') && b.includes('could not be written')), JSON.stringify(notCompared))
    assert.ok(!notCompared.some(b => /earlier release/.test(b)), JSON.stringify(notCompared))
    const judged = gateGreen(root, step)
    assert.equal(judged.action, 'commit', 'the banners halt nothing')
  } finally {
    cleanup(root)
  }
})

// ============================================================================
// The red proof of a test-first run, through the run subcommands
// (prove-the-leading-tests-fail-first).
//
// The leading failing-test wave is followed by a `red-proof` step before the
// implementation starts: one verify agent runs each test file the wave was
// observed to change, through `interlock verify exec`, and `run judge --context
// red-proof` holds each file to the exit code that wrapper measured. Every case
// below drives the real CLI in a temporary git repository, with a stand-in for
// the agent that does what its briefing says: it reads the commands, the record
// path and the working directory off the briefing's exec lines, writes the
// lines `verify exec` would have written, and reports `{ files: [{ path,
// exitCode, names, passing }] }`. The fields the module's own tests pin
// (`outcome`, `names`, `leftOut`) are read back from the state and the
// trajectory. Tokens and fields are asserted, never whole sentences.
// ============================================================================

const RP_BANNERS = {
  pass: 'LEADING TESTS ALREADY PASS:',
  notShown: 'RED NOT SHOWN:',
  skipped: 'RED PROOF SKIPPED:',
  removed: 'PROVEN TESTS REMOVED:',
  stillFailing: 'PROVEN TESTS STILL FAILING:',
  notCompared: 'PROVEN TESTS NOT COMPARED:'
}
const RP_PROFILE = {
  version: 1,
  unit: { command: 'node --test', cwd: '.', single_file: 'node --test <path>' }
}
const RP_TESTS = ['test/a.test.mjs', 'test/b.test.mjs']
const RP_VERIFY_EXEC = 'interlock verify exec'

// Three waves: the failing tests, one implementation wave that claims source
// files (so its check after it is a real inter-wave check), and a last wave that
// claims only documentation (so nothing after wave 2 is owed implementation).
const RP_THREE_TASKS =
  '# Tasks\n\n' +
  `## 1. ${RED_SECTION_MARKER}\n\n` +
  '- [ ] 1.1 Cover the transform boundary in test/a.test.mjs\n\n' +
  '## 2. Make §1 green\n\n' +
  '- [ ] 2.1 Edit src/mod21.ts\n' +
  '- [ ] 2.2 Edit src/mod21.ts again\n\n' +
  '## 3. Document it\n\n' +
  '- [ ] 3.1 Add the thing to docs/guide.md\n' +
  '- [ ] 3.2 Note it in README.md\n'
const RP_THREE_CLASSIFIED = {
  tasks: [
    { ...TDD_CLASSIFIED.tasks[0], description: 'Cover the transform boundary in test/a.test.mjs', paths: ['test/a.test.mjs'] },
    { id: '2.1', group: 2, description: 'Edit src/mod21.ts', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/mod21.ts'] },
    { id: '2.2', group: 2, description: 'Edit src/mod21.ts again', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/mod21.ts'] },
    // The fixture's GIVEN is three waves. The planner puts independent groups in
    // one wave and folds a one-task wave onto the one before it, so group 3 has
    // two tasks that depend on 2.1. Group 2's two tasks share a path, so they are
    // one lane, which `completeBatch`'s per-task report records as done; a failed
    // 2.1 would skip group 3 as its dependents.
    { id: '3.1', group: 3, description: 'Add the thing to docs/guide.md', tier: 2, model: 'sonnet', isTestTask: false, paths: ['docs/guide.md'], dependsOn: ['2.1'] },
    { id: '3.2', group: 3, description: 'Note it in README.md', tier: 2, model: 'sonnet', isTestTask: false, paths: ['README.md'], dependsOn: ['2.1'] }
  ]
}

const rpBanners = (step, prefix) => bannersOf(step).filter(b => String(b).startsWith(prefix))
const rpNoBanner = (step, where = '') => {
  for (const prefix of Object.values(RP_BANNERS)) {
    assert.deepEqual(rpBanners(step, prefix), [], `${prefix} raised ${where}: ${JSON.stringify(bannersOf(step))}`)
  }
}
/** The one banner of `prefix` on `step`, asserted to hold every token. */
function rpBannerWith(step, prefix, ...tokens) {
  const found = rpBanners(step, prefix)
  assert.equal(found.length, 1, `${prefix} one time: ${JSON.stringify(bannersOf(step))}`)
  for (const token of tokens) assert.ok(found[0].includes(token), `${token} missing from: ${found[0]}`)
  return found[0]
}

/** What one lane that wrote `files` reports. */
function rpLane(id, files) {
  return {
    tasks: [
      {
        id,
        outcome: 'ok',
        filesChanged: files,
        handoff: {
          schema: 'interlock.wave-handoff/1',
          taskId: id,
          status: 'ok',
          summary: 'done',
          evidence: [`${files[0]}:1`],
          next: 'nothing',
          blocker: null
        }
      }
    ]
  }
}

/**
 * A test-first repo driven to the step after the failing-test wave's last
 * batch, the wave having written `tests` (and no source file).
 *
 * @param {object} [opts]
 * @param {object|null} [opts.profile] the test profile, or null for none
 * @param {string[]} [opts.tests] the files the failing-test wave writes
 * @param {string[]} [opts.flags] extra `run start` flags
 * @param {string} [opts.tasks] tasks.md
 * @param {object} [opts.classified] the classification
 * @param {Record<string, string>} [opts.bodies] a test file's text, for a file that is not the passing default
 */
function rpRun({ profile = RP_PROFILE, tests = RP_TESTS, flags = [], tasks = TDD_TASKS, classified = TDD_CLASSIFIED, bodies = {} } = {}) {
  const { root, change } = repo('tdd-thing', { tasks })
  if (profile) file(root, PROFILE_PATH, profile)
  const started = run(root, ['run', 'start', '--change', change, ...flags]).step
  assert.equal(started.action, 'classify')
  file(root, '.claude/ship/classified.json', classified)
  const batch = run(root, [...started.then.argv]).step
  assert.equal(batch.action, 'run-batch')
  assert.equal(batch.wave, 1, 'the failing tests run first')
  for (const path of tests) file(root, path, bodies[path] ?? "import test from 'node:test'\ntest('x', () => {})\n")
  const step = run(root, [...batch.then.argv], { results: [rpLane(batch.lanes[0][0].id, tests)] }).step
  return { root, change, batch, step }
}

/** A spawn's briefing: inline, or by reference when the step is relayed slim. */
const rpBriefing = (root, spawn) =>
  typeof spawn.prompt === 'string' ? spawn.prompt : readFileSync(join(root, spawn.promptPath), 'utf8')

/**
 * The lines the proof's briefing tells its agent to run, split the way the
 * agent's shell splits them: `{ path, command, record, cwd, kind }` each.
 */
function rpExecLines(root, step) {
  assert.equal(step.action, 'red-proof', `the step is not the proof: ${step.action} ${step.reason || ''}`)
  assert.equal(step.spawns.length, 1, 'the proof is one agent')
  const lines = []
  for (const raw of rpBriefing(root, step.spawns[0]).split('\n')) {
    const found = /^\s*(?:[-*]\s+|\d+[.)]\s+)?`?interlock verify exec\s(.*?)`?\s*$/.exec(raw)
    if (!found) continue
    const argv = execFileSync(
      'sh',
      ['-c', `set -- ${found[1]}; for a in "$@"; do printf '%s\\0' "$a"; done`],
      { encoding: 'utf8' }
    )
      .split('\0')
      .slice(0, -1)
    const flag = name => {
      const at = argv.indexOf(`--${name}`)
      return at >= 0 ? argv[at + 1] : undefined
    }
    lines.push({ kind: flag('kind'), record: flag('record'), cwd: flag('cwd'), command: flag('command') })
  }
  assert.ok(lines.length > 0, `the briefing holds no ${RP_VERIFY_EXEC} line`)
  return lines
}

/** Append one measured line the way `verify exec` does, to the proof's record and to the shared timings. */
function rpMeasure(root, line, exitCode, { offsetMs = 1000, durationMs = 7777, ...over } = {}) {
  const plan = jsonAt(root, '.claude/ship/vplan-red-proof.json')
  const base = Date.parse(plan.plannedAt)
  assert.ok(Number.isFinite(base), 'the proof plan file carries plannedAt')
  const written = {
    kind: 'unit',
    exitCode,
    durationMs,
    command: line.command,
    at: new Date(base + offsetMs).toISOString(),
    ...over
  }
  const record = line.record.startsWith('/') ? line.record : join(root, line.record)
  for (const dest of [record, join(root, VERIFY_TIMINGS_PATH)]) {
    mkdirSync(dirname(dest), { recursive: true })
    appendFileSync(dest, JSON.stringify(written) + '\n')
  }
}

/**
 * Report the proof and run `run judge --context red-proof`. `outcomes` maps a
 * file to `{ exit, reported, names, passing, measured }`: the exit code measured
 * (default 1), the one the agent reports (default the same), the failing names
 * and passing count it reports, and `measured: false` for a file whose command
 * left no measured line.
 */
function rpJudge(root, step, outcomes = {}) {
  const lines = rpExecLines(root, step)
  const files = []
  for (const line of lines) {
    // The command names the file relative to the unit working directory, so match on the file's own name.
    const known = [...new Set([...Object.keys(outcomes), ...RP_TESTS])]
    const path = known.find(p => line.command.includes(basename(p)))
    assert.ok(path, `no file in ${JSON.stringify(known)} matches ${line.command}`)
    const { exit = 1, reported = exit, names = exit === 0 ? [] : ['adds two numbers'], passing, measured = true } =
      outcomes[path] ?? {}
    if (measured) rpMeasure(root, line, exit)
    files.push({ path, exitCode: reported, names, ...(passing === undefined ? {} : { passing }) })
  }
  return run(root, [...step.then.argv], { results: [{ files }] }).step
}

const rpEvents = root =>
  readFileSync(join(root, '.claude/ship/runs', `${manifestOf(root).runId}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))

const rpState = root => jsonAt(root, '.claude/ship/state.json')

// --- the judge's context -----------------------------------------------------

test('red proof: run judge --context nope exits non-zero and names the three contexts', () => {
  const { root, step } = rpRun()
  try {
    assert.equal(step.action, 'red-proof')
    const r = spawnSync(process.execPath, [BIN, 'run', 'judge', '--context', 'nope', '--json'], {
      cwd: root,
      encoding: 'utf8'
    })
    assert.equal(r.error, undefined)
    assert.notEqual(r.status, 0, 'an unknown context is refused')
    const said = `${r.stdout}\n${r.stderr}`
    assert.match(said, /inter-wave\|final\|red-proof/, said)
  } finally {
    cleanup(root)
  }
})

// --- the step after the failing-test wave ------------------------------------

test('red proof: the failing-test wave\'s last batch is followed by one verify agent that runs each file', () => {
  const { root, step } = rpRun()
  try {
    assert.equal(step.action, 'red-proof', 'not the implementation wave\'s first batch')
    assert.equal(step.wave, 1)
    assert.equal(step.spawns.length, 1)
    assert.ok(step.spawns[0].label.startsWith('red-proof-'), step.spawns[0].label)
    assert.match(step.spawns[0].title, /red proof of wave 1/)
    assert.equal(
      publishedIndex(step, 'fix-tests') >= 0,
      true,
      'the briefing publishes the fix-tests stage, so guard-tests denies a test-file edit'
    )
    assert.deepEqual(step.then.argv, ['run', 'judge', '--context', 'red-proof'])

    const lines = rpExecLines(root, step)
    assert.equal(lines.length, RP_TESTS.length, 'one line per test file the wave wrote')
    for (const path of RP_TESTS) {
      assert.ok(lines.some(l => l.command.includes(path) && l.command.startsWith('node --test')), path)
    }
    assert.equal(new Set(lines.map(l => l.record)).size, 1, 'one record for the proof')
    assert.ok(lines.every(l => l.kind === 'unit'))
    rpNoBanner(step, 'on the proof step')

    // It spends nothing the fix loop counts, and the wave's skip is still on record.
    const state = rpState(root)
    assert.equal(state.verificationsUsed || 0, 0)
    assert.equal(state.verifyFailures || 0, 0)
    assert.deepEqual(
      state.skippedVerifications.map(s => ({ wave: s.wave, reason: s.reason })),
      [{ wave: 1, reason: SKIP_VERIFY_RED }]
    )
  } finally {
    cleanup(root)
  }
})

test('red proof: a plan whose failing-test wave is its last wave has no proof step', () => {
  const { root, change } = repo('tdd-last', {
    tasks: `# Tasks\n\n## 1. ${RED_SECTION_MARKER}\n\n- [ ] 1.1 Cover it in test/a.test.mjs\n`
  })
  try {
    file(root, PROFILE_PATH, RP_PROFILE)
    const started = run(root, ['run', 'start', '--change', change]).step
    file(root, '.claude/ship/classified.json', { tasks: [RP_THREE_CLASSIFIED.tasks[0]] })
    const batch = run(root, [...started.then.argv]).step
    file(root, 'test/a.test.mjs', 'export {}\n')
    const after = run(root, [...batch.then.argv], { results: [rpLane('1.1', ['test/a.test.mjs'])] }).step
    assert.notEqual(after.action, 'red-proof')
    assert.equal(after.action, 'verify-final', 'the final check is the one place it is checked')
  } finally {
    cleanup(root)
  }
})

// --- judging the proof -------------------------------------------------------

test('red proof: red measured lines record the proof and return the implementation wave\'s first batch', () => {
  const { root, step } = rpRun()
  try {
    const next = rpJudge(root, step, {
      'test/a.test.mjs': { names: ['adds two numbers'] },
      'test/b.test.mjs': { names: ['rejects a string'] }
    })
    assert.equal(next.action, 'run-batch', next.reason)
    assert.equal(next.wave, 2)
    assert.ok(next.spawns.length >= 1)
    rpNoBanner(next, 'when every file reads red')

    // The state holds each file's outcome, apart from the inter-wave names.
    const state = rpState(root)
    assert.equal(state.redProof.wave, 1)
    const byPath = Object.fromEntries(state.redProof.files.map(f => [f.path, f]))
    assert.deepEqual(Object.keys(byPath).sort(), RP_TESTS)
    assert.equal(byPath['test/a.test.mjs'].outcome, 'red')
    assert.equal(byPath['test/a.test.mjs'].exitCode, 1)
    assert.deepEqual(byPath['test/a.test.mjs'].names, ['adds two numbers'])
    assert.deepEqual(byPath['test/b.test.mjs'].names, ['rejects a string'])
    assert.equal(state.verificationsUsed || 0, 0, 'no check slot was spent')
    assert.equal(state.verifyFailures || 0, 0, 'no fix attempt was spent')
    assert.ok(!state.failingNames || state.failingNames.length === 0, 'the inter-wave names are not written')
    assert.deepEqual(
      state.skippedVerifications.map(s => ({ wave: s.wave, reason: s.reason })),
      [{ wave: 1, reason: SKIP_VERIFY_RED }],
      'the skip record stays'
    )

    // The trajectory: one proof event, the wave action under its own source, no judgement.
    const events = rpEvents(root)
    const proofs = events.filter(e => e.type === 'red-proof')
    assert.equal(proofs.length, 1)
    assert.equal(String(proofs[0].wave), '1')
    assert.deepEqual(proofs[0].files.map(f => f.path).sort(), RP_TESTS)
    assert.ok(proofs[0].files.every(f => f.outcome === 'red'))
    assert.ok(!proofs[0].skipped, 'a proof that ran records no skip cause')
    const written = JSON.stringify(proofs[0])
    assert.ok(!written.includes('adds two numbers') && !written.includes('rejects a string'), 'no test name')
    const actions = events.filter(e => e.type === 'wave-action' && e.source === 'record-red-proof')
    assert.equal(actions.length, 1)
    assert.equal(actions[0].action, 'red-proof')
    assert.ok(
      events.some(e => e.type === 'cli-exit' && String(e.command).includes('record-red-proof')),
      'the paired cli-exit names the verb'
    )
    assert.deepEqual(events.filter(e => e.type === 'verify-judgement'), [], 'a proof is not a judged check')

    // And the batch the state now names was logged as spawned, once.
    assert.deepEqual(laneSpawnsLogged(root), ['1.1', ...next.lanes.map(l => l[0].id)])
  } finally {
    cleanup(root)
  }
})

test('red proof: a file measured 0 is named in LEADING TESTS ALREADY PASS and the run still advances', () => {
  const { root, step } = rpRun()
  try {
    // The agent reported a failure the wrapper did not measure: the measured code decides.
    const next = rpJudge(root, step, {
      'test/a.test.mjs': { names: ['adds two numbers'] },
      'test/b.test.mjs': { exit: 0, reported: 1, names: ['phantom failure'], passing: 3 }
    })
    assert.equal(next.action, 'run-batch', next.reason)
    assert.equal(next.wave, 2)
    const banner = rpBannerWith(next, RP_BANNERS.pass, 'wave 1', 'test/b.test.mjs', '3')
    assert.ok(!banner.includes('test/a.test.mjs'), 'the red file is not named')
    assert.deepEqual(rpBanners(next, RP_BANNERS.notShown), [])
    const byPath = Object.fromEntries(rpState(root).redProof.files.map(f => [f.path, f]))
    assert.equal(byPath['test/b.test.mjs'].outcome, 'passes')
    assert.equal(byPath['test/a.test.mjs'].outcome, 'red')
    const event = rpEvents(root).find(e => e.type === 'red-proof')
    assert.equal(event.files.find(f => f.path === 'test/b.test.mjs').outcome, 'passes')
  } finally {
    cleanup(root)
  }
})

test('red proof: a file with no measured line is named in RED NOT SHOWN with its cause and the run advances', () => {
  const { root, step } = rpRun()
  try {
    const next = rpJudge(root, step, { 'test/b.test.mjs': { measured: false } })
    assert.equal(next.action, 'run-batch', next.reason)
    const banner = rpBannerWith(next, RP_BANNERS.notShown, 'wave 1', 'test/b.test.mjs', 'no measured line')
    assert.ok(!banner.includes('test/a.test.mjs'))
    assert.deepEqual(rpBanners(next, RP_BANNERS.pass), [])
    const byPath = Object.fromEntries(rpState(root).redProof.files.map(f => [f.path, f]))
    assert.equal(byPath['test/b.test.mjs'].outcome, 'unproven')
    assert.equal(byPath['test/a.test.mjs'].outcome, 'red')
  } finally {
    cleanup(root)
  }
})

test('red proof: a file outside the unit working directory is not run and is named in RED NOT SHOWN', () => {
  const { root, step } = rpRun({
    profile: { version: 1, unit: { command: 'node --test', cwd: 'web', single_file: 'node --test <path>' } },
    tests: ['web/x.test.mjs', 'tools/check.test.mjs']
  })
  try {
    assert.equal(step.action, 'red-proof')
    const lines = rpExecLines(root, step)
    assert.equal(lines.length, 1, 'only the file under the unit working directory is run')
    assert.ok(lines[0].command.includes('x.test.mjs'))
    assert.equal(lines[0].cwd, 'web')
    const next = rpJudge(root, step, { 'web/x.test.mjs': {} })
    assert.equal(next.action, 'run-batch', next.reason)
    rpBannerWith(next, RP_BANNERS.notShown, 'wave 1', 'tools/check.test.mjs')
    assert.match(rpBanners(next, RP_BANNERS.notShown)[0], /outside/)
    const event = rpEvents(root).find(e => e.type === 'red-proof')
    assert.equal(event.files.length, 1, 'the file that was not run is counted as left out, not listed as run')
    assert.ok(JSON.stringify(event.leftOut).length > 2, 'the event says how many files were left out')
  } finally {
    cleanup(root)
  }
})

test('red proof: a test file changed between the proof step and its judgement is named in TESTS CHANGED IN A GUARDED STAGE', () => {
  const { root, step } = rpRun()
  try {
    const lines = rpExecLines(root, step)
    assert.ok(lines.length > 0)
    writeFileSync(join(root, 'test/a.test.mjs'), "import test from 'node:test'\ntest('edited by the proof agent', () => {})\n")
    const next = rpJudge(root, step)
    assert.notEqual(next.action, 'halt', next.reason)
    assert.equal(next.action, 'run-batch', 'the run goes on')
    rpBannerWith(next, GATE_BANNERS.tests, 'test/a.test.mjs')
    const banner = gateBanners(next, GATE_BANNERS.tests)[0]
    assert.ok(!banner.includes('test/b.test.mjs'), banner)
    // The first measured line decides, so the edit did not change the file's outcome.
    const byPath = Object.fromEntries(rpState(root).redProof.files.map(f => [f.path, f]))
    assert.equal(byPath['test/a.test.mjs'].outcome, 'red')
  } finally {
    cleanup(root)
  }
})

test('red proof: an untouched tree raises no guarded-stage banner when the proof is judged', () => {
  const { root, step } = rpRun()
  try {
    const next = rpJudge(root, step)
    assert.deepEqual(gateBanners(next, GATE_BANNERS.tests), [])
    assert.deepEqual(gateBanners(next, GATE_BANNERS.profile), [])
  } finally {
    cleanup(root)
  }
})

// --- a proof that cannot be planned ------------------------------------------

test('red proof: a profile with no single-file form skips the proof, says why and advances', () => {
  const { root, step } = rpRun({
    profile: { version: 1, unit: { command: 'node --test', cwd: '.' } }
  })
  try {
    assert.equal(step.action, 'red-proof')
    assert.equal(step.spawns.length, 0, 'no agent is spawned for a proof that cannot be planned')
    const banner = rpBannerWith(step, RP_BANNERS.skipped, 'wave 1')
    assert.match(banner, /single[-_ ]file/)
    assert.deepEqual(step.then.argv, ['run', 'judge', '--context', 'red-proof'], 'the continuation records the skip')

    const next = run(root, [...step.then.argv]).step
    assert.equal(next.action, 'run-batch', next.reason)
    assert.equal(next.wave, 2, 'the continuation advances to the following wave')
    const proofs = rpEvents(root).filter(e => e.type === 'red-proof')
    assert.equal(proofs.length, 1)
    assert.ok(proofs[0].skipped, 'the event carries the cause')
    assert.deepEqual(proofs[0].files || [], [])
    assert.ok(rpState(root).redProof, 'the skip is stored on the state')
  } finally {
    cleanup(root)
  }
})

test('red proof: a form the proof cannot fill skips the proof naming the placeholder', () => {
  const { root, step } = rpRun({
    profile: { version: 1, unit: { command: 'node --test', cwd: '.', single_file: 'node --test <pattern>' } }
  })
  try {
    assert.equal(step.action, 'red-proof')
    assert.equal(step.spawns.length, 0)
    rpBannerWith(step, RP_BANNERS.skipped, 'wave 1', '<pattern>')
    assert.equal(run(root, [...step.then.argv]).step.wave, 2)
  } finally {
    cleanup(root)
  }
})

test('red proof: a failing-test wave that changed no test file skips the proof naming that cause', () => {
  const { root, step } = rpRun({ tests: ['src/helper.mjs'] })
  try {
    assert.equal(step.action, 'red-proof')
    assert.equal(step.spawns.length, 0)
    rpBannerWith(step, RP_BANNERS.skipped, 'wave 1', 'no test file observed')
    const next = run(root, [...step.then.argv]).step
    assert.equal(next.action, 'run-batch', next.reason)
    assert.equal(next.wave, 2)
  } finally {
    cleanup(root)
  }
})

// --- the proof with its lines run for real ------------------------------------
//
// Every case above stands in for `verify exec` by writing its line. Here a shell
// runs the briefing's lines, so the run program judges the record the wrapper
// itself wrote from a real runner's exit code.

test('red proof: the briefing\'s lines run through the real verify exec are judged file by file, and the run goes on', () => {
  const { root, step } = rpRun({
    bodies: {
      'test/a.test.mjs':
        "import test from 'node:test'\nimport assert from 'node:assert/strict'\ntest('adds two numbers', () => assert.equal(1 + 1, 3))\n"
    }
  })
  try {
    const lines = rpBriefing(root, step.spawns[0])
      .split('\n')
      .map(l => l.trim())
      .filter(l => l.startsWith(`${RP_VERIFY_EXEC} `))
    assert.equal(lines.length, RP_TESTS.length, 'one line per file')
    // A runner started inside this suite would take itself for one of its files.
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    const sh = text => `'${String(text).replace(/'/g, `'\\''`)}'`
    for (const line of lines) {
      const ran = spawnSync('sh', ['-c', line.replace(/^interlock /, `${sh(process.execPath)} ${sh(BIN)} `)], {
        cwd: root,
        env,
        stdio: 'ignore'
      })
      assert.equal(ran.error, undefined)
    }
    // The agent reports the opposite of what ran: the measured code decides.
    const next = run(root, [...step.then.argv], {
      results: [
        {
          files: [
            { path: 'test/a.test.mjs', exitCode: 0, names: ['adds two numbers'] },
            { path: 'test/b.test.mjs', exitCode: 1, names: [], passing: 1 }
          ]
        }
      ]
    }).step
    assert.equal(next.action, 'run-batch', next.reason)
    assert.equal(next.wave, 2, 'the implementation wave starts')
    const state = rpState(root)
    const byPath = Object.fromEntries(state.redProof.files.map(f => [f.path, f]))
    assert.deepEqual(
      { a: [byPath['test/a.test.mjs'].outcome, byPath['test/a.test.mjs'].exitCode], b: [byPath['test/b.test.mjs'].outcome, byPath['test/b.test.mjs'].exitCode] },
      { a: ['red', 1], b: ['passes', 0] }
    )
    const banner = rpBannerWith(next, RP_BANNERS.pass, 'wave 1', 'test/b.test.mjs')
    assert.ok(!banner.includes('test/a.test.mjs'), banner)
    assert.equal(state.verificationsUsed || 0, 0, 'no check slot was spent')
  } finally {
    cleanup(root)
  }
})

// --- a skip found when the proof is judged -----------------------------------

test('red proof: a plan file gone or unreadable at the judgement is recorded as skipped and said on that step', () => {
  for (const damage of ['gone', 'not an object', 'not JSON']) {
    const { root, step } = rpRun()
    try {
      assert.equal(step.spawns.length, 1, 'the proof was planned and its agent spawned')
      rpNoBanner(step, 'on the proof step')
      const planFile = join(root, '.claude/ship/vplan-red-proof.json')
      if (damage === 'gone') rmSync(planFile)
      else writeFileSync(planFile, damage === 'not JSON' ? '{"commands": [' : '[]\n')

      const next = run(root, [...step.then.argv], { results: [{ files: [] }] }).step
      assert.equal(next.action, 'run-batch', `${damage}: ${next.reason}`)
      assert.equal(next.wave, 2, 'the run goes on to the following wave')
      // An all-red proof prints nothing, so a skip nobody said would read as one.
      rpBannerWith(next, RP_BANNERS.skipped, 'wave 1', 'vplan-red-proof.json')
      const proofs = rpEvents(root).filter(e => e.type === 'red-proof')
      assert.equal(proofs.length, 1, damage)
      assert.ok(proofs[0].skipped, 'the event carries the cause')
      assert.ok(rpState(root).redProof.skipped, 'the skip is stored on the state')
    } finally {
      cleanup(root)
    }
  }
})

test('red proof: a skip the proof step already said is not said again when it is judged', () => {
  const { root, step } = rpRun({
    profile: { version: 1, unit: { command: 'node --test', cwd: '.' } }
  })
  try {
    rpBannerWith(step, RP_BANNERS.skipped, 'wave 1')
    const next = run(root, [...step.then.argv]).step
    assert.equal(next.action, 'run-batch', next.reason)
    assert.deepEqual(rpBanners(next, RP_BANNERS.skipped), [], 'said once, on the step that planned it')
  } finally {
    cleanup(root)
  }
})

// --- a run that stops at the proof -------------------------------------------

test('red proof: a later run subcommand reading a state at the proof phase emits the same proof', () => {
  const { root, step } = rpRun()
  try {
    assert.equal(step.action, 'red-proof')
    // The step owes its continuation; a fresh process reads it again with `run next`,
    // which the sequence guard admits once the manifest names none.
    file(root, '.claude/ship/run.json', { ...manifestOf(root), lastThen: null })
    const again = run(root, ['run', 'next']).step
    assert.equal(again.action, 'red-proof')
    assert.equal(again.wave, 1)
    assert.deepEqual(again.then.argv, step.then.argv)
    assert.deepEqual(
      rpExecLines(root, again).map(l => l.command),
      rpExecLines(root, step).map(l => l.command),
      'the same files, with the same commands'
    )
    // And the re-emitted proof is the one that is judged, once.
    const next = rpJudge(root, again)
    assert.equal(next.action, 'run-batch', next.reason)
    assert.equal(rpEvents(root).filter(e => e.type === 'red-proof').length, 1)
  } finally {
    cleanup(root)
  }
})

// --- the proof leaves the inter-wave check's clock alone ---------------------

test('red proof: the next inter-wave check holds none of the proof\'s measured lines or time', () => {
  const { root, step } = rpRun({
    tests: ['test/a.test.mjs'],
    tasks: RP_THREE_TASKS,
    classified: RP_THREE_CLASSIFIED
  })
  try {
    assert.equal(step.action, 'red-proof')
    // Each proof line carries 7777 ms; were they charged, the total would show it.
    const wave2 = rpJudge(root, step, { 'test/a.test.mjs': {} })
    assert.equal(wave2.action, 'run-batch', wave2.reason)
    assert.equal(wave2.wave, 2)
    assert.equal(existsSync(join(root, VERIFY_TIMINGS_PATH)), false, 'the proof\'s lines were cleared')

    const check = completeBatch(root, wave2)
    assert.equal(check.action, 'verify', 'wave 2 is a real inter-wave check')
    assert.equal(check.context, 'inter-wave')
    assert.equal(manifestOf(root).verifyElapsedMs || 0, 0, 'nothing was charged before the check')
    const judged = measuredJudge(root, check, [measuredUnit()])
    assert.notEqual(judged.action, 'halt', judged.reason)
    assert.equal(manifestOf(root).verifyElapsedMs, 5, 'only the check\'s own measured line was charged')
    for (const prefix of Object.values(MEASURED_PREFIXES)) {
      assert.deepEqual(spokenWith(judged, prefix), [], `${prefix}: ${JSON.stringify(judged.banners)}`)
    }
    assert.equal(rpState(root).verificationsUsed, 1, 'the check spent its own slot, and the proof spent none')
  } finally {
    cleanup(root)
  }
})

// --- the final check compares the proof --------------------------------------

/** Drive a two-wave proof to its judged state and wave 2's recorded batch: the step after it is the final check. */
function rpToFinal(over = {}, outcomes = {}) {
  const run1 = rpRun(over)
  assert.equal(run1.step.action, 'red-proof')
  const wave2 = rpJudge(run1.root, run1.step, outcomes)
  assert.equal(wave2.action, 'run-batch', wave2.reason)
  const final = run(run1.root, [...wave2.then.argv], {
    results: wave2.spawns.map((_, i) => laneOk(wave2.lanes[i].map(t => t.id)))
  }).step
  return { ...run1, final }
}

test('red proof: a proven file deleted from the tree is named in PROVEN TESTS REMOVED and the verdict is unchanged', () => {
  const { root, final } = rpToFinal()
  try {
    assert.equal(final.action, 'verify-final')
    assert.equal(final.skipped, false)
    rmSync(join(root, 'test/a.test.mjs'))
    const judged = measuredJudge(root, final, [measuredUnit()])
    assert.equal(judged.action, 'commit', `a green final check commits: ${judged.reason}`)
    const banner = rpBannerWith(judged, RP_BANNERS.removed, 'test/a.test.mjs')
    assert.ok(!banner.includes('test/b.test.mjs'), 'the file still in the tree is not named')
    assert.deepEqual(rpBanners(judged, RP_BANNERS.stillFailing), [])
  } finally {
    cleanup(root)
  }
})

test('red proof: a final check that planned no step still names a proven file deleted from the tree', () => {
  const { root, final } = rpToFinal({
    profile: { version: 1, unit: { cwd: '.', single_file: 'node --test <path>' } }
  })
  try {
    assert.equal(final.action, 'verify-final')
    assert.equal(final.skipped, true, 'the profile names no unit command, so the check plans no step')
    rmSync(join(root, 'test/a.test.mjs'))
    const judged = run(root, [...final.then.argv]).step
    assert.equal(judged.action, 'commit', judged.reason)
    rpBannerWith(judged, RP_BANNERS.removed, 'test/a.test.mjs')
    // The names cannot be compared with a final result that never ran, and that is said.
    rpBannerWith(judged, RP_BANNERS.notCompared, 'wave 1')
  } finally {
    cleanup(root)
  }
})

test('red proof: a proven name the final unit result reports failing is named in PROVEN TESTS STILL FAILING', () => {
  const { root, final } = rpToFinal({}, { 'test/a.test.mjs': { names: ['adds two numbers'] } })
  try {
    assert.equal(final.action, 'verify-final')
    const judged = measuredJudge(root, final, [
      measuredUnit({ exitCode: 1, total: 3, passed: 2, failed: 1, failures: ['✕ adds two numbers'] })
    ])
    rpBannerWith(judged, RP_BANNERS.stillFailing, 'adds two numbers')
    assert.deepEqual(rpBanners(judged, RP_BANNERS.removed), [])
  } finally {
    cleanup(root)
  }
})

test('red proof: a green final check with every proven file present raises no proof banner', () => {
  const { root, final } = rpToFinal()
  try {
    assert.equal(final.action, 'verify-final')
    rpNoBanner(final, 'on the final check\'s own step')
    const judged = measuredJudge(root, final, [measuredUnit()])
    assert.equal(judged.action, 'commit', judged.reason)
    rpNoBanner(judged, 'when the final check was judged')
  } finally {
    cleanup(root)
  }
})

// --- a test-first run with no proof of its own -------------------------------

test('red proof: a solo test-first run says its proof was skipped, naming the solo plan, at its final check', () => {
  const { root, change } = repo('tdd-thing', { tasks: TDD_TASKS })
  try {
    file(root, PROFILE_PATH, RP_PROFILE)
    const started = run(root, ['run', 'start', '--change', change, '--mode', 'solo']).step
    file(root, '.claude/ship/classified.json', TDD_CLASSIFIED)
    const batch = run(root, [...started.then.argv]).step
    assert.equal(batch.action, 'run-batch')
    assert.equal(batch.lanes.length, 1, 'solo is one lane')
    file(root, 'test/thing.test.mjs', 'export {}\n')
    const final = run(root, [...batch.then.argv], {
      results: batch.lanes.map(lane => ({ tasks: lane.map(t => rpLane(t.id, ['test/thing.test.mjs']).tasks[0]) }))
    }).step
    assert.equal(final.action, 'verify-final', final.reason)
    assert.notEqual(final.action, 'red-proof')
    const judged = measuredJudge(root, final, [measuredUnit()])
    assert.equal(judged.action, 'commit', judged.reason)
    rpBannerWith(judged, RP_BANNERS.skipped, 'solo')
    assert.equal(rpEvents(root).filter(e => e.type === 'red-proof').length, 0, 'no proof was made, so none is recorded')
  } finally {
    cleanup(root)
  }
})

// --- the solo lane proves its own leading tests, with no agent added ---------

/** A solo test-first run at its one batch, and `finish`, which records the lane and returns the final step. */
function soloTestFirst({ profile = RP_PROFILE, flags = [] } = {}) {
  const { root, change } = repo('tdd-thing', { tasks: TDD_TASKS })
  file(root, PROFILE_PATH, profile)
  const started = run(root, ['run', 'start', '--change', change, '--mode', 'solo', ...flags]).step
  file(root, '.claude/ship/classified.json', TDD_CLASSIFIED)
  const batch = run(root, [...started.then.argv]).step
  assert.equal(batch.lanes.length, 1, 'solo is one lane')
  // `wrote` is what a task reports it changed, where that is not the one leading test file.
  const finish = (wrote = {}) =>
    run(root, [...batch.then.argv], {
      results: batch.lanes.map(lane => ({ tasks: lane.map(t => rpLane(t.id, wrote[t.id] ?? ['test/thing.test.mjs']).tasks[0]) }))
    }).step
  return { root, change, batch, brief: readFileSync(join(root, batch.spawns[0].promptPath), 'utf8'), finish }
}
const SOLO_RECORD = '.claude/ship/red-proof-exec.jsonl'

test('red proof: a solo lane is given the line to run, and a file measured red there is a proof with no extra agent', () => {
  const { root, batch, brief, finish } = soloTestFirst()
  try {
    assert.equal(batch.spawns.length, 1)
    const line = brief.split('\n').find(l => l.includes('verify exec'))
    assert.ok(line.includes(`--record ${join(realpathSync(root), SOLO_RECORD)}`) || line.includes(`--record ${join(root, SOLO_RECORD)}`), line)
    assert.ok(line.endsWith(` --file '<path>'`), line)

    file(root, 'test/thing.test.mjs', 'export {}\n')
    measureUnit(root, 'node --test test/thing.test.mjs', 1, SOLO_RECORD)
    const final = finish()
    assert.equal(final.action, 'verify-final', final.reason)
    rpNoBanner(final, 'after a red solo proof')
    assert.deepEqual(rpEvents(root).filter(e => e.type === 'red-proof').map(e => e.counts.red), [1])
    const judged = measuredJudge(root, final, [measuredUnit()])
    assert.equal(judged.action, 'commit', judged.reason)
    rpNoBanner(judged, 'at the final check of a proven solo run')
  } finally {
    cleanup(root)
  }
})

test('red proof: a solo lane whose leading file only ever passed is named, and nothing is claimed about when', () => {
  const { root, finish } = soloTestFirst()
  try {
    file(root, 'test/thing.test.mjs', 'export {}\n')
    measureUnit(root, 'node --test test/thing.test.mjs', 0, SOLO_RECORD)
    measureUnit(root, 'node --test test/thing.test.mjs', 0, SOLO_RECORD)
    const banner = rpBannerWith(finish(), RP_BANNERS.pass, 'test/thing.test.mjs')
    assert.doesNotMatch(banner, /before any implementation/, 'the run did not see when the lane ran it')
  } finally {
    cleanup(root)
  }
})

test('red proof: a leading test the solo lane corrected, as it was told to, is shown red and not named as passing', () => {
  const { root, finish } = soloTestFirst()
  try {
    file(root, 'test/thing.test.mjs', 'export {}\n')
    for (const code of [0, 1, 0]) measureUnit(root, 'node --test test/thing.test.mjs', code, SOLO_RECORD)
    rpNoBanner(finish(), 'after a corrected leading test')
    assert.deepEqual(rpEvents(root).filter(e => e.type === 'red-proof').map(e => e.counts.red), [1])
  } finally {
    cleanup(root)
  }
})

test('red proof: a test file a later task of the solo lane wrote is not a leading test, and is not said to be unproven', () => {
  const { root, finish } = soloTestFirst()
  try {
    for (const path of ['test/thing.test.mjs', 'test/later.test.mjs']) file(root, path, 'export {}\n')
    measureUnit(root, 'node --test test/thing.test.mjs', 1, SOLO_RECORD)
    rpNoBanner(finish({ 2.1: ['docs/guide.md', 'test/later.test.mjs'], 2.2: ['README.md'] }), 'with a later test file unmeasured')
  } finally {
    cleanup(root)
  }
  // The leading file itself is still owed a run.
  const owed = soloTestFirst()
  try {
    for (const path of ['test/thing.test.mjs', 'test/other.test.mjs']) file(owed.root, path, 'export {}\n')
    measureUnit(owed.root, 'node --test test/other.test.mjs', 1, SOLO_RECORD)
    const banner = rpBannerWith(owed.finish({ 1.1: ['test/thing.test.mjs', 'test/other.test.mjs'] }), RP_BANNERS.notShown, 'test/thing.test.mjs')
    assert.ok(!banner.includes('other.test.mjs'), banner)
  } finally {
    cleanup(owed.root)
  }
})

test('red proof: the solo line, run by a shell as written, is measured under the command the run looks for', () => {
  const leading = 'web/app/[id]/new page.test.mjs'
  const { root, brief, finish } = soloTestFirst({ profile: { version: 1, unit: { command: 'node --test', cwd: 'web', single_file: 'node <path>' } } })
  try {
    file(root, leading, "throw new Error('not yet')\n")
    const line = brief.split('\n').find(l => l.includes('verify exec')).trim().replace('<path>', leading)
    // A runner started inside this suite would take itself for one of its files.
    const env = { ...process.env }
    delete env.NODE_TEST_CONTEXT
    const ran = spawnSync('sh', ['-c', line.replace(/^interlock /, `"${process.execPath}" "${BIN}" `)], { cwd: root, encoding: 'utf8', env })
    assert.equal(ran.status, 1, ran.stderr)
    rpNoBanner(finish({ 1.1: [leading] }), 'after a red solo proof in a unit directory')
    assert.deepEqual(rpEvents(root).filter(e => e.type === 'red-proof').map(e => e.counts.red), [1])
  } finally {
    cleanup(root)
  }
})

test('red proof: a solo lane that ran its tests some other way is told that its lines match no file, not that none was measured', () => {
  const { root, finish } = soloTestFirst()
  try {
    file(root, 'test/thing.test.mjs', 'export {}\n')
    measureUnit(root, 'npx node --test ./test/thing.test.mjs', 1, SOLO_RECORD)
    const final = finish()
    rpBannerWith(final, RP_BANNERS.skipped, 'npx node --test ./test/thing.test.mjs', 'none')
    const judged = measuredJudge(root, final, [measuredUnit()])
    assert.ok(!bannersOf(judged).some(b => /no run of a test file was measured/.test(b)), JSON.stringify(bannersOf(judged)))
  } finally {
    cleanup(root)
  }
})

test('red proof: a solo run whose profile has no single-file form says that, once, as a wave does', () => {
  const { root, finish } = soloTestFirst({ profile: { version: 1, unit: { command: 'node --test' } } })
  try {
    file(root, 'test/thing.test.mjs', 'export {}\n')
    const final = finish()
    rpBannerWith(final, RP_BANNERS.skipped, 'unit.single_file')
    const proofs = rpEvents(root).filter(e => e.type === 'red-proof')
    assert.equal(proofs.length, 1)
    assert.match(proofs[0].skipped, /single-file/)
    const judged = measuredJudge(root, final, [measuredUnit()])
    assert.deepEqual(rpBanners(judged, RP_BANNERS.skipped), [], 'said when it was judged, and not again')
  } finally {
    cleanup(root)
  }
})

test('red proof: a resumed solo lane whose failing tests are already ticked is not told to write and break them', () => {
  const { root, change } = soloTestFirst()
  try {
    const tasks = join(root, `openspec/changes/${change}/tasks.md`)
    writeFileSync(tasks, readFileSync(tasks, 'utf8').replace('- [ ] 1.1', '- [x] 1.1'))
    const batch = run(root, ['run', 'start', '--change', change, '--mode', 'solo']).step
    assert.equal(batch.action, 'run-batch', batch.reason)
    assert.deepEqual(batch.lanes.flat().map(t => t.id), ['2.1', '2.2'])
    assert.equal(rpState(root).redWave, 1, 'the run still knows that it is test-first')
    assert.doesNotMatch(readFileSync(join(root, batch.spawns[0].promptPath), 'utf8'), /LEADING TESTS|verify exec/)

    // A test file the rest of the change edits is no leading test of this run.
    file(root, 'test/thing.test.mjs', 'export {}\n')
    const final = run(root, [...batch.then.argv], {
      results: batch.lanes.map(lane => ({ tasks: lane.map(t => rpLane(t.id, ['test/thing.test.mjs']).tasks[0]) }))
    }).step
    rpNoBanner(final, 'on a resumed run with no leading task')
    rpBannerWith(measuredJudge(root, final, [measuredUnit()]), RP_BANNERS.skipped, 'earlier run')
  } finally {
    cleanup(root)
  }
})

test('red proof: only a solo test-first lane with a single-file form is given a proof line', () => {
  const noForm = soloTestFirst({ profile: { version: 1, unit: { command: 'node --test' } } })
  try {
    assert.doesNotMatch(noForm.brief, /LEADING TESTS|verify exec/)
  } finally {
    cleanup(noForm.root)
  }
  const plain = soloTestFirst({ flags: ['--no-tdd'] })
  try {
    assert.doesNotMatch(plain.brief, /LEADING TESTS|verify exec/, 'a run that is not test-first')
  } finally {
    cleanup(plain.root)
  }
})

test('red proof: a proven run under --apply-only carries PROVEN TESTS NOT COMPARED on its close step', () => {
  const { root, step } = rpRun({ flags: ['--apply-only'] })
  try {
    assert.equal(step.action, 'red-proof', '--apply-only still proves the failing tests before the implementation')
    const wave2 = rpJudge(root, step)
    assert.equal(wave2.action, 'run-batch', wave2.reason)
    const closing = run(root, [...wave2.then.argv], {
      results: wave2.spawns.map((_, i) => laneOk(wave2.lanes[i].map(t => t.id)))
    }).step
    assert.equal(closing.action, 'close', closing.reason)
    rpBannerWith(closing, RP_BANNERS.notCompared, 'wave 1', '--apply-only')
    assert.deepEqual(rpBanners(closing, RP_BANNERS.skipped), [], 'the proof ran, so it is not said to be skipped')
  } finally {
    cleanup(root)
  }
})

test('red proof: an --apply-only run whose proof read no file red has nothing to compare and says nothing', () => {
  const { root, step } = rpRun({ flags: ['--apply-only'], tests: ['test/a.test.mjs'] })
  try {
    const wave2 = rpJudge(root, step, { 'test/a.test.mjs': { exit: 0, names: [] } })
    const closing = run(root, [...wave2.then.argv], {
      results: wave2.spawns.map((_, i) => laneOk(wave2.lanes[i].map(t => t.id)))
    }).step
    assert.equal(closing.action, 'close', closing.reason)
    assert.deepEqual(rpBanners(closing, RP_BANNERS.notCompared), [])
  } finally {
    cleanup(root)
  }
})

// ============================================================================
// The spend ceiling (join-a-run-to-what-merged-and-stop-at-a-spend-ceiling,
// task 1.7). `run start --max-spend-usd <n>` makes the run halt BEFORE a batch
// of implementer lanes once the list-price sum of the usage on record reaches
// the ceiling. Every test drives the real binary against a temp repository; the
// usage is planted where the host would put it — a recorder file per agent on
// the Workflow host, the host records on a runner — never as a stub of the sum.
// ============================================================================

const CEILING_TASKS = '# Tasks\n\n- [ ] 1.1 auth a\n- [ ] 1.2 auth b\n- [ ] 1.3 auth c\n'

// One lane's usage at claude-sonnet-5-5: output tokens only, so the dollars are
// the output count times 10 per million and no cache term or prompt limit applies.
const spendUsage = outputTokens => ({
  inputTokens: 0,
  outputTokens,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: { ephemeral_5m: 0, ephemeral_1h: 0 }
})
const SPEND_ABOVE = 1000000 // 10 USD a lane: two lanes price at 20, above a ceiling of 10
const SPEND_UNDER = 100000 // 1 USD a lane: two lanes price at 2, under a ceiling of 10
const CEILING_PREFIX = 'SPEND CEILING'
const ceilingBanners = banners => (banners || []).filter(b => String(b).startsWith(CEILING_PREFIX))
// The Workflow host relays a step without its `lanes`; the spawns it keeps are named by lane.
const spawnLabels = step => step.spawns.map(s => s.label)

/**
 * `run start` on the Workflow host, `between` called when the manifest exists and
 * no batch has been emitted, then the classification — the first batch step back.
 * Two lanes in the first batch and one in the second: --max-parallel 2 over TWO_BATCHES.
 */
function ceilingStart(
  root,
  change,
  { flags = [], host = 'workflow', caps = { worktree: 'runtime' }, between, env, classified = TWO_BATCHES } = {}
) {
  const started = run(
    root,
    [
      'run', 'start', '--change', change, '--max-parallel', '2', ...flags,
      '--host', host, '--host-capabilities', JSON.stringify(caps)
    ],
    { env }
  ).step
  assert.equal(started.action, 'classify')
  if (between) between(root)
  file(root, '.claude/ship/classified.json', classified)
  return run(root, [...started.then.argv], { env }).step
}

/** A recorder file per spawn of `batch`, joined to its spawn by the briefing hash. */
function plantBatchUsage(root, batch, outputTokens) {
  const runId = manifestOf(root).runId
  for (const spawn of batch.spawns) {
    assert.match(String(spawn.promptSha256), /^[0-9a-f]{64}$/, `${spawn.label} carries no briefing hash to join on`)
    plantAgent(root, runId, `agent-${spawn.label}`, {
      sha: spawn.promptSha256,
      usage: spendUsage(outputTokens)
    })
  }
}

/** `run record-batch` for the pending batch, every lane ok. */
function recordPending(root, batch, env) {
  return step0(root, batch.then.argv, {
    results: pendingLanes(root).map(lane => laneResult(lane)),
    env
  })
}

/**
 * A Workflow-host run through its first batch: the usage of that batch planted,
 * the batch recorded, and the step that came next returned. With `ceiling` null
 * the same run, so a test can compare what the ceiling changed.
 */
function ceilingRun({ ceiling, outputTokens, between, tasks = CEILING_TASKS, classified = TWO_BATCHES } = {}) {
  const { root, change } = repo('add-thing', { tasks })
  const env = workflowEnv()
  const first = ceilingStart(root, change, {
    flags: ceiling === null || ceiling === undefined ? [] : ['--max-spend-usd', String(ceiling)],
    between,
    env,
    classified
  })
  assert.equal(first.action, 'run-batch')
  plantBatchUsage(root, first, outputTokens)
  const next = recordPending(root, first, env)
  return { root, change, env, first, next }
}

/**
 * The fixture's precondition: with the ceiling off, the step after the first
 * batch is a second batch of the lane the ceiling would stop. A fixture that
 * skipped to the final verification would pass every halt test vacuously.
 */
function assertTwoBatchFixture(outputTokens = SPEND_ABOVE) {
  const off = ceilingRun({ ceiling: null, outputTokens })
  try {
    assert.deepEqual(spawnLabels(off.first), ['1.1', '1.2'], 'the first batch is two lanes')
    assert.equal(off.next.action, 'run-batch', 'with the ceiling off the next step is a second batch')
    assert.deepEqual(spawnLabels(off.next), ['1.3'])
    return off.next
  } finally {
    cleanup(off.root)
  }
}

const trajectoryOf = root => eventsAt(root, manifestOf(root).runId)
const laneSpawnRowsOf = (root, label) =>
  trajectoryOf(root).filter(e => e.type === 'agent-spawn' && (e.label === label || e.taskId === label))

test('spend ceiling — run start records --max-spend-usd on the manifest, and null without it', () => {
  const { root, change } = repo()
  try {
    run(root, ['run', 'start', '--change', change, '--max-spend-usd', '12.5'])
    assert.equal(manifestOf(root).flags.maxSpendUsd, 12.5)
  } finally {
    cleanup(root)
  }
  const bare = repo()
  try {
    run(bare.root, ['run', 'start', '--change', bare.change])
    assert.equal(manifestOf(bare.root).flags.maxSpendUsd, null)
  } finally {
    cleanup(bare.root)
  }
})

test('spend ceiling — a value that is not a number above zero is refused and leaves the manifest as it was', () => {
  const { root, change } = repo()
  try {
    run(root, ['run', 'start', '--change', change])
    const manifestPath = join(root, '.claude/ship/run.json')
    const before = readFileSync(manifestPath)
    for (const value of ['0', '-3', 'ten']) {
      const r = cli(root, ['run', 'start', '--change', change, '--max-spend-usd', value], { json: false })
      assert.notEqual(r.code, 0, `--max-spend-usd ${value} was accepted`)
      assert.match(`${r.stdout}\n${r.stderr}`, /--max-spend-usd/, `the refusal of ${value} does not name the flag`)
      assert.deepEqual(readFileSync(manifestPath), before, `a refused ${value} still wrote the manifest`)
    }
    // Refused for the right reason, not as an unknown flag: 0 and -3 are numbers.
    const zero = cli(root, ['run', 'start', '--change', change, '--max-spend-usd', '0'], { json: false })
    assert.match(`${zero.stdout}\n${zero.stderr}`, /above zero/)
  } finally {
    cleanup(root)
  }
})

test('spend ceiling — the Workflow host halts before the second batch, and records the first as it would with no ceiling', () => {
  assertTwoBatchFixture()
  const off = ceilingRun({ ceiling: null, outputTokens: SPEND_ABOVE })
  const on = ceilingRun({ ceiling: 10, outputTokens: SPEND_ABOVE })
  try {
    assert.equal(off.next.action, 'run-batch')
    assert.ok(off.next.recorded, 'the batch the ceiling does not stop reports what it recorded')

    assert.equal(on.next.action, 'halt', JSON.stringify(on.next))
    assert.match(on.next.reason, /spend ceiling reached/)
    assert.match(on.next.reason, /--max-spend-usd 10/)
    assert.deepEqual(on.next.then.argv.slice(0, 3), ['run', 'close', '--halt'])

    // The batch that just finished is recorded first: both its tasks ticked, the
    // one the ceiling stopped not, and the halt carries what was recorded.
    const tasks = readFileSync(join(on.root, `openspec/changes/${on.change}/tasks.md`), 'utf8')
    assert.match(tasks, /- \[x\] 1\.1/)
    assert.match(tasks, /- \[x\] 1\.2/)
    assert.match(tasks, /- \[ \] 1\.3/)
    assert.deepEqual(on.next.recorded, off.next.recorded, 'the halt replaces only the step that would have come next')

    assert.equal(manifestOf(on.root).halted, on.next.reason)

    // A batch the ceiling stopped is never dispatched, so it leaves no spawn row
    // of any kind and no entry in the dispatched list.
    assert.deepEqual(laneSpawnRowsOf(on.root, '1.3'), [])
    assert.equal(manifestOf(on.root).dispatched.some(d => d.label === '1.3' || d.taskId === '1.3'), false)
    assert.deepEqual(laneSpawnRowsOf(off.root, '1.3').length > 0, true, 'and the run with no ceiling did dispatch it')
  } finally {
    cleanup(on.root)
    cleanup(off.root)
  }
})

test('spend ceiling — the work after the last batch is not replaced', () => {
  // The default two-task change is one batch: its only check comes before it.
  const tail = ceilingCase => {
    const { root, change } = repo()
    const env = workflowEnv()
    const batch = ceilingStart(root, change, {
      flags: ceilingCase ? ['--max-spend-usd', '10'] : [],
      env,
      classified: CLASSIFIED
    })
    assert.equal(batch.action, 'run-batch')
    plantBatchUsage(root, batch, SPEND_ABOVE)
    const verify = recordPending(root, batch, env)
    const commit = step0(root, verify.then.argv, { env })
    return { root, verify, commit }
  }
  const off = tail(false)
  const on = tail(true)
  try {
    for (const r of [on, off]) {
      assert.equal(r.verify.action, 'verify-final')
      assert.equal(r.commit.action, 'commit')
    }
    const shape = step => ({ action: step.action, spawns: step.spawns.map(s => [s.label, s.model]) })
    assert.deepEqual(shape(on.verify), shape(off.verify))
    assert.deepEqual(shape(on.commit), shape(off.commit))
    assert.equal(ceilingBanners(on.verify.banners).length + ceilingBanners(on.commit.banners).length, 0)
  } finally {
    cleanup(on.root)
    cleanup(off.root)
  }
})

test('spend ceiling — the next run, with no ceiling, dispatches the batch the halt stopped', () => {
  assertTwoBatchFixture()
  const r = ceilingRun({ ceiling: 10, outputTokens: SPEND_ABOVE })
  try {
    assert.equal(r.next.action, 'halt')
    const closed = cli(r.root, r.next.then.argv, { env: r.env })
    assert.equal(closed.code, 1, `a halt closes non-zero\n${closed.stderr}`)

    // The halted run stored its plan and nothing it was built from changed, so the
    // new start reuses that plan (runStart's plan-reuse check runs before the
    // classifier) and the start step itself is the batch the halt stopped.
    const batch = run(r.root, ['run', 'start', '--change', r.change, '--max-parallel', '2'], { env: r.env }).step
    assert.equal(batch.action, 'run-batch', `a halted change is not closed as done: ${batch.action}`)
    assert.deepEqual(spawnLabels(batch), ['1.3'])
    assert.equal(
      (manifestOf(r.root).notes || []).some(n => String(n).includes('NO REMAINING WORK')),
      false
    )
  } finally {
    cleanup(r.root)
  }
})

test('spend ceiling — under the ceiling the next batch is emitted, with no ceiling banner and one note', () => {
  assertTwoBatchFixture(SPEND_UNDER)
  const r = ceilingRun({ ceiling: 10, outputTokens: SPEND_UNDER })
  try {
    assert.equal(r.next.action, 'run-batch', JSON.stringify(r.next))
    assert.deepEqual(spawnLabels(r.next), ['1.3'])
    assert.deepEqual(ceilingBanners(r.first.banners), [])
    assert.deepEqual(ceilingBanners(r.next.banners), [])
    const manifest = manifestOf(r.root)
    assert.deepEqual(ceilingBanners(manifest.banners), [])
    // The ceiling in force is said once, however many batches check it.
    assert.equal(
      (manifest.notes || []).filter(n => String(n).startsWith('spend ceiling: 10 USD')).length,
      1,
      JSON.stringify(manifest.notes)
    )
  } finally {
    cleanup(r.root)
  }
})

test('spend ceiling — a runner host whose results carry usage above the ceiling halts before its next batch', () => {
  const walk = ceilingFlags => {
    const { root, change } = repo('add-thing', { tasks: CEILING_TASKS })
    const first = ceilingStart(root, change, { flags: ceilingFlags, host: 'claude', caps: RUNNER_CAPS })
    assert.equal(first.action, 'run-batch')
    assert.deepEqual(first.spawns.map(s => s.label), ['1.1', '1.2'])
    const records = first.spawns.map(s => hostRecord(s.label, { usage: spendUsage(SPEND_ABOVE) }))
    const next = step0(root, first.then.argv, {
      results: first.lanes.map(lane => laneResult(lane)),
      hostRecords: records
    })
    return { root, next }
  }
  const off = walk([])
  const on = walk(['--max-spend-usd', '10'])
  try {
    assert.equal(off.next.action, 'run-batch', 'with the ceiling off the next step is a second batch')
    assert.equal(on.next.action, 'halt', JSON.stringify(on.next))
    assert.match(on.next.reason, /spend ceiling reached/)
    assert.deepEqual(on.next.then.argv.slice(0, 3), ['run', 'close', '--halt'])
    assert.deepEqual(laneSpawnRowsOf(on.root, '1.3'), [])
  } finally {
    cleanup(on.root)
    cleanup(off.root)
  }
})

test('spend ceiling — a host that reports no usage carries one NOT HELD banner on its first batch and does not halt', () => {
  const { root, change } = repo('add-thing', { tasks: CEILING_TASKS })
  try {
    const first = ceilingStart(root, change, {
      flags: ['--max-spend-usd', '10'],
      host: 'claude',
      caps: { ...RUNNER_CAPS, usage: false }
    })
    assert.equal(first.action, 'run-batch')
    const held = ceilingBanners(first.banners).filter(b => b.startsWith('SPEND CEILING NOT HELD:'))
    assert.equal(held.length, 1, JSON.stringify(first.banners))
    assert.match(held[0], /claude/)
    assert.match(held[0], /10/)

    const next = step0(root, first.then.argv, { results: first.lanes.map(lane => laneResult(lane)) })
    assert.equal(next.action, 'run-batch', 'a ceiling that cannot be held never halts')
    assert.deepEqual(ceilingBanners(next.banners), [], 'said once, not at every batch')
    assert.equal(ceilingBanners(manifestOf(root).banners).length, 1)
  } finally {
    cleanup(root)
  }
})

test('spend ceiling — the close records the halt reason, the pick-up lines and the ceiling in force', () => {
  assertTwoBatchFixture()
  const r = ceilingRun({ ceiling: 10, outputTokens: SPEND_ABOVE })
  try {
    assert.equal(r.next.action, 'halt')
    const runId = manifestOf(r.root).runId
    const closed = cli(r.root, r.next.then.argv, { env: r.env })
    assert.equal(closed.code, 1, closed.stderr)

    assert.equal(receiptOf(r.root).haltReason, r.next.reason)
    const card = readFileSync(join(r.root, '.claude', 'handoff', `ship-${r.change}-${runId}.md`), 'utf8')
    assert.match(card, /spend ceiling reached/)
    assert.match(card, /--max-spend-usd 10/)

    const summary = closed.step.summary
    assert.match(summary, /^ {2}agent: /m)
    assert.match(summary, /^ {2}person: /m)
    assert.equal((summary.match(/spend ceiling: 10 USD/g) || []).length, 1, summary)
  } finally {
    cleanup(r.root)
  }
})

test('spend ceiling — a new run starts its count at zero, whatever the halted run left on disk', () => {
  assertTwoBatchFixture()
  const r = ceilingRun({ ceiling: 10, outputTokens: SPEND_ABOVE })
  try {
    assert.equal(r.next.action, 'halt')
    const oldRunId = manifestOf(r.root).runId
    cli(r.root, r.next.then.argv, { env: r.env })
    assert.equal(
      existsSync(join(r.root, '.claude/ship/agent-usage', oldRunId)),
      true,
      'the halted run left its recorder files where they were'
    )

    // The stored plan is reused (nothing it was built from changed), so the start
    // step is the first batch, and the ceiling is checked on it like on any batch.
    const batch = run(
      r.root,
      [
        'run', 'start', '--change', r.change, '--max-parallel', '2', '--max-spend-usd', '15',
        '--host', 'workflow', '--host-capabilities', JSON.stringify({ worktree: 'runtime' })
      ],
      { env: r.env }
    ).step
    assert.equal(batch.action, 'run-batch', `a fresh count is not a halt: ${JSON.stringify(batch)}`)
    assert.notEqual(manifestOf(r.root).runId, oldRunId)
    assert.deepEqual(ceilingBanners(batch.banners), [])
    assert.deepEqual(ceilingBanners(manifestOf(r.root).banners), [])
  } finally {
    cleanup(r.root)
  }
})

test('spend ceiling — a manifest written before the flag reads no ceiling', () => {
  assertTwoBatchFixture()
  const r = ceilingRun({
    ceiling: 10,
    outputTokens: SPEND_ABOVE,
    // The manifest an earlier release wrote: no `maxSpendUsd` key at all.
    between: root => {
      const path = join(root, '.claude/ship/run.json')
      const manifest = JSON.parse(readFileSync(path, 'utf8'))
      delete manifest.flags.maxSpendUsd
      writeFileSync(path, JSON.stringify(manifest, null, 2) + '\n')
    }
  })
  try {
    assert.equal(r.next.action, 'run-batch', `a ceiling that is not on the manifest halted: ${JSON.stringify(r.next)}`)
    assert.deepEqual(ceilingBanners(r.first.banners), [])
    assert.deepEqual(ceilingBanners(r.next.banners), [])
    const manifest = manifestOf(r.root)
    assert.deepEqual(ceilingBanners(manifest.banners), [])
    assert.equal((manifest.notes || []).some(n => String(n).startsWith('spend ceiling:')), false)
  } finally {
    cleanup(r.root)
  }
})

test('spend ceiling — a run started without the flag emits its batches whatever usage is on record', () => {
  assertTwoBatchFixture()
  const r = ceilingRun({ ceiling: null, outputTokens: SPEND_ABOVE })
  try {
    assert.equal(manifestOf(r.root).flags.maxSpendUsd, null)
    assert.equal(r.next.action, 'run-batch')
    assert.deepEqual(spawnLabels(r.next), ['1.3'])
    assert.deepEqual(ceilingBanners(r.first.banners), [])
    assert.deepEqual(ceilingBanners(r.next.banners), [])
    assert.deepEqual(ceilingBanners(manifestOf(r.root).banners), [])
    assert.equal((manifestOf(r.root).notes || []).some(n => String(n).startsWith('spend ceiling:')), false)
  } finally {
    cleanup(r.root)
  }
})

// --- record-the-tier-and-lane-a-change-would-take: the close's intake row (task 1.11) ---------
//
// The close appends one row with the point `close` to `<state home>/.claude/learning/intake.jsonl`
// after its merge assessment (spec: intake/shadow-tier, "A ship close SHALL append its row one
// time, and only when it assessed the merge"). A failed write is one warning, `intake not
// recorded: <file>: <error>`; it changes no receipt, verdict or exit code.

const INTAKE_FILE = join('.claude', 'learning', 'intake.jsonl')
const intakeRowsOf = root => {
  const path = join(root, INTAKE_FILE)
  if (!existsSync(path)) return []
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(line => JSON.parse(line))
}
const closeRowsOf = root => intakeRowsOf(root).filter(r => r.point === 'close')

/** Drive a run started with `flags` through an adjudicated review to the commit step. */
function reviewedToCommit(root, change, flags) {
  const review = toTail(root, change, flags)
  assert.equal(review.action, 'review')
  writeLedgeredReview(root, { dismissed: 1 })
  let step = finishReview(root, review).step
  assert.equal(step.action, 'verify-final')
  step = run(root, [...step.then.argv]).step
  if (step.action === 'handoff') step = run(root, [...step.then.argv], { results: [HANDOFF_OK] }).step
  assert.equal(step.action, 'commit')
  return step
}

test('close intake — a strict run that commits and assesses appends one close row with its run id, commit and depthRan strict', () => {
  const { root, change } = shippedRepo()
  try {
    strictToCommit(root, change)
    const sha = realCommit(root)
    const closed = closeAt(root, sha).step
    assert.match(closed.summary, HEADLINE)

    const rows = closeRowsOf(root)
    assert.equal(rows.length, 1, JSON.stringify(intakeRowsOf(root)))
    const [row] = rows
    assert.equal(row.schema, 'interlock.intake/1')
    assert.equal(row.runId, manifestOf(root).runId)
    assert.equal(row.commit, sha)
    assert.equal(row.depthRan, 'strict')
    assert.equal(row.head, null, 'head belongs to the settle point')
    assert.equal(row.route, null, 'route belongs to the dispatch point')
    assert.equal(row.change, change)
    for (const signal of ['wide', 'long', 'devops', 'human']) assert.ok(signal in row.signals, signal)
    assert.equal(row.inputs.basis, 'diff')
  } finally {
    cleanup(root)
  }
})

test('close intake — a run started with --review alone records depthRan strict, not lean', () => {
  const { root, change } = shippedRepo()
  try {
    reviewedToCommit(root, change, ['--review'])
    const sha = realCommit(root)
    closeAt(root, sha)
    const rows = closeRowsOf(root)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].depthRan, 'strict')
  } finally {
    cleanup(root)
  }
})

test('close intake — a run with no review records depthRan null', () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    const sha = realCommit(root)
    closeAt(root, sha)
    const rows = closeRowsOf(root)
    assert.equal(rows.length, 1)
    assert.equal(rows[0].depthRan, null)
    assert.equal(rows[0].commit, sha)
  } finally {
    cleanup(root)
  }
})

test('close intake — a completed run that made no commit appends one row with commit null and long not established', () => {
  const { root, change } = shippedRepo()
  try {
    const closing = leanToCommit(root, change, ['--no-commit'])
    assert.equal(closing.action, 'close')
    const closed = run(root, ['run', 'close']).step
    assert.match(closed.summary, HEADLINE)
    const rows = closeRowsOf(root)
    assert.equal(rows.length, 1, JSON.stringify(intakeRowsOf(root)))
    assert.equal(rows[0].commit, null)
    assert.equal(rows[0].runId, manifestOf(root).runId)
    assert.equal(rows[0].signals.long, null, 'there is no diff to count')
    assert.ok(rows[0].notEstablished.some(n => n.signal === 'long'), JSON.stringify(rows[0].notEstablished))
  } finally {
    cleanup(root)
  }
})

test('close intake — a halted run appends no close row', () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    run(root, ['run', 'close', '--halt', 'stopped for the test'], { expectExit: 1 })
    assert.deepEqual(closeRowsOf(root), [])
  } finally {
    cleanup(root)
  }
})

test('close intake — a run whose gatherMergeEvidence throws appends no close row and still says merge confidence was not assessed', async () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    const sha = realCommit(root)
    const { step } = await closeInProcess(
      root,
      {
        gatherMergeEvidence: () => {
          throw new Error('the gather exploded')
        }
      },
      [{ ok: true, sha }]
    )
    assert.equal(step.exitCode, 0)
    assert.ok(step.banners.some(b => /^MERGE CONFIDENCE NOT ASSESSED: /.test(b)), JSON.stringify(step.banners))
    assert.deepEqual(closeRowsOf(root), [])
  } finally {
    cleanup(root)
  }
})

test('close intake — run close a second time leaves one close row for the run', () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    const sha = realCommit(root)
    closeAt(root, sha)
    assert.equal(closeRowsOf(root).length, 1)
    const again = run(root, ['run', 'close'], { results: [{ ok: true, sha }] })
    assert.equal(again.code, 0)
    const rows = closeRowsOf(root)
    assert.equal(rows.length, 1, 'the recorded close is returned and nothing is appended')
    assert.equal(rows[0].runId, manifestOf(root).runId)
  } finally {
    cleanup(root)
  }
})

// Pull request #58 review, M5: the row is appended after `closedAt` is stored, the mark a repeated
// close is refused on. The close is stopped here in the window the review named, by an outcome
// write that fails and a `warn` that throws on it: the trajectory events are written by then and
// the manifest is not.
test('close intake — a close that stopped before it was on record appends no row, and the close that follows appends the one row', async () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    const sha = realCommit(root)
    const outcomes = join(root, '.claude', 'learning', 'outcomes.jsonl')
    mkdirSync(outcomes, { recursive: true })
    const stopped = new Error('stopped for the test')
    await assert.rejects(
      runClose(
        {
          root,
          warn: message => {
            if (/^outcome not recorded/.test(message)) throw stopped
          },
          deps: {}
        },
        { results: [{ ok: true, sha }] }
      ),
      stopped
    )
    assert.equal(manifestOf(root).closedAt, undefined, 'the stopped close is not on record')
    assert.deepEqual(closeRowsOf(root), [], 'a close that is not on record has written no row')

    rmSync(outcomes, { recursive: true, force: true })
    // The exit code is not read: the trajectory holds the stopped close's receipt, and what the
    // close says about a second one is the run log's own rule, pinned where that rule is tested.
    const closeAgain = () => {
      file(root, '.claude/ship/results.json', [{ ok: true, sha }])
      const r = spawnSync(process.execPath, [BIN, 'run', 'close', '--results', '.claude/ship/results.json', '--json'], { cwd: root, encoding: 'utf8' })
      assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
      return JSON.parse(r.stdout)
    }
    assert.equal(closeAgain().action, 'complete')
    assert.equal(typeof manifestOf(root).closedAt, 'string', 'the second close is on record')
    const rows = closeRowsOf(root)
    assert.equal(rows.length, 1, 'one close row for the run, not one a try')
    assert.equal(rows[0].runId, manifestOf(root).runId)
    assert.equal(rows[0].commit, sha)

    closeAgain()
    assert.equal(closeRowsOf(root).length, 1, 'a close already on record still appends nothing')
  } finally {
    cleanup(root)
  }
})

// Pull request #58 review, M8: the close says the not-ignored line when it creates the record.
test('close intake — a close that creates the record in a repository that does not ignore it says the not-ignored line one time and changes no exit code', () => {
  const loud = repo('add-thing')
  const quiet = shippedRepo()
  try {
    // The run state is ignored, as in every real repository; the learning directory is committed.
    file(loud.root, '.gitignore', '.claude/ship/\n.claude/metrics/\n.claude/handoff/\n.claude/learning/outcomes.jsonl\n')
    commitAll(loud.root, 'ignore run state, keep the learning directory')
    leanToCommit(loud.root, loud.change)
    const sha = realCommit(loud.root)
    const closed = runCapturing(loud.root, ['run', 'close'], { results: [{ ok: true, sha }] })
    const said = closed.stderr.split('\n').filter(line => line.includes('intake record not ignored by git'))
    assert.equal(said.length, 1, closed.stderr)
    for (const token of ['intake.jsonl', '.gitignore']) assert.ok(said[0].includes(token), `the line lacks ${token}: ${said[0]}`)
    assert.equal(closeRowsOf(loud.root).length, 1, 'the row is written all the same')

    leanToCommit(quiet.root, quiet.change)
    const quietSha = realCommit(quiet.root)
    const ignored = runCapturing(quiet.root, ['run', 'close'], { results: [{ ok: true, sha: quietSha }] })
    assert.doesNotMatch(ignored.stderr, /intake record not ignored by git/)
    assert.equal(closed.code, ignored.code)
    assert.equal(closed.step.action, ignored.step.action)
    assert.equal(closed.step.exitCode, ignored.step.exitCode)
  } finally {
    cleanup(loud.root)
    cleanup(quiet.root)
  }
})

test('close intake — a state home that refuses the write gives one warning and changes no receipt, verdict or exit code', () => {
  const ok = shippedRepo()
  const refused = shippedRepo()
  try {
    leanToCommit(ok.root, ok.change)
    const okSha = realCommit(ok.root)
    const writable = runCapturing(ok.root, ['run', 'close'], { results: [{ ok: true, sha: okSha }] })

    leanToCommit(refused.root, refused.change)
    const sha = realCommit(refused.root)
    // A directory where the record goes: the append throws whatever the uid.
    mkdirSync(join(refused.root, INTAKE_FILE), { recursive: true })
    const denied = runCapturing(refused.root, ['run', 'close'], { results: [{ ok: true, sha }] })

    const warnings = denied.stderr.split('\n').filter(line => line.includes('intake not recorded'))
    assert.equal(warnings.length, 1, denied.stderr)
    assert.ok(warnings[0].includes('intake.jsonl'), 'the warning names the file')
    assert.doesNotMatch(writable.stderr, /intake not recorded/)

    assert.equal(denied.code, writable.code)
    assert.equal(denied.step.action, writable.step.action)
    assert.equal(denied.step.exitCode, writable.step.exitCode)
    assert.equal(denied.step.summary.match(HEADLINE)[0], writable.step.summary.match(HEADLINE)[0], 'the verdict is the same')
    assert.deepEqual(
      (denied.step.banners || []).filter(b => !/intake/i.test(b)).length,
      (writable.step.banners || []).filter(b => !/intake/i.test(b)).length,
      'no banner is added'
    )
    const receiptOf = root => {
      const id = manifestOf(root).runId
      const events = readFileSync(join(runs(root), `${id}.jsonl`), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
      const { runId: _a, ts: _b, ...receipt } = events.find(e => e.type === 'run-receipt')
      // The run evidence record is named by the run id, so `touchedPaths` holds it too.
      return JSON.stringify(receipt, (k, v) =>
        typeof v === 'string' ? v.replaceAll(refused.root, '<root>').replaceAll(ok.root, '<root>').replaceAll(id, '<run>') : v
      )
    }
    const strip = text => text.replace(/[0-9a-f]{7,40}/g, '<sha>').replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<ts>')
    assert.equal(strip(receiptOf(refused.root)), strip(receiptOf(ok.root)), 'the receipt is the same')
  } finally {
    cleanup(ok.root)
    cleanup(refused.root)
  }
})

test('close intake — the steps the run program emits are the same with and without an intake record in the state home', () => {
  const seeded = repo()
  const bare = repo()
  try {
    mkdirSync(join(seeded.root, '.claude', 'learning'), { recursive: true })
    const row = {
      schema: 'interlock.intake/1', ts: '2026-01-01T00:00:00.000Z', point: 'spec', change: seeded.change, route: null,
      runId: null, commit: null, head: null, depthRan: null, tier: 3, lane: 'person', depth: 'strict',
      signals: { wide: true, long: true, devops: true, human: true }, inputs: { basis: 'planned' }, notEstablished: []
    }
    writeFileSync(join(seeded.root, INTAKE_FILE), JSON.stringify(row) + '\n')

    const stepsOf = ({ root, change }) => {
      const out = []
      const started = run(root, ['run', 'start', '--change', change]).step
      out.push(started)
      file(root, '.claude/ship/classified.json', CLASSIFIED)
      const batch = run(root, [...started.then.argv]).step
      out.push(batch)
      const runId = manifestOf(root).runId
      return JSON.stringify(out)
        .replaceAll(root, '<root>')
        .replaceAll(runId, '<run>')
        .replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, '<ts>')
        .replace(/[0-9a-f]{40}/g, '<sha>')
    }
    assert.equal(stepsOf(seeded), stepsOf(bare))
  } finally {
    cleanup(seeded.root)
    cleanup(bare.root)
  }
})

// --- run evidence write (carry-run-evidence-to-the-merge, task 1.12) -------------
//
// One record per run, written by `commitStep` (both tails reach it) as the commit
// step, or the close that replaces it, is built. Red until 3.4.

const EVIDENCE_BANNER = 'RUN EVIDENCE NOT WRITTEN:'
const GREEN_UNIT = [{ results: [{ kind: 'unit', exitCode: 0, total: 3, passed: 3, failed: 0 }] }]
const RED_UNIT_FINAL = [{ results: [{ kind: 'unit', exitCode: 1, total: 3, passed: 2, failed: 1 }] }]

const evidenceDirOf = (root, change) => join(root, 'openspec', 'changes', change, 'evidence')
const evidenceFilesOf = (root, change) => {
  const dir = evidenceDirOf(root, change)
  return existsSync(dir) && readdirSync(dir).sort()
    ? readdirSync(dir).filter(name => name.endsWith('.json')).sort()
    : []
}
const evidenceRecordOf = (root, change, name) =>
  JSON.parse(readFileSync(join(evidenceDirOf(root, change), name), 'utf8'))
const evidenceRelOf = (change, runId) => `openspec/changes/${change}/evidence/${runId}.json`

/** A repository that ignores its run state, with a unit command, and the lean run driven to its final judge. */
function leanWithProfile(change = 'add-thing') {
  const r = shippedRepo(change)
  file(r.root, '.claude/testing/profile.json', {
    version: 1,
    unit: { command: 'node --test', cwd: '.', single_file: 'node --test <path>' }
  })
  return r
}

function leanToVerifyFinal(root, change, flags = [], body = 'hello\nand the thing\n') {
  // A second run of one change may reuse the first's classification and go straight to a batch.
  let batch = run(root, ['run', 'start', '--change', change, ...flags]).step
  if (batch.action === 'classify') {
    file(root, '.claude/ship/classified.json', CLASSIFIED)
    batch = run(root, [...batch.then.argv]).step
  }
  assert.equal(batch.action, 'run-batch')
  writeFileSync(join(root, 'README.md'), body)
  const recorded = run(root, [...batch.then.argv], {
    results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
  }).step
  assert.equal(recorded.action, 'verify-final')
  return recorded
}

/** A strict run, clean review and all, to the handoff step. */
function strictToHandoff(root, change) {
  const review = toTail(root, change, ['--strict'])
  assert.equal(review.action, 'review')
  writeLedgeredReview(root, { dismissed: 1 })
  const verified = finishReview(root, review).step
  assert.equal(verified.action, 'verify-final')
  return { verified, handoff: run(root, [...verified.then.argv]).step }
}

test('run evidence write — a lean run whose final verification passes has its record when the final judge returns', () => {
  const { root, change } = leanWithProfile()
  try {
    const final = leanToVerifyFinal(root, change)
    const commit = run(root, [...final.then.argv], { results: GREEN_UNIT }).step
    assert.equal(commit.action, 'commit', 'the step is the one emitted without the record')
    assert.deepEqual(commit.then.argv, ['run', 'close'])
    const runId = manifestOf(root).runId
    assert.deepEqual(evidenceFilesOf(root, change), [`${runId}.json`])
    const record = evidenceRecordOf(root, change, `${runId}.json`)
    assert.equal(record.schema, 'interlock.run-evidence/1')
    assert.equal(record.runId, runId)
    assert.equal(record.change, change)
    assert.equal(record.verify.unit.exitCode, 0)
    assert.ok(record.paths.some(p => p.path === 'README.md'), JSON.stringify(record.paths))
    assert.ok(record.paths.every(p => !p.path.includes('/evidence/')), 'no record is listed')
    assert.ok(briefingOf(root, commit).includes(evidenceRelOf(change, runId)), 'the commit prompt names the record')
    assert.ok(!(commit.banners || []).some(b => String(b).startsWith(EVIDENCE_BANNER)))
  } finally {
    cleanup(root)
  }
})

test('run evidence write — a file untracked before the run is in no record, the close says one was left out, and the run’s own new file is recorded', () => {
  const { root, change } = shippedRepo()
  try {
    file(root, '.env', 'KEY=secret\n')
    file(root, 'private/plan.txt', 'mine\n')
    const batch = toFirstBatch(root, change, [])
    assert.deepEqual(manifestOf(root).untracked, { paths: ['.env', 'private/plan.txt'], reason: null })
    writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
    file(root, 'docs/guide.md', '# Guide\n')
    const verified = run(root, [...batch.then.argv], {
      results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
    }).step
    const commit = run(root, [...verified.then.argv]).step
    assert.equal(commit.action, 'commit')
    const record = evidenceRecordOf(root, change, `${manifestOf(root).runId}.json`)
    assert.deepEqual(record.paths.map(p => p.path).filter(p => !p.startsWith('openspec/')), ['README.md', 'docs/guide.md'])
    const closed = run(root, [...commit.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.match(closed.summary, /run evidence leaves out 1 file\(s\) untracked before the run and 1 new file\(s\) with a secret's name/)
    assert.ok(!closed.summary.includes('private/plan.txt'))
  } finally {
    cleanup(root)
  }
})

test('run evidence write — a lean run whose final verification was skipped writes a record of nulls', () => {
  const { root, change } = shippedRepo()
  try {
    const commit = leanToCommit(root, change)
    assert.equal(commit.action, 'commit')
    const runId = manifestOf(root).runId
    const record = evidenceRecordOf(root, change, `${runId}.json`)
    for (const key of ['unit', 'typecheck', 'lint', 'build', 'e2e']) assert.equal(record.verify[key], null, key)
  } finally {
    cleanup(root)
  }
})

test('run evidence write — a --strict run writes no record before the handoff and one at run commit that lists the handoff files', () => {
  const { root, change } = shippedRepo()
  try {
    const { handoff } = strictToHandoff(root, change)
    assert.equal(handoff.action, 'handoff')
    assert.deepEqual(evidenceFilesOf(root, change), [], 'no record existed when the handoff step was emitted')
    file(root, `openspec/changes/${change}/conformance.md`, '# Conformance\nall met\n')
    file(root, `openspec/changes/${change}/code-explanation.md`, '# Explanation\nhow\n')
    const commit = run(root, [...handoff.then.argv], { results: [HANDOFF_OK] }).step
    assert.equal(commit.action, 'commit')
    const runId = manifestOf(root).runId
    assert.deepEqual(evidenceFilesOf(root, change), [`${runId}.json`])
    const record = evidenceRecordOf(root, change, `${runId}.json`)
    const listed = Object.fromEntries(record.paths.map(p => [p.path, p.blob]))
    for (const name of ['conformance.md', 'code-explanation.md']) {
      const rel = `openspec/changes/${change}/${name}`
      const expected = execFileSync('git', ['hash-object', rel], { cwd: root, encoding: 'utf8' }).trim()
      assert.equal(listed[rel], expected, `${rel} is listed with its blob id`)
    }
    assert.equal(record.strict, true)
    assert.ok(briefingOf(root, commit).includes(evidenceRelOf(change, runId)))
  } finally {
    cleanup(root)
  }
})

test('run evidence write — a handoff that returned nothing usable still gets its record at run commit', () => {
  const { root, change } = shippedRepo()
  try {
    const { handoff } = strictToHandoff(root, change)
    file(root, `openspec/changes/${change}/conformance.md`, '# Conformance\nleft behind\n')
    const commit = run(root, [...handoff.then.argv]).step
    assert.equal(commit.action, 'commit')
    const runId = manifestOf(root).runId
    const record = evidenceRecordOf(root, change, `${runId}.json`)
    assert.ok(record.paths.some(p => p.path === `openspec/changes/${change}/conformance.md`), JSON.stringify(record.paths))
  } finally {
    cleanup(root)
  }
})

test('run evidence write — a lean run whose final verification halts writes none', () => {
  const { root, change } = leanWithProfile()
  try {
    const final = leanToVerifyFinal(root, change)
    const halted = run(root, [...final.then.argv], { results: RED_UNIT_FINAL }).step
    assert.equal(halted.action, 'halt')
    assert.deepEqual(evidenceFilesOf(root, change), [])
  } finally {
    cleanup(root)
  }
})

test('run evidence write — a strict run whose final verification halts writes none', () => {
  const { root, change } = leanWithProfile()
  try {
    const review = toTail(root, change, ['--strict'])
    writeLedgeredReview(root, { dismissed: 1 })
    const verified = finishReview(root, review).step
    assert.equal(verified.action, 'verify-final')
    const halted = run(root, [...verified.then.argv], { results: RED_UNIT_FINAL }).step
    assert.equal(halted.action, 'halt')
    assert.deepEqual(evidenceFilesOf(root, change), [])
  } finally {
    cleanup(root)
  }
})

test('run evidence write — a second run of the same change writes a second file and does not list the first', () => {
  const { root, change } = shippedRepo()
  try {
    const first = leanToCommit(root, change)
    assert.equal(first.action, 'commit')
    const firstId = manifestOf(root).runId
    const sha = realCommit(root)
    assert.equal(closeAt(root, sha).step.action, 'complete')

    file(root, `openspec/changes/${change}/tasks.md`, '# Tasks\n\n- [ ] 1.1 Add the thing to docs/guide.md\n- [ ] 1.2 Note it in README.md\n')
    commitAll(root, 'reopen the tasks')
    const verified = leanToVerifyFinal(root, change, [], 'hello\nand the thing, again\n')
    const second = run(root, [...verified.then.argv]).step
    assert.equal(second.action, 'commit')
    const secondId = manifestOf(root).runId
    assert.notEqual(secondId, firstId)
    assert.deepEqual(evidenceFilesOf(root, change), [`${firstId}.json`, `${secondId}.json`].sort())
    const record = evidenceRecordOf(root, change, `${secondId}.json`)
    assert.ok(record.paths.some(p => p.path === 'README.md'))
    assert.ok(record.paths.every(p => !p.path.includes(firstId)), 'the first record is not listed')
  } finally {
    cleanup(root)
  }
})

test('run evidence write — a change directory that cannot be written gives one banner on the step and on the close, and the commit step is still emitted', () => {
  const { root, change } = shippedRepo()
  try {
    // A plain file where the directory must go: the write cannot succeed.
    file(root, `openspec/changes/${change}/evidence`, 'not a directory\n')
    const commit = leanToCommit(root, change)
    assert.equal(commit.action, 'commit', 'the step it would have emitted')
    const onStep = (commit.banners || []).filter(b => String(b).startsWith(EVIDENCE_BANNER))
    assert.equal(onStep.length, 1, JSON.stringify(commit.banners))
    assert.match(onStep[0], /evidence/)
    assert.ok(!briefingOf(root, commit).includes('/evidence/'), 'the commit prompt names no evidence file')
    const closed = run(root, [...commit.then.argv], { results: [{ ok: true, sha: 'abc1234' }] }).step
    assert.equal(closed.exitCode, 0)
    assert.equal((closed.summary.match(/RUN EVIDENCE NOT WRITTEN:/g) || []).length, 1, closed.summary)
  } finally {
    cleanup(root)
  }
})

test('run evidence write — --no-commit leaves the record in the tree and the close summary names it', () => {
  const { root, change } = shippedRepo()
  try {
    const closing = leanToCommit(root, change, ['--no-commit'])
    assert.equal(closing.action, 'close')
    const runId = manifestOf(root).runId
    assert.deepEqual(evidenceFilesOf(root, change), [`${runId}.json`])
    const closed = run(root, [...closing.then.argv]).step
    assert.ok(closed.summary.includes(evidenceRelOf(change, runId)), closed.summary)
  } finally {
    cleanup(root)
  }
})

test('run evidence write — a run started where an earlier record sits emits the same steps as one started without', () => {
  const shape = step => ({
    action: step.action,
    labels: (step.spawns || []).map(s => s.label),
    then: step.then && step.then.argv
  })
  const walk = (withEarlier) => {
    const { root, change } = shippedRepo()
    try {
      if (withEarlier) {
        file(root, `openspec/changes/${change}/evidence/earlier-run.json`, { schema: 'interlock.run-evidence/1', runId: 'earlier-run', change, paths: [] })
        commitAll(root, 'an earlier record')
      }
      const started = run(root, ['run', 'start', '--change', change]).step
      file(root, '.claude/ship/classified.json', CLASSIFIED)
      const batch = run(root, [...started.then.argv]).step
      writeFileSync(join(root, 'README.md'), 'hello\nand the thing\n')
      const recorded = run(root, [...batch.then.argv], {
        results: batch.spawns.map((_, i) => laneOk(batch.lanes[i].map(t => t.id)))
      }).step
      const commit = run(root, [...recorded.then.argv]).step
      const record = evidenceRecordOf(root, change, `${manifestOf(root).runId}.json`)
      assert.ok(record.paths.every(p => !p.path.includes('earlier-run')), 'the earlier record is not listed')
      return [started, batch, recorded, commit].map(shape)
    } finally {
      cleanup(root)
    }
  }
  assert.deepEqual(walk(true), walk(false))
})

// A release review, finding 14: the workflow relays the step, never standard error.
test('close intake — the not-ignored line is a row of the close step’s summary, and is not there when the record is ignored', () => {
  const loud = repo('add-thing')
  const quiet = shippedRepo()
  try {
    file(loud.root, '.gitignore', '.claude/ship/\n.claude/metrics/\n.claude/handoff/\n.claude/learning/outcomes.jsonl\n')
    commitAll(loud.root, 'ignore run state, keep the learning directory')
    leanToCommit(loud.root, loud.change)
    const closed = runCapturing(loud.root, ['run', 'close'], { results: [{ ok: true, sha: realCommit(loud.root) }] })
    const rows = closed.step.summary.split('\n').filter(line => line.includes('intake record not ignored by git'))
    assert.equal(rows.length, 1, closed.step.summary)
    for (const token of ['.claude/learning/intake.jsonl', '.gitignore', 'tree-check']) assert.ok(rows[0].includes(token), `the row lacks ${token}`)
    assert.ok(!rows[0].includes(loud.root), 'the row names no absolute path')

    leanToCommit(quiet.root, quiet.change)
    const ignored = runCapturing(quiet.root, ['run', 'close'], { results: [{ ok: true, sha: realCommit(quiet.root) }] })
    assert.ok(!ignored.step.summary.includes('intake record not ignored by git'))
    assert.equal(closed.step.exitCode, ignored.step.exitCode)
  } finally {
    cleanup(loud.root)
    cleanup(quiet.root)
  }
})

// A release review, finding 1: a later run of the change takes as this run's work only what it saw.
test('run manifest — every step and the close note what is untracked, so a file made after the run stopped is not its work', () => {
  const { root, change } = shippedRepo()
  try {
    leanToCommit(root, change)
    const stepped = manifestOf(root)
    assert.ok(Array.isArray(stepped.untracked.paths), 'the start list is there')
    assert.ok(Array.isArray(stepped.untrackedSeen), 'a step notes what it saw')
    assert.ok(!stepped.untrackedSeen.includes('left-by-the-run.txt'))
    const sha = realCommit(root)
    file(root, 'left-by-the-run.txt', 'x\n')
    runCapturing(root, ['run', 'close'], { results: [{ ok: true, sha }] })
    assert.ok(manifestOf(root).untrackedSeen.includes('left-by-the-run.txt'), 'the close notes it again')
  } finally {
    cleanup(root)
  }
})

// --- the repair round after a red final check (spec: ship/test-repair) --------

const NEW_TEST = 'test/new.test.mjs'
const OLD_TEST = 'test/old.test.mjs'
const FIXED_TEST = "import 'node:test'\n// expects b\n"
const RED_REPAIRABLE = { exitCode: 1, passed: 38, failed: 2, failures: ['new > one', 'new > two'] }

/** One unit result of 40 tests, green unless `over` says otherwise. An undefined field is not reported. */
const unitResult = over => ({ results: [{ results: [{ kind: 'unit', exitCode: 0, total: 40, passed: 40, failed: 0, skipped: 0, ...over }] }] })
const judgeCheck = (root, step, over) => run(root, [...step.then.argv], unitResult(over)).step
const repairLines = step => (step.banners || []).filter(b => /^TESTS? REPAIR/.test(b))

/** A run at its final check: `test/old.test.mjs` is tracked, and a lane wrote and reported each path of `wrote`. */
function atFinal({ wrote = [NEW_TEST] } = {}) {
  const tracked = root => {
    file(root, OLD_TEST, "import 'node:test'\n")
    execFileSync('git', ['add', OLD_TEST], { cwd: root })
  }
  const { root, batch } = verifiableRepo({ tasks: THREE_GROUPS.tasks.filter(t => t.group === 1) }, tracked)
  const final = completeBatch(root, batch, [], wrote)
  assert.equal(final.context, 'final')
  return { root, final }
}

/** Do what the round's agent did, and judge the round. */
function answerRound(root, round, { edit = r => file(r, NEW_TEST, FIXED_TEST), repaired = [{ path: NEW_TEST, why: 'the fixture lacked a path' }], left = [] } = {}) {
  assert.equal(round.context, 'test-repair', JSON.stringify(round.banners))
  edit(root)
  return run(root, [...round.then.argv], { results: [{ repaired, left }] }).step
}

/** Drive a run through a repair of its new test to the final check that follows. */
function afterRepair() {
  const { root, final } = atFinal()
  const again = answerRound(root, judgeCheck(root, final, RED_REPAIRABLE))
  assert.equal(again.action, 'verify-final', JSON.stringify(again.banners))
  assert.equal(again.context, 'final')
  return { root, again }
}

/** Judge the check after a repair with `over`, and hand the step to `check`. */
function checkedAfterRepair(over, check) {
  const { root, again } = afterRepair()
  try {
    check(judgeCheck(root, again, over), root)
  } finally {
    cleanup(root)
  }
}

test('Round, happy path — a red final check in a run that created a test file gets the round', () => {
  const { root, final } = atFinal()
  try {
    const round = judgeCheck(root, final, RED_REPAIRABLE)
    assert.equal(round.action, 'verify-final')
    assert.equal(round.context, 'test-repair')
    assert.equal(round.spawns.length, 1)
    assert.deepEqual(round.then.argv, ['run', 'judge', '--context', 'test-repair'])
    assert.ok(readFileSync(join(root, round.spawns[0].promptPath), 'utf8').includes(NEW_TEST))
  } finally {
    cleanup(root)
  }
})

test('Round, failure — a run that created no test file halts as before', () => {
  const { root, final } = atFinal({ wrote: [] })
  try {
    const halted = judgeCheck(root, final, RED_REPAIRABLE)
    assert.equal(halted.action, 'halt')
    assert.match(halted.reason, /unit suite is red/)
    assert.deepEqual(repairLines(halted), [])
  } finally {
    cleanup(root)
  }
})

test('Round, edge case — the round is not given twice', () => {
  checkedAfterRepair(RED_REPAIRABLE, halted => {
    assert.equal(halted.action, 'halt', JSON.stringify(halted.banners))
    assert.match(halted.reason, /unit suite is red/)
    assert.deepEqual(repairLines(halted), [])
  })
})

test('Round, edge case — a check the second look answered gets no round', () => {
  const { root, step } = timedOutFinal({}, { wrote: [NEW_TEST] })
  try {
    assert.equal(step.context, 'second-look', JSON.stringify(step.banners))
    measureUnit(root, 'node --test test/slow.test.mjs', 1, SECOND_LOOK_RECORD)
    const halted = run(root, [...step.then.argv], { results: [{ files: [] }] }).step
    assert.equal(halted.action, 'halt')
    assert.deepEqual(repairLines(halted), [])
  } finally {
    cleanup(root)
  }
})

test('Round, edge case — a check whose second look was refused gets no round', () => {
  const { root, step } = timedOutFinal({ errors: 1 }, { wrote: [NEW_TEST] })
  try {
    assert.equal(step.action, 'halt', JSON.stringify(step.banners))
    assert.match(step.reason, /unit suite is red/)
    assert.ok(step.banners.some(b => b.startsWith('SECOND LOOK NOT TAKEN:')), JSON.stringify(step.banners))
    assert.deepEqual(repairLines(step), [])
  } finally {
    cleanup(root)
  }
})

test('Refused, failure — an existing test rewritten through the shell refuses the repair', () => {
  const { root, final } = atFinal()
  try {
    const round = judgeCheck(root, final, RED_REPAIRABLE)
    const halted = answerRound(root, round, { edit: r => file(r, OLD_TEST, 'rewritten by a shell command\n') })
    assert.equal(halted.action, 'halt', 'no final check runs')
    assert.match(halted.reason, /unit suite is red/)
    assert.ok(repairLines(halted).some(b => b.startsWith('TEST REPAIR REFUSED:') && b.includes(OLD_TEST)), JSON.stringify(halted.banners))
    assert.equal(readFileSync(join(root, OLD_TEST), 'utf8'), 'rewritten by a shell command\n')
  } finally {
    cleanup(root)
  }
})

test('Refused, failure — a file that no lane reported, rewritten in the round, refuses the repair', () => {
  const { root, final } = atFinal()
  try {
    // What a fix attempt leaves: untracked, not there at the start, and in no lane's report.
    file(root, 'lib/from-a-fix.mjs', 'export const a = 1\n')
    const round = judgeCheck(root, final, RED_REPAIRABLE)
    const halted = answerRound(root, round, {
      edit: r => {
        file(r, NEW_TEST, FIXED_TEST)
        file(r, 'lib/from-a-fix.mjs', 'export const a = 2\n')
      }
    })
    assert.equal(halted.action, 'halt', 'no final check runs')
    const [line] = repairLines(halted)
    assert.match(line, /^TEST REPAIR REFUSED: .*lib\/from-a-fix\.mjs/)
    const [, before, now] = line.match(/`git diff (\w+) (\w+)`/)
    const shown = git(root, ['diff', '--name-only', before, now]).trim().split('\n')
    assert.deepEqual(shown, ['lib/from-a-fix.mjs', NEW_TEST], 'the printed command shows what changed and nothing else')
  } finally {
    cleanup(root)
  }
})

test('Not tried, failure — a new test file that no lane reported is named', () => {
  const { root, final } = atFinal({ wrote: [] })
  try {
    file(root, NEW_TEST, "import 'node:test'\n")
    const halted = judgeCheck(root, final, RED_REPAIRABLE)
    assert.equal(halted.action, 'halt')
    assert.match(halted.reason, /unit suite is red/)
    const lines = repairLines(halted)
    assert.equal(lines.length, 1, JSON.stringify(halted.banners))
    assert.match(lines[0], /^TEST REPAIR NOT TRIED: no lane of this run reported writing test\/new\.test\.mjs/)
  } finally {
    cleanup(root)
  }
})

test('Nothing, happy path — tests the agent judged right are left and the halt stands', () => {
  const { root, final } = atFinal()
  try {
    const round = judgeCheck(root, final, RED_REPAIRABLE)
    const halted = answerRound(root, round, {
      edit: () => {},
      repaired: [],
      left: [{ test: 'new > one', why: 'the test pins its scenario and the code is wrong' }]
    })
    assert.equal(halted.action, 'halt')
    assert.match(halted.reason, /unit suite is red/)
    assert.deepEqual(repairLines(halted), ['TEST REPAIR CHANGED NOTHING: the test pins its scenario and the code is wrong'])
  } finally {
    cleanup(root)
  }
})

test('Shown, edge case — a repair that ends in a halt is still in the summary', () => {
  checkedAfterRepair(RED_REPAIRABLE, (halted, root) => {
    const closed = runAny(root, [...halted.then.argv]).step
    assert.match(closed.summary, /TESTS REPAIRED: test\/new\.test\.mjs /)
  })
})

test('Again, happy path — a green check after the repair goes on to the commit', () => {
  checkedAfterRepair({}, commit => assert.equal(commit.action, 'commit', JSON.stringify(commit.banners)))
})

test('Again, failure — a check that is red again halts with its own reason', () => {
  checkedAfterRepair({ exitCode: 1, passed: 39, failed: 1, failures: ['new > one'] }, halted => {
    assert.equal(halted.action, 'halt')
    assert.match(halted.reason, /unit suite is red/)
    assert.doesNotMatch(halted.reason, /repair/)
  })
})

test('Again, failure — a repaired suite with fewer tests halts though it is green', () => {
  checkedAfterRepair({ total: 38, passed: 38 }, halted => {
    assert.equal(halted.action, 'halt', JSON.stringify(halted.banners))
    assert.match(halted.reason, /38 tests.*40 tests.*may not remove/)
  })
})

test('Again, failure — a repaired suite that skips more halts though it is green', () => {
  checkedAfterRepair({ passed: 38, skipped: 2 }, halted => {
    assert.equal(halted.action, 'halt', JSON.stringify(halted.banners))
    assert.match(halted.reason, /with 2 skipped.*with 0 skipped/)
  })
})

test('Again, edge case — a check after the repair that reports no count halts', () => {
  checkedAfterRepair({ total: undefined, passed: undefined, failed: undefined, skipped: undefined }, halted => {
    assert.equal(halted.action, 'halt', JSON.stringify(halted.banners))
    assert.match(halted.reason, /could not be held to its size/)
  })
})

test('Again, failure — a check after the repair with no skipped count halts', () => {
  checkedAfterRepair({ skipped: undefined }, halted => {
    assert.equal(halted.action, 'halt', JSON.stringify(halted.banners))
    assert.match(halted.reason, /could not be held to its size.*skipped/)
  })
})

test('Again, edge case — a check after the repair that is skipped halts', () => {
  const { root, again } = afterRepair()
  try {
    const head = headOf(root)
    rmSync(join(root, '.claude/ship/vplan-final.json'))
    const halted = judgeCheck(root, again, {})
    assert.equal(halted.action, 'halt', JSON.stringify(halted.banners))
    assert.match(halted.reason, /could not be held to its size/)
    assert.equal(headOf(root), head)
  } finally {
    cleanup(root)
  }
})

/** Every failure of the check is a timeout, one of them in the repaired file. */
const TIMED_OUT = {
  exitCode: 1, passed: 39, failed: 1, failedFiles: 1, errors: 0, failures: ['saves'],
  timedOut: [`${NEW_TEST} > saves: Test timed out in 5000ms.`]
}

test('No look, failure — a check after the repair that is red on timeouts alone halts', () => {
  checkedAfterRepair(TIMED_OUT, halted => {
    assert.equal(halted.action, 'halt', 'no second look is emitted, and no commit')
    assert.match(halted.reason, /unit suite is red/)
    const said = halted.banners.filter(b => b.startsWith('SECOND LOOK NOT TAKEN:'))
    assert.equal(said.length, 1, JSON.stringify(halted.banners))
    assert.match(said[0], /a repair changed test files.*test\/new\.test\.mjs/)
  })
})

test('No look, failure — timeouts alone do not pass a suite that the repair made smaller', () => {
  checkedAfterRepair({ ...TIMED_OUT, total: 38, passed: 37 }, halted => {
    assert.equal(halted.action, 'halt', 'no timed-out file is run alone')
    assert.match(halted.reason, /unit suite is red.*38 tests.*40 tests/)
  })
})

test('Edge case — a red unit suite answered by a repair round commits nothing until a check passes', () => {
  const { root, final } = atFinal()
  try {
    const head = headOf(root)
    const round = judgeCheck(root, final, RED_REPAIRABLE)
    assert.equal(round.context, 'test-repair')
    const again = answerRound(root, round)
    assert.equal(again.action, 'verify-final', 'the gate is evaluated again before any commit step')
    assert.equal(headOf(root), head)
    assert.equal(judgeCheck(root, again, {}).action, 'commit')
  } finally {
    cleanup(root)
  }
})

const stopsGuide = () => readFileSync(join(ROOT, 'docs', '04-when-it-stops.md'), 'utf8')
const guideEntry = name => new RegExp(`^### \`${name}\`\n\n\\S`, 'm')

test('Guide, happy path — a person who searches for a line finds it', () => {
  const docs = stopsGuide()
  for (const name of ['TESTS REPAIRED', 'TEST REPAIR REFUSED', 'TEST REPAIR CHANGED NOTHING', 'TEST REPAIR NOT TRIED']) {
    assert.match(docs, guideEntry(name))
  }
  const entry = name => docs.split(/^### /m).find(text => text.startsWith(`\`${name}\``))
  assert.match(entry('SECOND LOOK PASSED'), /check after a repair round gets no second look/)
  assert.match(entry('TEST REPAIR REFUSED'), /\.gitignore/)
})

// --- the signing check at run start (spec: ship/commit-signing) ---------------

const SIGNS = `cat >/dev/null
printf '\\n[GNUPG:] SIG_CREATED D 1 8 00 1 ABCD\\n' >&2
printf -- '-----BEGIN PGP SIGNATURE-----\\nstub\\n-----END PGP SIGNATURE-----\\n'`
const REFUSES = `cat >/dev/null
echo 'stub signer: the key is locked' >&2
exit 2`
// Longer than the probe waits.
const SLEEPS = `sleep ${LIMITS.signingProbeTimeoutMs / 1000 + 2}`

/** A ready change whose repository signs commits through a stub, set after its first commit. */
function signingRepo(signer) {
  const { root, change } = repo()
  const started = join(root, '.git', 'signer-started')
  const program = join(root, '.git', 'signer.sh')
  writeFileSync(program, `#!/bin/sh\n: > '${started}'\n${signer}\n`)
  chmodSync(program, 0o755)
  for (const [key, value] of [['commit.gpgsign', 'true'], ['gpg.format', 'openpgp'], ['gpg.program', program]]) {
    execFileSync('git', ['config', key, value], { cwd: root })
  }
  return { root, change, signerStarted: () => existsSync(started) }
}

/**
 * Only the scratch repository's own git configuration decides these cases. Git reads
 * its configuration variables over every file, and a session may set them to turn
 * signing off. Without the count, git reads no `GIT_CONFIG_KEY_n`.
 */
const OWN_GIT_CONFIG = {
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: undefined, GIT_CONFIG_PARAMETERS: undefined
}

/** `run start` with `flags` against `r`, and the signing lines of the step it returns. */
function startSigning(r, flags = []) {
  const { step } = runAny(r.root, ['run', 'start', '--change', r.change, ...flags], { env: OWN_GIT_CONFIG })
  const said = [step.reason || '', ...(step.banners || [])].filter(b => /^(?:CANNOT SIGN|SIGNING NOT PROBED):/.test(b))
  return { step, said }
}

test('Start, failure — a run that cannot sign stops before the planner', () => {
  const r = signingRepo(REFUSES)
  try {
    const { step } = startSigning(r)
    assert.equal(step.action, 'halt', JSON.stringify(step))
    assert.match(step.reason, /^CANNOT SIGN: .*the key is locked.*--no-commit/)
    assert.deepEqual(step.spawns, [])
    assert.doesNotMatch(readFileSync(join(r.root, 'openspec/changes', r.change, 'tasks.md'), 'utf8'), /\[x\]/)
  } finally {
    cleanup(r.root)
  }
})

test('Start, edge case — a probe that could not be made is said and the run goes on', () => {
  const r = signingRepo(SLEEPS)
  try {
    const { step, said } = startSigning(r)
    assert.equal(step.action, 'classify')
    assert.equal(step.spawns[0].label, 'plan-waves')
    assert.equal(said.length, 1, JSON.stringify(step.banners))
    assert.match(said[0], /^SIGNING NOT PROBED: the signer did not answer/)
  } finally {
    cleanup(r.root)
  }
})

test('Start, happy path — a run that can sign, and one that need not, raise nothing', () => {
  const signs = signingRepo(SIGNS)
  const unsigned = repo()
  try {
    for (const r of [signs, unsigned]) {
      const { step, said } = startSigning(r)
      assert.equal(step.action, 'classify')
      assert.deepEqual(said, [])
    }
    assert.equal(signs.signerStarted(), true, 'the signing repository was probed')
  } finally {
    cleanup(signs.root)
    cleanup(unsigned.root)
  }
})

/** A run that makes no commit starts on a machine that cannot sign, and asks for no signature. */
function startsUnprobed(flag) {
  const r = signingRepo(REFUSES)
  try {
    const { step, said } = startSigning(r, [flag])
    assert.equal(step.action, 'classify', JSON.stringify(step))
    assert.deepEqual(said, [])
    assert.equal(r.signerStarted(), false)
  } finally {
    cleanup(r.root)
  }
}

test('No commit, happy path — `--no-commit` starts on a machine that cannot sign', () => startsUnprobed('--no-commit'))

test('No commit, edge case — `--apply-only` is not probed', () => startsUnprobed('--apply-only'))

test('Guide, happy path — both lines are headings with an entry', () => {
  for (const name of ['CANNOT SIGN', 'SIGNING NOT PROBED']) assert.match(stopsGuide(), guideEntry(name))
})
