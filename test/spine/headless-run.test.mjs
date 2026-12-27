// A headless run end to end (spec: headless-run, and the signal requirement of
// run-host-adapters; design D3, D9-D18, D25-D28, D30): the real
// `cli/interlock-run` over the fixture `claude` binary, in a scratch repository.
//
// The pure decisions are `headless.test.mjs`'s. What is here needs a process:
// the refusals before a session, the lock, the argv and prompt, each stop with
// its exit code and cause, the full build, the signals, the ceiling and the
// commit.

import { describe, test, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIMITS } from '../../lib/limits.mjs'
import { MODEL_MAP_ENV } from '../../lib/host/model-map.mjs'
import { DEMO_CHANGE, makeRepo } from '../helpers/ship-harness.mjs'
import { FIXTURE_CLASSIFIED_PATH } from '../fixtures/hosts/ship-answers.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const RUNNER = join(ROOT, 'cli', 'interlock-run')
const FAKE = join(ROOT, 'test', 'fixtures', 'hosts', 'fake-claude.mjs')

const CHANGE = 'add-a-flag'
const BUILD = `interlock-run ${CHANGE} --host claude`
const INTENT = ['--intent', 'add a flag', '--host', 'claude']
const INTENT_FILE = '.claude/ship/headless-intent.md'
const LOCK = '.claude/ship/headless.lock'
const SESSION_SAID = 'HEADLESS: a bug fix needs its log output and a reproduction'

const AGAIN = 'then run the same command again'
const startLine = ms => `spec session started on claude; timeout ${ms} ms; nothing more prints until it ends`

// --- the repository and the runner --------------------------------------------

const made = []
after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})

function temp(prefix) {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  made.push(dir)
  return dir
}

const git = (root, ...args) =>
  execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd: root, encoding: 'utf8' })

function put(root, path, body) {
  const dest = join(root, path)
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, typeof body === 'string' ? body : JSON.stringify(body, null, 2) + '\n')
}

const read = (root, path) => readFileSync(join(root, path), 'utf8')
const exists = (root, path) => existsSync(join(root, path))

/**
 * A repository a headless run can build in, with everything committed before it
 * starts: the run stops on a session that writes any of this.
 *
 * @param {{seed?: boolean, openspec?: boolean, files?: Record<string, string>}} [opts]
 *   `seed: false` leaves the planner nothing to write; `openspec: false` tracks
 *   and holds nothing under `openspec/`; `files` are committed beside the rest.
 */
function box({ seed = true, openspec = true, files = {} } = {}) {
  const { root } = makeRepo({ profile: { version: 1, unit: { command: 'npm test' } } })
  made.push(root)
  put(root, 'src/app.js', 'export const app = 1\n')
  put(root, '.gitignore', '.claude/settings.local.json\n')
  if (seed) {
    put(root, FIXTURE_CLASSIFIED_PATH, {
      tasks: [
        {
          id: '1.1',
          group: 1,
          description: 'Add the flag: The flag is accepted',
          tier: 2,
          model: 'sonnet',
          isTestTask: false,
          paths: ['lib/a.mjs']
        }
      ]
    })
  }
  if (!openspec) rmSync(join(root, 'openspec'), { recursive: true, force: true })
  for (const [path, body] of Object.entries(files)) put(root, path, body)
  git(root, 'add', '-A')
  git(root, 'commit', '-qm', 'seed')
  const scratch = temp('interlock-headless-')
  mkdirSync(join(scratch, 'claude-config'))
  return { root, scratch, log: join(scratch, 'claude-calls.jsonl') }
}

/** The env the runner is started with: this process's, minus what a developer may have exported. */
function runnerEnv(extra) {
  const env = {
    ...process.env,
    CLAUDE_CODE_EFFORT_LEVEL: undefined,
    INTERLOCK_CLAUDE_PERMISSION_MODE: undefined,
    INTERLOCK_CLAUDE_TIMEOUT_MS: undefined,
    INTERLOCK_RUN_HOST: undefined,
    INTERLOCK_FIXTURE_RED_VERIFY_ONCE: undefined,
    [MODEL_MAP_ENV]: undefined,
    ...extra
  }
  return Object.fromEntries(Object.entries(env).filter(([, value]) => value !== undefined))
}

/** A `--require` script, and the NODE_OPTIONS that load it into every node process of a run. */
function preload(scratch, lines) {
  const file = join(scratch, 'preload.cjs')
  writeFileSync(file, lines.join('\n') + '\n')
  return { NODE_OPTIONS: [process.env.NODE_OPTIONS, '--require', file].filter(Boolean).join(' ') }
}

