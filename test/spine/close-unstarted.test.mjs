// The close of a ship that never became a run (lib/close-unstarted.mjs).
//
// What must never happen comes first: a ship that did not start printing the last
// run's SHIP COMPLETE and exiting 0, on either driver, and a ship that did not start
// halting a run that is not its own. The replay of a run's own close, which is how a
// lost copy is read back, stays as it was (test/spine/run.test.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { RUN_START_VALUES, isAnotherRun, unstartedClose } from '../../lib/close-unstarted.mjs'
import { formatRunSummary } from '../../lib/receipt.mjs'
import { formatResumeCard } from '../../lib/resume-card.mjs'
import { DEMO_CHANGE, makeRepo, measuredVerify, runShip } from '../helpers/ship-harness.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLI = join(ROOT, 'cli', 'interlock')
const RUNNER = join(ROOT, 'cli', 'interlock-run')

const read = (root, rel) => readFileSync(join(root, rel), 'utf8')
const cli = (root, argv) => {
  const r = spawnSync(process.execPath, [CLI, ...argv, '--json'], { cwd: root, encoding: 'utf8' })
  let step = null
  try {
    step = JSON.parse(r.stdout)
  } catch {
    step = null
  }
  return { step, code: r.status, stdout: r.stdout, stderr: r.stderr }
}

/** Everything a run is known by afterwards: its manifest, its close, its trajectories and its outcome rows. */
function records(root) {
  const out = {}
  for (const rel of ['.claude/ship/run.json', '.claude/ship/last-close.json', '.claude/learning/outcomes.jsonl']) {
    out[rel] = existsSync(join(root, rel)) ? read(root, rel) : null
  }
  const runs = join(root, '.claude/ship/runs')
  for (const name of existsSync(runs) ? readdirSync(runs) : []) out[name] = read(root, `.claude/ship/runs/${name}`)
  return out
}

/** A repository whose last ship finished clean, driven through the real Workflow script. */
async function shipped() {
  const first = await runShip({ keepRepo: true })
  assert.match(first.output, /^SHIP COMPLETE — demo-change/, first.output)
  return first.root
}

const withRepo = async (make, body) => {
  const root = await make()
  try {
    await body(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

// --- the Workflow driver -------------------------------------------------------

test('a ship that could not start never prints the last run\'s SHIP COMPLETE, on the Workflow driver', async () => {
  await withRepo(shipped, async root => {
    const before = records(root)
    const { runId } = JSON.parse(before['.claude/ship/run.json'])
    for (const [args, reason] of [
      ['demo-chnage', /validate failed: change "demo-chnage" not found/],
      ['demo-change --solo --waves', /--solo and --waves were both passed/],
      ['demo-change --tdd --no-tdd', /--tdd and --no-tdd were both passed/],
      ['demo-change --max-spend-usd none', /the spend ceiling cannot be used: --max-spend-usd was given the value none/]
    ]) {
      const { output, calls } = await runShip({ args, keepRepo: true, repo: { reuseRoot: root } })
      assert.match(output, /^SHIP HALTED — /, `${args}:\n${output}`)
      assert.match(output.split('\n')[0], reason, args)
      assert.doesNotMatch(output, /SHIP COMPLETE|commit: /, `${args}:\n${output}`)
      assert.ok(output.includes(runId) && /another one/.test(output), `${args}: the run on record is named as another one:\n${output}`)
      assert.ok(!calls.includes('plan-waves'), args)
      assert.deepEqual(records(root), before, `${args}: the earlier run's records changed`)
    }
  })
})

test('a run start nobody could read back, after a finished run, is a halt with its own reason', async () => {
  await withRepo(shipped, async root => {
    const before = records(root)
    const { output } = await runShip({ keepRepo: true, repo: { reuseRoot: root }, responses: { 'cli-1': null } })
    assert.match(output, /^SHIP HALTED — the run program returned no step/, output)
    assert.doesNotMatch(output, /SHIP COMPLETE/, output)
    assert.deepEqual(records(root), before)
  })
})

test('several active changes and no name: the halt says so, and not that the last one shipped', async () => {
  await withRepo(shipped, async root => {
    mkdirSync(join(root, 'openspec/changes/second-change'), { recursive: true })
    writeFileSync(join(root, 'openspec/changes/second-change/tasks.md'), '# Tasks\n\n- [ ] 1.1 x\n')
    const { output } = await runShip({ args: '', keepRepo: true, repo: { reuseRoot: root } })
    assert.match(output, /^SHIP HALTED — validate failed: multiple active changes/, output)
    assert.match(output, /candidates: .*second-change/)
    assert.doesNotMatch(output, /SHIP COMPLETE/, output)
  })
})

// --- the runner ----------------------------------------------------------------

test('a ship that could not start exits 1 on the runner, with its own reason', async () => {
  await withRepo(shipped, async root => {
    const before = records(root)
    // `--help` answers the probe; no lane is ever spawned.
    const env = { ...process.env, INTERLOCK_CLAUDE_COMMAND: `${process.execPath} ${join(ROOT, 'test/fixtures/hosts/fake-claude.mjs')}` }
    // Stands in for a `run start` that dies before it prints a step.
    const silent = join(root, 'silent-start.cjs')
    writeFileSync(silent, "const a = process.argv\nif (/cli[\\\\/]interlock$/.test(a[1] || '') && a[2] === 'run' && a[3] === 'start') process.exit(1)\n")
    const ship = (argv, over = {}) =>
      spawnSync(process.execPath, [RUNNER, ...argv, '--host', 'claude', '--root', '.'], { cwd: root, encoding: 'utf8', env: { ...env, ...over } })
    for (const [argv, reason, over] of [
      [['demo-chnage'], /^SHIP HALTED — validate failed: change "demo-chnage" not found/m],
      [[DEMO_CHANGE], /^SHIP HALTED — the run program returned no step/m, { NODE_OPTIONS: `--require ${silent}` }]
    ]) {
      const { stdout, status } = ship(argv, over)
      assert.match(stdout, reason, stdout)
      assert.doesNotMatch(stdout, /SHIP COMPLETE/, stdout)
      assert.equal(status, 1, `${argv.join(' ')} exited ${status}:\n${stdout}`)
      assert.deepEqual(records(root), before)
    }
  })
})

// --- a run that is still open --------------------------------------------------

/** A repository with a run in progress. */
function inProgress() {
  const { root } = makeRepo({})
  const started = cli(root, ['run', 'start', '--change', DEMO_CHANGE])
  assert.equal(started.step.action, 'classify', started.stderr)
  return root
}

test('a change that is not there starts nothing, so the run in progress is not halted for it', async () => {
  await withRepo(inProgress, root => {
    const manifest = read(root, '.claude/ship/run.json')
    const lastStep = read(root, '.claude/ship/last-step.json')
    const refused = cli(root, ['run', 'start', '--change', 'nope']).step
    assert.equal(refused.action, 'halt')
    assert.equal(refused.then, null, 'there is no run to close, so the step names no close')
    assert.equal(refused.exitCode, 1)
    assert.match(refused.reason, /change "nope" not found/)
    assert.match(refused.summary, /^SHIP HALTED — validate failed: change "nope" not found.*\n\nNo run was started.*still open/)
    assert.equal(read(root, '.claude/ship/run.json'), manifest, 'the run in progress was touched')
    assert.equal(read(root, '.claude/ship/last-step.json'), lastStep, 'the step it is recovered from was overwritten')
  })
})

test('--run-start none leaves an open run alone, and --run-start unanswered closes it', async () => {
  await withRepo(inProgress, root => {
    const manifest = read(root, '.claude/ship/run.json')
    const none = cli(root, ['run', 'close', '--halt', 'contradictory flags', '--run-start', 'none'])
    assert.equal(none.code, 1)
    assert.match(none.step.summary, /^SHIP HALTED — contradictory flags\n\nNo run was started/)
    assert.equal(read(root, '.claude/ship/run.json'), manifest)

    const unanswered = cli(root, ['run', 'close', '--halt', 'the relay was lost', '--run-start', 'unanswered'])
    assert.equal(unanswered.code, 1)
    assert.match(unanswered.step.summary, /^SHIP HALTED — the relay was lost/)
    const closed = JSON.parse(read(root, '.claude/ship/run.json'))
    assert.equal(closed.halted, 'the relay was lost', 'the start may have begun this run, so it is closed as before')
    assert.ok(closed.closedAt)
  })
})

test('a manifest this interlock cannot read is left alone by a close with no run', async () => {
  await withRepo(inProgress, root => {
    const foreign = '{"schema":"interlock.run/99","change":"x"}\n'
    writeFileSync(join(root, '.claude/ship/run.json'), foreign)
    const { step, code } = cli(root, ['run', 'close', '--halt', 'why', '--run-start', 'none'])
    assert.equal(code, 1)
    assert.match(step.summary, /^SHIP HALTED — why\n\nNo run was started.*not one this interlock can read/)
    assert.equal(read(root, '.claude/ship/run.json'), foreign)
  })
})

test('an unknown --run-start is refused by name and closes nothing', async () => {
  await withRepo(inProgress, root => {
    const manifest = read(root, '.claude/ship/run.json')
    for (const argv of [['--run-start', 'maybe'], ['--run-start']]) {
      const { code, stderr } = cli(root, ['run', 'close', '--halt', 'x', ...argv])
      assert.equal(code, 1)
      assert.match(stderr, /--run-start must be none\|unanswered/)
    }
    assert.equal(read(root, '.claude/ship/run.json'), manifest)
  })
})

// --- the pieces ------------------------------------------------------------------

test('isAnotherRun: only a caller that says it holds no run is answered about its own', () => {
  assert.deepEqual([...RUN_START_VALUES], ['none', 'unanswered'])
  for (const over of [true, false]) {
    assert.equal(isAnotherRun(null, over), false, 'a caller that says nothing closes, or closes again, its own run')
    assert.equal(isAnotherRun('none', over), true)
    assert.equal(isAnotherRun('unanswered', over), over)
  }
})

test('unstartedClose names what it left alone and never throws on a bare manifest', () => {
  const h = { makeStep: fields => ({ then: null, ...fields }), MANIFEST_PATH: '.claude/ship/run.json' }
  const said = manifest => unstartedClose(h, ROOT, { reason: ' why ', inspected: { status: 'ok', manifest } }).summary
  assert.match(said({}), /\(no run id, change unknown, still open\)/)
  assert.match(said({ runId: 'r1', change: 'c', closedAt: '2026-12-25T00:00:00.000Z' }), /\(r1, change c, closed at 2026-12-25T00:00:00\.000Z\)/)
  // A close by 1.7.0 or earlier recorded the halt and no time.
  assert.match(said({ runId: 'r1', change: 'c', halted: 'x' }), /\(r1, change c, halted\)/)
  const bare = unstartedClose(h, ROOT, { inspected: { status: 'absent' } })
  assert.match(bare.summary, /^SHIP HALTED — the run ended before it started\n\nThere is no run manifest/)
  assert.equal(bare.exitCode, 1)
  assert.deepEqual(bare.banners, [])
})

// --- a close that is not this driver's, or not a finished run's ------------------
//
// The other ways a run that did not finish, or finished nothing, read as SHIP COMPLETE.

const SUITE = { version: 1, unit: { command: 'npm test' } }
const RED = () => measuredVerify({ results: [{ kind: 'unit', exitCode: 1, total: 1, passed: 0, failed: 1, failures: ['x breaks'] }] })

test('shipping again after a red halt never reads as complete, and says what to do instead', async () => {
  const first = await runShip({ keepRepo: true, repo: { profile: SUITE }, responses: { verify: RED() } })
  try {
    assert.match(first.output, /^SHIP HALTED — unit suite is red/, first.output)
    // Every box is ticked by now, so the advice must not be a ship run that dispatches nothing.
    assert.match(first.output, /^ {2}person: fix the tests the failing: row names, then run the suite and commit .*every task is ticked/m, first.output)

    const again = await runShip({ keepRepo: true, repo: { reuseRoot: first.root } })
    assert.match(again.output, /^SHIP HALTED — no remaining work: .*dispatched, tested and committed nothing/, again.output)
    assert.match(again.output, /NO REMAINING WORK: every task in the stored plan is already complete/)
    assert.doesNotMatch(again.output, /SHIP COMPLETE|then run \/interlock:ship/, again.output)
    assert.match(again.output, /^ {2}person: .*untick/m, again.output)
    assert.ok(!again.calls.includes('verify') && !again.calls.includes('commit'))
  } finally {
    rmSync(first.root, { recursive: true, force: true })
  }
})

test('a halt with work still unticked keeps its pick-up steps as they were', async () => {
  const { output } = await runShip({ responses: { '1.1': null, verify: RED() }, repo: { profile: SUITE } })
  assert.match(output, /^SHIP HALTED/, output)
  assert.match(output, /1\. interlock tasks tick demo-change --ids/, output)
  assert.match(output, /2\. \/interlock:ship demo-change — in a new session/, output)
})

test('a driver that asked for a halt never prints another run\'s SHIP COMPLETE as its own', async () => {
  // An older CLI on PATH, or a second ship that finished in this checkout meanwhile: the
  // close on record comes back in answer to this driver's halt.
  await withRepo(shipped, async root => {
    const foreign = read(root, '.claude/ship/last-close.json')
    const { output } = await runShip({
      args: 'demo-chnage',
      keepRepo: true,
      repo: { reuseRoot: root },
      responses: {
        'cli-1': { relay: async () => JSON.stringify({ action: 'halt', reason: 'validate failed: not there', then: { argv: ['run', 'close', '--halt', 'validate failed: not there'] }, spawns: [] }) },
        'cli-2': { relay: async () => foreign }
      }
    })
    assert.match(output, /^SHIP HALTED — validate failed: not there\n/, output)
    assert.doesNotMatch(output, /SHIP COMPLETE/, output)
  })
})

test('the runner holds the same guard on the close it is handed', () => {
  // One guard per driver, on one fact: a halt was asked for and no plain close was ever sent.
  for (const file of [RUNNER, join(ROOT, 'workflows', 'ship.js')]) {
    const text = readFileSync(file, 'utf8')
    assert.match(text, /closed\.action === 'complete' && haltAsked && !closeAsked/, file)
    assert.match(text, /answered with the close of another run/, file)
  }
})

test('a close whose first relay never ran is sent once more, so a landed commit is not denied', async () => {
  const { output, commands } = await runShip({ responses: { 'cli-5': { relay: async (io, n) => (n === 1 ? '' : (io.write(), (await io.run()).stdout)) } } })
  assert.match(output, /^SHIP COMPLETE — demo-change/, output)
  assert.match(output, /commit: deadbee/)
  assert.equal(commands.filter(c => c[1] === 'close').length, 1)
})

test('a halt after the commit step was started says that git may hold the commit', async () => {
  const { output } = await runShip({ responses: { 'cli-5': { relay: async () => '' } } })
  assert.match(output, /^SHIP HALTED/, output)
  assert.match(output, /^No commit is on record for this run\.$/m)
  assert.match(output, /^ {2}its commit step was started and never answered.*git log -1/m, output)
})

test('run start clears the close on record, so no later close can answer with it', async () => {
  await withRepo(shipped, root => {
    assert.ok(existsSync(join(root, '.claude/ship/last-close.json')))
    // Halts with a manifest of its own and no run id, then closes by hand, twice, as a person reads it.
    rmSync(join(root, `openspec/changes/${DEMO_CHANGE}/proposal.md`))
    cli(root, ['run', 'start', '--change', DEMO_CHANGE])
    assert.equal(existsSync(join(root, '.claude/ship/last-close.json')), false)
    for (let i = 0; i < 2; i++) {
      const r = spawnSync(process.execPath, [CLI, 'run', 'close', '--halt', 'fixing it'], { cwd: root, encoding: 'utf8' })
      assert.equal(r.status, 1, r.stdout)
      assert.doesNotMatch(r.stdout, /SHIP COMPLETE/, r.stdout)
    }
  })
})

test('the runner refuses a ceiling or a directory it cannot use before it touches any run', async () => {
  await withRepo(inProgress, root => {
    const manifest = read(root, '.claude/ship/run.json')
    for (const [argv, said] of [
      [['--max-spend-usd', 'abc', '--root', '.'], /--max-spend-usd requires a number above zero/],
      [['--max-spend-usd', '0', '--root', '.'], /--max-spend-usd requires a number above zero/],
      [['--max-spend-usd', 'Infinity', '--root', '.'], /--max-spend-usd requires a number above zero/],
      [['--root', 'no/such/dir'], /--root no\/such\/dir is not a directory/]
    ]) {
      const r = spawnSync(process.execPath, [RUNNER, DEMO_CHANGE, '--host', 'claude', ...argv], { cwd: root, encoding: 'utf8' })
      assert.equal(r.status, 2, `${argv.join(' ')}:\n${r.stdout}${r.stderr}`)
      assert.match(r.stderr, said)
    }
    assert.equal(read(root, '.claude/ship/run.json'), manifest, 'the run in progress was halted')
  })
})

test('a halt after a recorded commit does not ask for a second commit by hand', () => {
  const said = commit => formatRunSummary({ change: 'c', summary: { halted: 'x', commit }, pickUp: 'commit' })
  assert.match(said(null), /person: .*commit the files this run touched yourself/)
  const after = said({ ok: true, sha: 'abc1234' })
  assert.match(after, /commit: abc1234/)
  assert.doesNotMatch(after, /commit the files this run touched yourself|No commit is on record/)
  assert.match(after, /person: .*commit is on record and every task is ticked.*dispatches nothing; untick/)
  assert.doesNotMatch(after, /then run \/interlock:ship/)
})

test('a resume card with every box ticked does not send the reader straight back to a ship', () => {
  const picking = leftoverTaskIds => formatResumeCard({ change: 'c', halted: 'x', leftoverTaskIds }).split('## Picking it up')[1]
  const ticked = picking([])
  assert.match(ticked, /^2\. Run the suite, and commit yourself/m)
  assert.match(ticked, /^3\. .*untick it in `tasks\.md` first.*\/interlock:ship c/m)
  assert.doesNotMatch(ticked, /command above|step 2 is not optional/)
  assert.match(picking(['1.1']), /^3\. In a new session.*\/interlock:ship c/m)
})

test('a start the CLI refuses leaves the run in progress alone, on the runner', async () => {
  await withRepo(inProgress, root => {
    const before = records(root)
    // Stands in for a `run start` that answers with a refusal and no step.
    const refusing = join(root, 'refusing-start.cjs')
    writeFileSync(refusing, "const a = process.argv\nif (/cli[\\\\/]interlock$/.test(a[1] || '') && a[2] === 'run' && a[3] === 'start') { process.stdout.write('{\"error\":\"refused here\"}'); process.exit(1) }\n")
    const env = { ...process.env, INTERLOCK_CLAUDE_COMMAND: `${process.execPath} ${join(ROOT, 'test/fixtures/hosts/fake-claude.mjs')}`, NODE_OPTIONS: `--require ${refusing}` }
    const r = spawnSync(process.execPath, [RUNNER, DEMO_CHANGE, '--host', 'claude', '--root', '.'], { cwd: root, encoding: 'utf8', env })
    assert.match(r.stdout, /^SHIP HALTED — the CLI refused the call and printed no step: refused here/m, r.stdout + r.stderr)
    assert.equal(r.status, 1, r.stdout)
    assert.deepEqual(records(root), before)
  })
})

test('contradictory flags leave the run in progress alone, and a lost close advises no hand-run one', async () => {
  await withRepo(inProgress, async root => {
    const before = records(root)
    const args = `${DEMO_CHANGE} --solo --waves`
    const said = await runShip({ args, keepRepo: true, repo: { reuseRoot: root } })
    assert.match(said.output, /^SHIP HALTED — .*--solo and --waves/, said.output)
    const lost = await runShip({ args, keepRepo: true, repo: { reuseRoot: root }, responses: { 'cli-1': null } })
    assert.match(lost.output, /This ship started no run/, lost.output)
    assert.doesNotMatch(lost.output, /--halt "<reason>"/, lost.output)
    assert.deepEqual(records(root), before)
  })
})