/** Start the runner in `b`; `done` resolves with its exit code and everything it printed. */
function start(b, args, { fixture = [], env = {} } = {}) {
  const command = [process.execPath, FAKE, '--fixture-ship', `--fixture-record-argv=${b.log}`, ...fixture].join(' ')
  const child = spawn(process.execPath, [RUNNER, ...args, '--root', '.'], {
    cwd: b.root,
    env: runnerEnv({
      INTERLOCK_CLAUDE_COMMAND: command,
      CLAUDE_CONFIG_DIR: join(b.scratch, 'claude-config'),
      ...env
    }),
    stdio: ['ignore', 'pipe', 'pipe']
  })
  const runner = { child, exited: false, stdout: '', stderr: '' }
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stdout.on('data', chunk => {
    runner.stdout += chunk
  })
  child.stderr.on('data', chunk => {
    runner.stderr += chunk
  })
  const timer = setTimeout(() => child.kill('SIGKILL'), 120000)
  runner.done = new Promise(resolve =>
    child.on('close', (code, signal) => {
      clearTimeout(timer)
      runner.exited = true
      resolve({ code, signal, stdout: runner.stdout, stderr: runner.stderr })
    })
  )
  return runner
}

const run = (b, args, opts) => start(b, args, opts).done

/** Every `claude -p` invocation so far, as `{ argv, stdin }`, in order. */
function calls(b) {
  if (!existsSync(b.log)) return []
  return readFileSync(b.log, 'utf8').split('\n').filter(Boolean).map(line => JSON.parse(line))
}

const specCalls = b => calls(b).filter(call => call.stdin.startsWith('/interlock:spec'))

/** Resolve once the spec session of `runner` has its prompt; reject when the runner ends first. */
function sessionInFlight(b, runner) {
  return new Promise((resolve, reject) => {
    const started = Date.now()
    const timer = setInterval(() => {
      let found = false
      try {
        found = specCalls(b).length > 0
      } catch {
        // A line half written; the next tick reads it whole.
      }
      if (found && !runner.exited) {
        clearInterval(timer)
        resolve()
      } else if (runner.exited || Date.now() - started > 60000) {
        clearInterval(timer)
        reject(new Error(`no spec session was in flight:\n${runner.stdout}\n${runner.stderr}`))
      }
    }, 20)
  })
}

// --- reading what a run left ----------------------------------------------------

const said = r => `exit ${r.code}\nstdout:\n${r.stdout}\nstderr:\n${r.stderr.slice(0, 1500)}`
const lines = r => r.stdout.split('\n')
const starting = (r, start) => lines(r).map(line => line.trim()).filter(line => line.startsWith(start))
const manifest = b => JSON.parse(read(b.root, '.claude/ship/run.json'))
const head = b => git(b.root, 'rev-parse', 'HEAD').trim()
const branch = b => git(b.root, 'rev-parse', '--abbrev-ref', 'HEAD').trim()

/** Every file under `dir`, with its text, `.git` left out. */
function files(dir, base = dir) {
  if (!existsSync(dir)) return {}
  const out = {}
  for (const name of readdirSync(dir).sort()) {
    if (name === '.git') continue
    const path = join(dir, name)
    if (statSync(path).isDirectory()) Object.assign(out, files(path, base))
    else out[relative(base, path)] = readFileSync(path, 'utf8')
  }
  return out
}

const trajectories = b => files(join(b.root, '.claude', 'ship', 'runs'))
const events = b =>
  Object.values(trajectories(b)).flatMap(text => text.split('\n').filter(Boolean).map(line => JSON.parse(line)))

/** A refusal: exit 2, no session, not one file written. Returns the message without the usage text. */
async function refused(b, args, opts) {
  const before = files(b.root)
  const r = await run(b, args, opts)
  const message = r.stderr.split('\n\n')[0]
  assert.equal(r.code, 2, said(r))
  assert.doesNotMatch(message, /unknown flag/, said(r))
  assert.deepEqual(calls(b), [], `a session was started: ${said(r)}`)
  assert.deepEqual(files(b.root), before, `a file was written: ${said(r)}`)
  return message
}

const assertLine = (r, start, want) => {
  const found = starting(r, start)
  assert.equal(found.length, 1, `one \`${start}\` line: ${said(r)}`)
  if (want instanceof RegExp) assert.match(found[0].slice(start.length), want, said(r))
  else assert.equal(found[0], `${start}${want}`, said(r))
}

/**
 * A stop before code: exit 3, its headline, cause and remedy, one session and no
 * other spawn, no run, no stage marker and no lock.
 */
function assertStopped(b, r, { change, why, next }) {
  assert.equal(r.code, 3, said(r))
  if (change !== undefined) {
    assert.ok(lines(r).includes(`HEADLESS STOPPED BEFORE CODE — ${change ?? '(no change)'}`), said(r))
  } else {
    assert.match(r.stdout, /^HEADLESS STOPPED BEFORE CODE — /m, said(r))
  }
  assertLine(r, 'why: ', why)
  assertLine(r, 'next: ', next)
  assert.equal(calls(b).length, 1, `only the spec session was spawned: ${said(r)}`)
  assert.equal(exists(b.root, '.claude/ship/run.json'), false, said(r))
  assert.equal(exists(b.root, '.claude/ship/runs'), false, said(r))
  const markers = Object.keys(files(join(b.root, '.claude', 'ship'))).filter(path => path.endsWith('stage.json'))
  assert.deepEqual(markers, [], said(r))
  assert.equal(exists(b.root, LOCK), false, said(r))
}

const specFlags = (name, ...more) => [`--fixture-spec=${name}`, '--fixture-commit=real', ...more]

async function stopped(name, expected, { args = INTENT, fixture = [], env, repo } = {}) {
  const b = box(repo)
  const r = await run(b, args, { fixture: specFlags(name, ...fixture), env })
  assertStopped(b, r, expected)
  return { b, r }
}

// --- the runs -------------------------------------------------------------------

describe('a headless run over the fixture binary', { concurrency: 4 }, () => {
  // The intent is data.

  test('an intent that begins with a dash is held as bytes and is on no argv or prompt', async () => {
    const intent = '--continue; echo $HOME `id`'
    const b = box()
    const r = await run(b, ['--intent', intent, '--host', 'claude'], { fixture: specFlags('no-change') })
    assert.equal(r.code, 3, said(r))
    assert.equal(read(b.root, INTENT_FILE), intent)
    const sent = calls(b)
    assert.equal(sent.length, 1, said(r))
    const wire = `${sent[0].argv.join('\n')}\n${sent[0].stdin}`
    for (const part of ['--continue', 'echo $HOME', '`id`']) {
      assert.equal(wire.includes(part), false, `${part} is on the wire: ${wire}`)
    }
  })

  test('an intent file is handed on byte for byte, with the task-shape flag on the prompt', async () => {
    const intent = 'add a flag\n--strict is what the old tool called it\nand it prints more'
    const b = box()
    const source = join(b.scratch, 'intent.md')
    writeFileSync(source, intent)
    const r = await run(b, ['--intent-file', source, '--host', 'claude', '--no-tdd'], { fixture: specFlags('no-change') })
    assert.equal(r.code, 3, said(r))
    assert.equal(read(b.root, INTENT_FILE), intent)
    assert.equal(specCalls(b).length, 1, said(r))
    assert.match(
      specCalls(b)[0].stdin,
      /^\/interlock:spec --headless --intent-file \.claude\/ship\/headless-intent\.md --no-tdd\s*$/
    )
  })

  // Refusals: exit 2, before anything is started.

  test('an intent with a change name, positional or --change, is refused and both are named', async () => {
    for (const change of [[DEMO_CHANGE], ['--change', DEMO_CHANGE]]) {
      const message = await refused(box(), [...change, ...INTENT])
      assert.match(message, /--intent/)
      assert.ok(message.includes(DEMO_CHANGE), message)
    }
  })

  test('two intent sources are refused', async () => {
    const b = box()
    const source = join(b.scratch, 'intent.md')
    writeFileSync(source, 'add a flag\n')
    const message = await refused(b, [...INTENT, '--intent-file', source])
    assert.match(message, /--intent-file/)
    assert.match(message, /--intent(?!-file)/)
  })

  test('a blank intent, --intent as the last word and a missing intent file are refused', async () => {
    const b = box()
    assert.match(await refused(b, ['--intent', '   ', '--host', 'claude']), /--intent/)
    assert.match(await refused(b, ['--host', 'claude', '--intent']), /--intent/)
    const missing = join(b.scratch, 'no-such-intent.md')
    assert.match(await refused(b, ['--intent-file', missing, '--host', 'claude']), /--intent-file/)
  })

  test('a host that cannot run a spec session is refused and named', async () => {
    for (const host of ['codex', 'qwen', 'acp']) {
      const message = await refused(box(), ['--intent', 'add a flag', '--host', host], {
        env: { INTERLOCK_ACP_COMMAND: undefined }
      })
      assert.ok(message.includes(host), message)
      assert.match(message, /spec skill/)
    }
  })

  test('--allow-high-risk without an intent is refused and starts no run', async () => {
    const message = await refused(box(), [DEMO_CHANGE, '--host', 'claude', '--allow-high-risk'])
    assert.match(message, /--allow-high-risk/)
  })

  test('both task-shape flags are still refused with an intent (guard)', async () => {
    const b = box()
    const r = await run(b, [...INTENT, '--tdd', '--no-tdd'], { fixture: specFlags('ready') })
    assert.equal(r.code, 2, said(r))
    assert.deepEqual(calls(b), [], said(r))
  })

  // A root that cannot take a headless run.

  test('a tree that cannot be read is refused and leaves no lock', async () => {
    const b = box()
    writeFileSync(join(b.root, '.git', 'index'), 'not an index')
    const message = await refused(b, INTENT, { fixture: specFlags('ready') })
    assert.match(message, /git/)
    assert.equal(exists(b.root, LOCK), false)
  })

  test('a metrics directory that cannot be read is refused and leaves no lock', async () => {
    const b = box()
    put(b.root, '.claude/metrics', 'a file where the directory belongs\n')
    const r = await run(b, INTENT, { fixture: specFlags('ready') })
    assert.equal(r.code, 2, said(r))
    assert.match(r.stderr.split('\n\n')[0], /\.claude\/metrics/, said(r))
    assert.deepEqual(calls(b), [], said(r))
    assert.equal(exists(b.root, LOCK), false, said(r))
  })

  test('a work file that cannot be written is refused before the session', async () => {
    const b = box()
    put(b.root, '.claude/ship', 'a file where the directory belongs\n')
    const r = await run(b, INTENT, { fixture: specFlags('ready') })
    assert.equal(r.code, 2, said(r))
    assert.match(r.stderr.split('\n\n')[0], /\.claude\/ship/, said(r))
    assert.deepEqual(calls(b), [], said(r))
  })

  test('a second headless run in one root is refused while the first session runs', async () => {
    const b = box()
    const first = start(b, INTENT, { fixture: specFlags('slow', '--fixture-delay=30000') })
    try {
      await sessionInFlight(b, first)
      const second = await run(b, ['--intent', 'another intent', '--host', 'claude'], { fixture: specFlags('no-change') })
      assert.equal(second.code, 2, said(second))
      const message = second.stderr.split('\n\n')[0]
      assert.ok(message.includes(LOCK), message)
      assert.ok(message.includes(String(first.child.pid)), message)
      assert.equal(read(b.root, INTENT_FILE), 'add a flag')
      assert.equal(specCalls(b).length, 1, 'the second run started no session')
    } finally {
      first.child.kill('SIGKILL')
      await first.done
    }
  })

  // The bound, and what the host cannot hold.

  test('--timeout-ms outranks the variable, is printed, and ends the session', async () => {
    const { r } = await stopped(
      'slow',
      { change: null, why: 'the spec session was ended at its timeout of 200 ms', next: `read what it left, ${AGAIN}` },
      {
        args: [...INTENT, '--timeout-ms', '200'],
        fixture: ['--fixture-delay=5000'],
        env: { INTERLOCK_CLAUDE_TIMEOUT_MS: '60000' }
      }
    )
    assert.ok(lines(r).includes(startLine(200)), said(r))
  })

  test('--timeout-ms 0 with no variable leaves the session its 90 minutes', async () => {
    const b = box()
    const r = await run(b, [...INTENT, '--timeout-ms', '0'], { fixture: specFlags('no-change') })
    assert.equal(r.code, 3, said(r))
    assert.ok(lines(r).includes(startLine(5400000)), said(r))
  })

  test('a CLI with no --strict-mcp-config has its spec session MCP reach said, on a stop and a build only', async () => {
    const flag = '--fixture-no-strict-mcp-config-flag'
    const line = 'MCP IN REACH (claude, spec session):'

    const stop = await run(box(), INTENT, { fixture: specFlags('no-change', flag) })
    assert.equal(stop.code, 3, said(stop))
    assert.equal(starting(stop, line).length, 1, said(stop))

    const build = await run(box(), INTENT, { fixture: specFlags('ready', flag) })
    assert.equal(build.code, 0, said(build))
    assert.equal(starting(build, line).length, 1, said(build))

    const named = await run(box(), [DEMO_CHANGE, '--host', 'claude', '--no-commit'], { fixture: [flag] })
    assert.equal(named.code, 0, said(named))
    assert.equal(starting(named, line).length, 0, said(named))
  })

  test('a CLI with no --disallowedTools runs the session without it and says so', async () => {
    const b = box()
    const r = await run(b, INTENT, { fixture: specFlags('no-change', '--fixture-no-disallowed-tools-flag') })
    assert.equal(r.code, 3, said(r))
    assertLine(r, 'why: ', 'no new change was written')
    assert.equal(specCalls(b).length, 1, said(r))
    assert.equal(specCalls(b)[0].argv.includes('--disallowedTools'), false)
    assert.equal(starting(r, 'ASK TOOL NOT DISALLOWED (claude):').length, 1, said(r))
  })

  // Each stop.

  test('no new change stops, keeps the session last line as its own words, and names cost and banners', async () => {
    const { r } = await stopped(
      'no-change',
      {
        change: null,
        why: 'no new change was written',
        next: `make the intent say what to build, ${AGAIN}`
      },
      { fixture: ['--fixture-spec-cost=0.42'] }
    )
    assertLine(r, 'session said: ', new RegExp(SESSION_SAID))
    assertLine(r, 'spec session cost: ', "0.42 USD (the host's own figure)")
    assert.equal(starting(r, 'RUNNER HOST: claude').length, 1, said(r))
    assert.equal(starting(r, 'SUBSCRIPTION PATH:').length, 1, said(r))
    assert.equal(starting(r, 'MCP IN REACH (claude, spec session):').length, 0, said(r))
  })

  test('a question with no safe default stops with the row, one remedy and no run', async () => {
    const { b, r } = await stopped('needs-human', {
      change: CHANGE,
      why: 'interlock ready does not allow it',
      next: `settle what blocks, then ${BUILD}`
    })
    assert.equal(starting(r, 'blocker DECISIONS_NEED_HUMAN:').length, 1, said(r))
    assert.ok(r.stdout.includes('D2: May the flag print stored records?'), said(r))
    assert.ok(starting(r, 'change: ').some(line => line.includes(`openspec/changes/${CHANGE}/`)), said(r))
    assert.ok(exists(b.root, `openspec/changes/${CHANGE}/decisions.md`), 'the change is left for a person')
    const dirty = git(b.root, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean)
    for (const entry of dirty) assert.match(entry.slice(3), /^(openspec\/changes|\.claude)\//, entry)
  })

  test('a gate blocker stops with the readiness blocker and the findings file', async () => {
    const { r } = await stopped('blockers', {
      change: CHANGE,
      why: 'interlock ready does not allow it',
      next: `settle what blocks, then ${BUILD}`
    })
    assert.equal(starting(r, 'blocker REVIEW_BLOCKERS:').length, 1, said(r))
    assertLine(r, 'findings: ', /\.claude\/metrics\/review-artifacts-add-a-flag-\d{8}-\d{6}\.json$/)
  })

  test('a scenario no task names stops with its title', async () => {
    const { r } = await stopped('unmapped', {
      change: CHANGE,
      why: 'interlock ready does not allow it',
      next: `settle what blocks, then ${BUILD}`
    })
    assert.equal(starting(r, 'blocker SCENARIO_UNMAPPED:').length, 1, said(r))
    assert.ok(r.stdout.includes('The flag is accepted'), said(r))
  })

  test('a gate that did not run is not a clean gate', async () => {
    await stopped('no-gate', {
      change: CHANGE,
      why: 'the artifact review did not run',
      next: `run /interlock:review-artifacts ${CHANGE}, then ${BUILD}`
    })
  })

  test('a clean findings file from before the session is not this run gate', async () => {
    await stopped(
      'no-gate',
      {
        change: CHANGE,
        why: 'the artifact review did not run',
        next: `run /interlock:review-artifacts ${CHANGE}, then ${BUILD}`
      },
      {
        repo: {
          files: {
            [`.claude/metrics/review-artifacts-${CHANGE}-20260101-000000.json`]:
              '{"dimension":"artifacts","findings":[]}\n'
          }
        }
      }
    )
  })

  test('a third gate stops, whatever the newest one says', async () => {
    assert.ok(Number.isInteger(LIMITS.headlessGateFixRounds), 'LIMITS.headlessGateFixRounds is a whole number')
    await stopped('three-gates', {
      change: CHANGE,
      why: `the artifact gate ran 3 times and the bound allows ${LIMITS.headlessGateFixRounds + 1}`,
      next: `read the change, then ${BUILD}`
    })
  })

  test('an edit after the last gate stops and names the file', async () => {
    await stopped('edit-after-gate', {
      change: CHANGE,
      why: /^the change is not the text its gate read: .*design\.md/,
      next: `run /interlock:review-artifacts ${CHANGE}, then ${BUILD}`
    })
  })

  test('a gate with no snapshot stops and says so', async () => {
    await stopped('no-snapshot', {
      change: CHANGE,
      why: /^the change is not the text its gate read: .*snapshot/i,
      next: `run /interlock:review-artifacts ${CHANGE}, then ${BUILD}`
    })
  })

  test('a readiness call that prints no JSON object stops the run', async () => {
    const b = box()
    const env = preload(b.scratch, [
      "const fs = require('node:fs')",
      "if (/[\\\\/]cli[\\\\/]interlock$/.test(process.argv[1] || '') && process.argv[2] === 'ready') {",
      "  fs.writeSync(1, 'not json\\n')",
      '  process.exit(1)',
      '}'
    ])
    const r = await run(b, INTENT, { fixture: specFlags('ready'), env })
    assertStopped(b, r, { change: CHANGE, why: 'readiness gave no answer', next: `run interlock ready ${CHANGE}, then ${BUILD}` })
  })

  test('a session that exits non-zero and writes no change stops and names the exit code', async () => {
    await stopped('exit-1', {
      change: null,
      why: 'the spec session ended with exit code 1',
      next: `read what it left, ${AGAIN}`
    })
  })

  test('a failed session that left a ready change is not built, and the change is left', async () => {
    const { b } = await stopped('ready-exit-1', {
      change: CHANGE,
      why: 'the spec session ended with exit code 1',
      next: `read what it left, ${AGAIN}`
    })
    assert.ok(exists(b.root, `openspec/changes/${CHANGE}/design.md`))
  })

  test('two new changes are both named and neither is built', async () => {
    await stopped('two-changes', {
      why: new RegExp(`^more than one new change was written: ${CHANGE}\\b.*${CHANGE}-2$`),
      next: 'pick one, read it, then run interlock-run <name> --host claude'
    })
  })

  test('a session that wrote into an existing change builds nothing', async () => {
    await stopped(
      'existing',
      {
        why: `the spec session wrote outside its change: openspec/changes/${CHANGE}/tasks.md`,
        next: `keep or undo those paths, ${AGAIN}`
      },
      {
        repo: {
          files: {
            [`openspec/changes/${CHANGE}/proposal.md`]: '# Add a flag\n\n## Why\n\nIt was here first.\n',
            [`openspec/changes/${CHANGE}/tasks.md`]: '# Tasks\n\n- [ ] 1.1 Add the flag\n'
          }
        }
      }
    )
  })

  const outside = path => ({
    change: CHANGE,
    why: `the spec session wrote outside its change: ${path}`,
    next: `keep or undo those paths, ${AGAIN}`
  })

  test('a session that edits source is not built on, and the edit is left', async () => {
    const { b } = await stopped('outside', outside('src/app.js'))
    assert.ok(read(b.root, 'src/app.js').includes('written by the spec session'))
  })

  test('a second edit to a file that was already changed is seen', async () => {
    const b = box()
    put(b.root, 'src/app.js', 'export const app = 2\n')
    const r = await run(b, INTENT, { fixture: specFlags('outside') })
    assertStopped(b, r, outside('src/app.js'))
  })

  test('an edit to another change is named', async () => {
    await stopped('sibling', outside(`openspec/changes/${DEMO_CHANGE}/design.md`))
  })

  test('a settings file git ignores is named', async () => {
    await stopped('settings', outside('.claude/settings.local.json'))
  })

  test('a session that commits is not built on', async () => {
    await stopped('commit', {
      change: CHANGE,
      why: 'HEAD moved during the spec session',
      next: `read the new commits with git log, ${AGAIN}`
    })
  })

  test('a tree that cannot be read after the session stops the run', async () => {
    const b = box()
    const env = preload(b.scratch, [
      "const fs = require('node:fs')",
      "if (/fake-claude\\.mjs$/.test(process.argv[1] || '') && process.argv.includes('-p') && !process.argv.includes('--help')) {",
      "  process.on('exit', () => fs.writeFileSync('.git/index', 'not an index'))",
      '}'
    ])
    const r = await run(b, INTENT, { fixture: specFlags('ready'), env })
    assertStopped(b, r, {
      why: /^what the session changed could not be read: /,
      next: `look at git status, ${AGAIN}`
    })
  })

  test('a high-risk change stops without the flag and names the class and the flag', async () => {
    await stopped('high', {
      change: CHANGE,
      why: 'the change is classified high',
      next: `read the change, then ${BUILD}, or pass --allow-high-risk with the intent`
    })
  })

  test('a high-risk change is built with the flag and says so', async () => {
    const b = box()
    const r = await run(b, [...INTENT, '--allow-high-risk'], { fixture: specFlags('high') })
    assert.equal(r.code, 0, said(r))
    assert.match(r.stdout, /^SHIP COMPLETE — add-a-flag/m, said(r))
    assertLine(r, 'HIGH RISK ALLOWED: ', /high/)
  })

  test('a critical change stops with the flag', async () => {
    await stopped(
      'critical',
      { change: CHANGE, why: 'interlock ready does not allow it', next: `settle what blocks, then ${BUILD}` },
      { args: [...INTENT, '--allow-high-risk'] }
    )
  })

  // The build. One run, read by the tests below.

  let built = null
  const fullBuild = () => {
    built ??= (async () => {
      const b = box()
      const before = { head: head(b), branch: branch(b) }
      const r = await run(b, INTENT, {
        fixture: specFlags('ready', '--fixture-spec-cost=0.42', '--fixture-session=sess-headless')
      })
      return { b, r, before }
    })()
    return built
  }

  test('the spec session is one spawn that cannot ask and carries no routing', async () => {
    const { b, r } = await fullBuild()
    assert.equal(specCalls(b).length, 1, said(r))
    const [{ argv, stdin }] = specCalls(b)
    const at = argv.indexOf('--disallowedTools')
    assert.notEqual(at, -1, argv.join(' '))
    assert.equal(argv[at + 1], 'AskUserQuestion')
    for (const flag of ['--model', '--effort', '--agent', '--json-schema']) {
      assert.equal(argv.includes(flag), false, `${flag} on the spec session: ${argv.join(' ')}`)
    }
    assert.match(stdin, /^\/interlock:spec --headless --intent-file \.claude\/ship\/headless-intent\.md\s*$/)
    assert.ok(lines(r).includes(startLine(5400000)), said(r))
  })

  test('a ready change is built and committed, and its default is listed at the close', async () => {
    const { b, r, before } = await fullBuild()
    assert.equal(r.code, 0, said(r))
    assert.match(r.stdout, /^SHIP COMPLETE — add-a-flag/m, said(r))
    assert.notEqual(head(b), before.head, said(r))
    assert.equal(branch(b), before.branch)
    assert.equal(git(b.root, 'log', '-1', '--format=%s').trim(), `feat: build ${CHANGE}`)
    assert.match(r.stdout, /^CHOICES MADE FOR YOU: 1 /m, said(r))
    assert.match(r.stdout, /^\s+D1 by default: What is the flag called\?/m, said(r))
    assert.equal(exists(b.root, LOCK), false, said(r))
  })

  test('the build is the discovered change, filed as continue', async () => {
    const { b, r } = await fullBuild()
    assert.equal(r.code, 0, said(r))
    assert.equal(manifest(b).change, CHANGE)
    assert.equal(manifest(b).flags.mode, 'continue')
  })

  test('the build says nobody read the change first, and records the session', async () => {
    const { b, r } = await fullBuild()
    assertLine(r, 'HEADLESS RUN: ', /sess-headless.*0\.42 USD/)
    assert.ok(exists(b.root, '.claude/ship/spec-session.json'), said(r))
    const rows = events(b).filter(e => e.type === 'agent-result' && e.label === 'spec-session')
    assert.equal(rows.length, 1, said(r))
    assert.equal(rows[0].hostCostUsd, 0.42)
  })

  test('the first change of a repository is not drift', async () => {
    const b = box({ openspec: false })
    const r = await run(b, INTENT, { fixture: specFlags('ready') })
    assert.equal(r.code, 0, said(r))
    assert.match(r.stdout, /^SHIP COMPLETE — add-a-flag/m, said(r))
  })

  test('--no-commit keeps its meaning with an intent', async () => {
    const b = box()
    const before = head(b)
    const r = await run(b, [...INTENT, '--no-commit'], { fixture: specFlags('ready') })
    assert.equal(r.code, 0, said(r))
    assert.ok(r.stdout.includes('--no-commit: everything ran, the commit is yours'), said(r))
    assert.equal(head(b), before, said(r))
  })

  test('a build that halts before its plan still names the session cost', async () => {
    const b = box({ seed: false })
    const r = await run(b, INTENT, { fixture: specFlags('ready', '--fixture-spec-cost=0.42') })
    assert.equal(r.code, 1, said(r))
    assert.match(r.stdout, /^SHIP HALTED/m, said(r))
    assertLine(r, 'HEADLESS RUN: ', /0\.42 USD/)
  })

  test('the spec session counts toward the ceiling, before any implementer', async () => {
    const b = box()
    const r = await run(b, [...INTENT, '--max-spend-usd', '1'], {
      fixture: specFlags('ready', '--fixture-spec-usage=over-one-dollar')
    })
    assert.equal(r.code, 1, said(r))
    assert.ok(r.stdout.includes('spend ceiling reached'), said(r))
    assert.equal(calls(b).some(call => /^TASK (?:\d+\/\d+ — )?1\.1:/m.test(call.stdin)), false, said(r))
    assert.equal(exists(b.root, 'README.md'), false, said(r))
  })

  test('a build that halts on a red final suite exits 1', async () => {
    const b = box()
    const marker = join(b.scratch, 'red-once')
    // The fixture reds a verify answer when its marker is absent; removing it at
    // each start keeps the suite red for every one.
    const env = {
      ...preload(b.scratch, [
        "const fs = require('node:fs')",
        "if (/fake-claude\\.mjs$/.test(process.argv[1] || '')) fs.rmSync(process.env.INTERLOCK_FIXTURE_RED_VERIFY_ONCE, { force: true })"
      ]),
      INTERLOCK_FIXTURE_RED_VERIFY_ONCE: marker
    }
    const before = head(b)
    const r = await run(b, INTENT, { fixture: specFlags('ready'), env })
    assert.equal(r.code, 1, said(r))
    assert.match(r.stdout, /^SHIP HALTED/m, said(r))
    assert.equal(head(b), before, said(r))
  })

  test('a commit git refuses after a headless build exits 1', async () => {
    const b = box()
    const before = head(b)
    const r = await run(b, INTENT, { fixture: ['--fixture-spec=ready', '--fixture-commit=refused'] })
    assert.equal(r.code, 1, said(r))
    assert.match(r.stdout, /^SHIP NOT COMMITTED/m, said(r))
    assert.doesNotMatch(r.stdout, /^SHIP COMPLETE/m, said(r))
    assert.equal(head(b), before, said(r))
  })

  // Signals and refusals in a root that already holds a completed run.

  /** A box whose earlier named run closed as `SHIP COMPLETE`. */
  async function boxWithAnEarlierRun() {
    const b = box()
    const r = await run(b, [DEMO_CHANGE, '--host', 'claude'], { fixture: ['--fixture-commit=real'] })
    assert.equal(r.code, 0, said(r))
    assert.match(r.stdout, /^SHIP COMPLETE/m, said(r))
    rmSync(b.log, { force: true })
    const earlier = trajectories(b)
    assert.equal(Object.keys(earlier).length, 1, 'the earlier run left one trajectory')
    return { b, earlier }
  }

  test('SIGTERM during the spec session halts on its own, leaves the lock and shows no earlier run', async () => {
    const { b, earlier } = await boxWithAnEarlierRun()
    const runner = start(b, INTENT, { fixture: specFlags('slow', '--fixture-delay=30000') })
    try {
      await sessionInFlight(b, runner)
      runner.child.kill('SIGTERM')
      const r = await runner.done
      assert.equal(r.code, 1, said(r))
      assert.match(r.stdout, /^SHIP HALTED — interlock-run received SIGTERM/m, said(r))
      assert.doesNotMatch(r.stdout, /SHIP COMPLETE/, said(r))
      assert.deepEqual(trajectories(b), earlier, said(r))
      assert.ok(exists(b.root, LOCK), said(r))
      assert.ok(`${r.stdout}${r.stderr}`.includes(LOCK), said(r))

      const next = await run(b, INTENT, { fixture: specFlags('no-change') })
      assert.equal(next.code, 2, said(next))
      assert.ok(next.stderr.split('\n\n')[0].includes(LOCK), said(next))
    } finally {
      if (!runner.exited) runner.child.kill('SIGKILL')
      await runner.done
    }
  })

  test('a refused run start after a spec session names the refusal and shows no earlier run', async () => {
    const { b, earlier } = await boxWithAnEarlierRun()
    const refusal = 'unknown flag --bogus for interlock run start (CLI test)'
    const env = preload(b.scratch, [
      "const fs = require('node:fs')",
      'const argv = process.argv.slice(2)',
      "if (/[\\\\/]cli[\\\\/]interlock$/.test(process.argv[1] || '') && argv[0] === 'run' && argv[1] === 'start') {",
      `  fs.writeSync(1, JSON.stringify({ error: ${JSON.stringify(refusal)}, unknownFlag: '--bogus', subcommand: 'run start', cliVersion: 'test' }) + '\\n')`,
      '  process.exit(2)',
      '}'
    ])
    const r = await run(b, INTENT, { fixture: specFlags('ready'), env })
    assert.equal(r.code, 1, said(r))
    assert.ok(r.stdout.includes(refusal), said(r))
    assert.doesNotMatch(r.stdout, /SHIP COMPLETE/, said(r))
    assert.deepEqual(trajectories(b), earlier, said(r))
  })
})

test('the runner holds no command that leaves the repository', () => {
  const commands = [/\bgit push\b/, /\bgh pr\b/, /\bgit merge(?!-)/, /\bopenspec archive\b/, /\bgit config\b/, /'git',\s*\[\s*'(push|merge|config)'/]
  for (const file of ['cli/interlock-run', 'lib/headless.mjs']) {
    const source = readFileSync(join(ROOT, file), 'utf8')
    for (const command of commands) assert.doesNotMatch(source, command, file)
  }
})
