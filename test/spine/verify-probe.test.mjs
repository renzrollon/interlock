// probeStart (spec: verify, "`interlock verify probe` SHALL run the change's test files against
// the merge base in a temporary tree").
//
// `lib/verify-probe.mjs` exports `probeStart({ root, change, base, profile, profileReason, deps })`
// and returns the `interlock.start-probe/1` object of design section 6. `deps` may carry:
//
//   writeTreeAt(opts)          as lib/tree-at.mjs (default)
//   run(command, { cwd })      -> { exitCode }  (default: the command through a shell, in `cwd`);
//                              may throw
//
// Tests that need the real thing use none of them; tests that count calls, order them, make a
// spawn throw or fake an exit code wrap or replace them. Test files in the scratch repository
// are plain scripts run as `node <path>` (the profile's `unit.single_file`): a nested
// `node --test` inherits the outer runner's context from the environment and would not report
// a plain exit code. A script that fails to import its subject exits 1, as a runner would read it.
//
// The module does not exist yet: it is read through `await import`.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { LIMITS } from '../../lib/limits.mjs'

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV }).trim()
const probeModule = () => import('../../lib/verify-probe.mjs')
const treeModule = () => import('../../lib/tree-at.mjs')

const PROFILE = { unit: { command: 'node --test', single_file: 'node <path>' } }
const CHANGE = 'add-feature'

function write(root, rel, body) {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, body)
}

const PASSES = 'process.exit(0)\n'
const NEEDS_FEATURE = "import '../src/feature.mjs'\n"

/**
 * `main` holds a source module, a control test that passes and one more test; `feature` is
 * checked out and empty. `setup(root)` then writes the change's files, which are committed.
 */
function scratch(setup, { baseFiles = {} } = {}) {
  const top = mkdtempSync(join(tmpdir(), 'interlock-probe-'))
  const root = join(top, 'repo')
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  write(root, 'src/base.mjs', 'export const b = 1\n')
  write(root, 'test/control.test.mjs', "import { b } from '../src/base.mjs'\nprocess.exit(b === 1 ? 0 : 3)\n")
  write(root, 'test/other.test.mjs', PASSES)
  write(root, `openspec/changes/${CHANGE}/proposal.md`, '## Why\n\nA feature.\n')
  for (const [rel, body] of Object.entries(baseFiles)) write(root, rel, body)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'base')
  git(root, 'checkout', '-q', '-b', 'feature')
  setup(root)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'the change')
  return { top, root, mergeBase: git(root, 'rev-parse', 'main'), head: git(root, 'rev-parse', 'HEAD'), cleanup: () => rmSync(top, { recursive: true, force: true }) }
}

async function probe(fx, overrides = {}) {
  const { probeStart } = await probeModule()
  return probeStart({ root: fx.root, change: CHANGE, base: 'main', profile: PROFILE, profileReason: null, ...overrides })
}

/** Dependencies that record what happened, in order, and run the real thing. */
async function spies({ runStub } = {}) {
  const real = await treeModule()
  const log = { events: [], dirs: [] }
  const deps = {
    writeTreeAt: async opts => {
      log.events.push({ type: 'tree', commit: opts.commit, paths: opts.paths })
      log.dirs.push(opts.dir)
      return real.writeTreeAt(opts)
    },
    run: runStub
      ? (command, opts) => {
          log.events.push({ type: 'run', command })
          return runStub(command, opts)
        }
      : async (command, opts) => {
          log.events.push({ type: 'run', command })
          const { spawnSync } = await import('node:child_process')
          const r = spawnSync(command, { cwd: opts.cwd, shell: true, encoding: 'utf8' })
          return { exitCode: r.status === null ? 128 : r.status }
        }
  }
  return { deps, log, count: type => log.events.filter(e => e.type === type).length }
}

const snapshot = root => ({
  status: git(root, 'status', '--porcelain=v1', '--untracked-files=all'),
  index: git(root, 'ls-files', '--stage'),
  worktrees: git(root, 'worktree', 'list', '--porcelain')
})

// --- the readings -----------------------------------------------------------------------

test('start probe — an added test that needs the change reads red, with the control, the merge base and the head', async () => {
  const fx = scratch(root => {
    write(root, 'src/feature.mjs', 'export const f = 1\n')
    write(root, 'test/feature.test.mjs', NEEDS_FEATURE)
  })
  try {
    const result = await probe(fx)
    assert.equal(result.schema, 'interlock.start-probe/1')
    assert.equal(result.change, CHANGE)
    assert.equal(result.base, fx.mergeBase)
    assert.equal(result.head, fx.head)
    assert.equal(result.state, 'red shown')
    assert.deepEqual(result.control, { path: 'test/control.test.mjs', exitCode: 0 })
    assert.equal(result.files.length, 1)
    assert.equal(result.files[0].path, 'test/feature.test.mjs')
    assert.equal(result.files[0].exitCode, 1)
    assert.equal(result.files[0].reading, 'red')
    assert.match(result.files[0].status, /^(A|added)$/i)
    assert.deepEqual(result.counts, { red: 1, passes: 0, couldNotRun: 0 })
    assert.deepEqual(result.leftOut, [])
  } finally {
    fx.cleanup()
  }
})

test('start probe — changed tests that all pass at the merge base give all pass, every file named', async () => {
  const fx = scratch(root => {
    write(root, 'test/other.test.mjs', 'process.exit(0) // edited\n')
    write(root, 'test/extra.test.mjs', PASSES)
  })
  try {
    const result = await probe(fx)
    assert.equal(result.state, 'all pass')
    assert.deepEqual(result.files.map(f => f.path), ['test/extra.test.mjs', 'test/other.test.mjs'])
    for (const f of result.files) {
      assert.equal(f.exitCode, 0)
      assert.equal(f.reading, 'passes')
    }
    assert.deepEqual(result.counts, { red: 0, passes: 2, couldNotRun: 0 })
    assert.deepEqual(result.control, { path: 'test/control.test.mjs', exitCode: 0 })
  } finally {
    fx.cleanup()
  }
})

test('start probe — a changed test that imports a production module only the change adds reads red', async () => {
  const fx = scratch(root => {
    write(root, 'src/feature.mjs', 'export const f = 1\n')
    write(root, 'test/other.test.mjs', NEEDS_FEATURE)
  })
  try {
    const result = await probe(fx)
    assert.equal(result.state, 'red shown')
    assert.equal(result.files[0].path, 'test/other.test.mjs')
    assert.equal(result.files[0].reading, 'red')
    assert.match(result.files[0].status, /^(M|changed|modified)$/i)
  } finally {
    fx.cleanup()
  }
})

test('start probe — a fixture the change adds is placed and a helper under test/ is placed; neither is run', async () => {
  const fx = scratch(root => {
    write(root, 'test/fixtures/data.json', '{"ok":true}\n')
    write(root, 'test/other.test.mjs', "import { readFileSync } from 'node:fs'\nJSON.parse(readFileSync(new URL('./fixtures/data.json', import.meta.url), 'utf8'))\nprocess.exit(0)\n")
    write(root, 'test/helpers/h.mjs', 'export const h = 1\n')
    write(root, 'src/feature.mjs', 'export const f = 1\n')
    // Exit 7 when the helper loaded and the production module is missing; 1 when the helper itself is not there.
    write(
      root,
      'test/feature.test.mjs',
      "import { h } from './helpers/h.mjs'\nif (h !== 1) process.exit(3)\ntry { await import('../src/feature.mjs') } catch { process.exit(7) }\nprocess.exit(0)\n"
    )
  })
  try {
    const { deps, log } = await spies()
    const result = await probe(fx, { deps })
    assert.deepEqual(result.files.map(f => f.path), ['test/feature.test.mjs', 'test/other.test.mjs'])
    const other = result.files.find(f => f.path === 'test/other.test.mjs')
    assert.equal(other.exitCode, 0, 'the fixture was found in the tree')
    assert.equal(other.reading, 'passes')
    const feature = result.files.find(f => f.path === 'test/feature.test.mjs')
    assert.equal(feature.exitCode, 7, 'the helper was found and the production module was not')
    assert.equal(feature.reading, 'red')
    // Nothing but the control and the two changed tests was run.
    assert.equal(log.events.filter(e => e.type === 'run').length, 3)
    assert.ok(!log.events.some(e => e.type === 'run' && /helpers|fixtures/.test(e.command)))
  } finally {
    fx.cleanup()
  }
})

test('start probe — a helper under src/ is not placed and its test reads red', async () => {
  const fx = scratch(root => {
    write(root, 'src/helper.mjs', 'export const h = 1\n')
    write(root, 'test/other.test.mjs', "import { h } from '../src/helper.mjs'\nprocess.exit(h === 1 ? 0 : 3)\n")
  })
  try {
    const result = await probe(fx)
    assert.equal(result.state, 'red shown')
    assert.equal(result.files[0].exitCode, 1)
    assert.equal(result.files[0].reading, 'red')
  } finally {
    fx.cleanup()
  }
})

// --- no command ---------------------------------------------------------------------------

const withTest = root => write(root, 'test/feature.test.mjs', NEEDS_FEATURE)

test('start probe — no command: each reason gives that state, builds no tree and runs nothing', async () => {
  const cases = [
    ['no test profile', { profile: null, profileReason: 'no test profile at .claude/testing/profile.json' }, /no test profile/],
    ['a profile that does not parse', { profile: null, profileReason: 'the test profile is not JSON: Unexpected token' }, /not JSON/],
    ['no single-file form', { profile: { unit: { command: 'node --test' } } }, /unit\.single_file/],
    ['a placeholder the planner does not fill', { profile: { unit: { single_file: 'node <name>' } } }, /name/],
    ['an absolute unit.cwd outside the repository', { profile: { unit: { single_file: 'node <path>', cwd: '/definitely/not/in/the/repository' } } }, /./]
  ]
  for (const [name, overrides, reason] of cases) {
    const fx = scratch(withTest)
    try {
      const { deps, count } = await spies()
      const result = await probe(fx, { ...overrides, deps })
      assert.equal(result.state, 'no command', name)
      assert.equal(typeof result.reason, 'string', name)
      assert.match(result.reason, reason, name)
      assert.deepEqual(result.files, [], name)
      assert.equal(result.control ?? null, null, name)
      assert.equal(count('tree'), 0, `${name}: a tree was built`)
      assert.equal(count('run'), 0, `${name}: a command was run`)
    } finally {
      fx.cleanup()
    }
  }
})

test('start probe — every changed test outside the unit directory is no command, with the cause', async () => {
  const fx = scratch(root => write(root, 'other/test/out.test.mjs', PASSES), { baseFiles: { 'pkg/test/c.test.mjs': PASSES } })
  try {
    const { deps, count } = await spies()
    const result = await probe(fx, { profile: { unit: { single_file: 'node <path>', cwd: 'pkg' } }, deps })
    assert.equal(result.state, 'no command')
    assert.match(result.reason, /pkg/)
    assert.equal(count('tree'), 0)
    assert.equal(count('run'), 0)
  } finally {
    fx.cleanup()
  }
})

test('start probe — a changed test outside the unit directory beside one inside it is left out with its cause', async () => {
  const fx = scratch(
    root => {
      write(root, 'pkg/src/feature.mjs', 'export const f = 1\n')
      write(root, 'pkg/test/in.test.mjs', "import '../src/feature.mjs'\n")
      write(root, 'other/test/out.test.mjs', PASSES)
    },
    { baseFiles: { 'pkg/test/control.test.mjs': PASSES } }
  )
  try {
    const result = await probe(fx, { profile: { unit: { single_file: 'node <path>', cwd: 'pkg' } } })
    assert.equal(result.state, 'red shown')
    assert.deepEqual(result.files.map(f => f.path), ['pkg/test/in.test.mjs'])
    assert.equal(result.files[0].reading, 'red')
    assert.deepEqual(result.leftOut.map(l => l.path), ['other/test/out.test.mjs'])
    assert.match(result.leftOut[0].cause, /pkg/)
    // The control is a file inside the unit directory.
    assert.equal(result.control.path, 'pkg/test/control.test.mjs')
  } finally {
    fx.cleanup()
  }
})

// --- the control ------------------------------------------------------------------------------

test('start probe — a control that exits 1 gives could not run and no changed file is run', async () => {
  const fx = scratch(withTest, { baseFiles: { 'test/control.test.mjs': 'process.exit(1)\n' } })
  try {
    const { deps, log } = await spies()
    const result = await probe(fx, { deps })
    assert.equal(result.state, 'could not run')
    assert.deepEqual(result.control, { path: 'test/control.test.mjs', exitCode: 1 })
    assert.deepEqual(result.files, [])
    assert.equal(log.events.filter(e => e.type === 'run').length, 1, 'only the control ran')
    assert.deepEqual(result.counts, { red: 0, passes: 0, couldNotRun: 0 })
  } finally {
    fx.cleanup()
  }
})

test('start probe — the control runs before any changed file is placed', async () => {
  const fx = scratch(withTest)
  try {
    const { deps, log } = await spies()
    const result = await probe(fx, { deps })
    assert.equal(result.state, 'red shown')
    const [first, second, third, fourth] = log.events
    assert.equal(first.type, 'tree')
    assert.equal(first.commit, fx.mergeBase, 'the merge base is restored first')
    assert.ok(!first.paths || first.paths.length === 0, 'the whole tree, no path list')
    assert.equal(second.type, 'run')
    assert.match(second.command, /control\.test\.mjs/)
    assert.equal(third.type, 'tree')
    assert.equal(third.commit, fx.head)
    assert.ok(third.paths.includes('test/feature.test.mjs'))
    assert.equal(fourth.type, 'run')
    assert.match(fourth.command, /feature\.test\.mjs/)
  } finally {
    fx.cleanup()
  }
})

test('start probe — a change that touches every test file the merge base holds has no control', async () => {
  const fx = scratch(root => {
    write(root, 'test/control.test.mjs', 'process.exit(0) // edited\n')
    write(root, 'test/other.test.mjs', 'process.exit(0) // edited\n')
  })
  try {
    const { deps, count } = await spies()
    const result = await probe(fx, { deps })
    assert.equal(result.state, 'no control')
    assert.equal(result.control ?? null, null)
    assert.equal(count('run'), 0, 'no changed file is run')
  } finally {
    fx.cleanup()
  }
})

test('start probe — a change with no test file is no test file and runs nothing', async () => {
  const fx = scratch(root => write(root, 'src/feature.mjs', 'export const f = 1\n'))
  try {
    const { deps, count } = await spies()
    const result = await probe(fx, { deps })
    assert.equal(result.state, 'no test file')
    assert.deepEqual(result.files, [])
    assert.equal(count('run'), 0)
  } finally {
    fx.cleanup()
  }
})

// --- the exit-code reading -----------------------------------------------------------------------

test('start probe — no red and one exit of 127 gives could not run', async () => {
  const fx = scratch(root => {
    write(root, 'test/a.test.mjs', PASSES)
    write(root, 'test/b.test.mjs', PASSES)
  })
  try {
    const { deps } = await spies({ runStub: command => ({ exitCode: /b\.test\.mjs/.test(command) ? 127 : 0 }) })
    const result = await probe(fx, { deps })
    assert.equal(result.state, 'could not run')
    assert.deepEqual(result.counts, { red: 0, passes: 1, couldNotRun: 1 })
    assert.equal(result.files.find(f => f.path === 'test/b.test.mjs').reading, 'couldNotRun')
    assert.equal(result.files.find(f => f.path === 'test/a.test.mjs').reading, 'passes')
  } finally {
    fx.cleanup()
  }
})

test('start probe — a red beside a file that could not run is red shown, by the exit-code table', async () => {
  const fx = scratch(root => {
    write(root, 'test/a.test.mjs', PASSES)
    write(root, 'test/b.test.mjs', PASSES)
  })
  try {
    const { deps } = await spies({ runStub: command => ({ exitCode: /a\.test\.mjs/.test(command) ? 125 : /b\.test\.mjs/.test(command) ? 126 : 0 }) })
    const result = await probe(fx, { deps })
    assert.equal(result.state, 'red shown')
    assert.equal(result.files.find(f => f.path === 'test/a.test.mjs').reading, 'red')
    assert.equal(result.files.find(f => f.path === 'test/b.test.mjs').reading, 'couldNotRun')
  } finally {
    fx.cleanup()
  }
})

// --- the file bound ---------------------------------------------------------------------------------

test('start probe — one file more than the bound runs the bound’s worth by path and names the one left out', async () => {
  const bound = LIMITS.maxRedProofFiles
  const names = Array.from({ length: bound + 1 }, (_, i) => `test/t${String(i).padStart(3, '0')}.test.mjs`)
  const fx = scratch(root => {
    for (const name of names) write(root, name, PASSES)
  })
  try {
    const { deps } = await spies({ runStub: () => ({ exitCode: 0 }) })
    const result = await probe(fx, { deps })
    assert.equal(result.state, 'all pass')
    assert.deepEqual(result.files.map(f => f.path), names.slice(0, bound))
    assert.equal(result.leftOut.length, 1)
    assert.equal(result.leftOut[0].path, names[bound])
    assert.equal(typeof result.leftOut[0].cause, 'string')
  } finally {
    fx.cleanup()
  }
})

// --- cleanup ----------------------------------------------------------------------------------------------

test('start probe — the temporary directory is gone after a normal run, and after a spawn that throws', async () => {
  const fx = scratch(withTest)
  try {
    const normal = await spies()
    await probe(fx, { deps: normal.deps })
    assert.ok(normal.log.dirs.length >= 1)
    for (const dir of normal.log.dirs) assert.ok(!existsSync(dir), `${dir} is still there after a normal run`)

    const boom = await spies({
      runStub: () => {
        throw new Error('spawn exploded')
      }
    })
    await Promise.resolve(probe(fx, { deps: boom.deps })).catch(() => null)
    assert.ok(boom.log.dirs.length >= 1)
    for (const dir of boom.log.dirs) assert.ok(!existsSync(dir), `${dir} is still there after a throwing spawn`)
  } finally {
    fx.cleanup()
  }
})

test('start probe — a tree that cannot be built gives not built with the reason and runs nothing', async () => {
  const fx = scratch(withTest)
  try {
    const events = []
    const deps = {
      writeTreeAt: async () => ({ written: false, reason: 'fatal: could not restore on purpose' }),
      run: command => {
        events.push(command)
        return { exitCode: 0 }
      }
    }
    const result = await probe(fx, { deps })
    assert.equal(result.state, 'not built')
    assert.match(result.reason, /could not restore on purpose/)
    assert.deepEqual(events, [])
  } finally {
    fx.cleanup()
  }
})

test('start probe — a temporary directory that cannot be made gives not built with the reason and runs nothing', async () => {
  const fx = scratch(withTest)
  const before = process.env.TMPDIR
  try {
    const { deps, count } = await spies()
    process.env.TMPDIR = join(fx.top, 'no-such-directory')
    const result = await probe(fx, { deps })
    assert.equal(result.state, 'not built')
    assert.match(result.reason, /no-such-directory/)
    assert.equal(count('tree'), 0)
    assert.equal(count('run'), 0)
  } finally {
    if (before === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = before
    fx.cleanup()
  }
})

test('start probe — a test whose name begins with a dash is run from the temporary tree, in the root and in a unit directory', async () => {
  // The live checkout holds the module the test needs, so the live file passes and the restored one is red.
  for (const [unitDir, cwd] of [['', undefined], ['pkg/', 'pkg']]) {
    const fx = scratch(
      root => {
        write(root, `${unitDir}src/feature.mjs`, 'export const f = 1\n')
        write(root, `${unitDir}-dash.test.mjs`, "import './src/feature.mjs'\n")
      },
      { baseFiles: { [`${unitDir}-control.test.mjs`]: PASSES } }
    )
    try {
      const { deps, log } = await spies()
      const result = await probe(fx, { deps, profile: { unit: { ...PROFILE.unit, cwd } } })
      assert.equal(result.state, 'red shown', JSON.stringify(result))
      assert.deepEqual(result.files.map(f => [f.path, f.reading]), [[`${unitDir}-dash.test.mjs`, 'red']])
      assert.equal(result.control.path, `${unitDir}-control.test.mjs`)
      for (const { command } of log.events.filter(e => e.type === 'run')) {
        assert.ok(command.includes(log.dirs[0]), `not under the temporary tree: ${command}`)
        assert.ok(!command.includes(fx.root), `names the live checkout: ${command}`)
      }
    } finally {
      fx.cleanup()
    }
  }
})

test('start probe — removing the tree unlinks a link that points out of it and leaves what it points at', async () => {
  const outside = mkdtempSync(join(tmpdir(), 'interlock-probe-outside-'))
  writeFileSync(join(outside, 'keep.txt'), 'keep\n')
  const fx = scratch(root => {
    withTest(root)
    symlinkSync(outside, join(root, 'test/link-out'))
  })
  try {
    const { deps, log } = await spies()
    const result = await probe(fx, { deps })
    assert.equal(result.state, 'red shown', result.reason)
    assert.ok(log.events.some(e => e.type === 'tree' && (e.paths || []).includes('test/link-out')), 'the link was placed')
    assert.ok(!existsSync(log.dirs[0]))
    assert.equal(readFileSync(join(outside, 'keep.txt'), 'utf8'), 'keep\n')
  } finally {
    fx.cleanup()
    rmSync(outside, { recursive: true, force: true })
  }
})

test('start probe — the repository’s status, index and worktree list are what they were, uncommitted work included', async () => {
  const fx = scratch(withTest)
  try {
    write(fx.root, 'test/other.test.mjs', 'process.exit(0) // uncommitted\n')
    write(fx.root, 'untracked.txt', 'x\n')
    const before = snapshot(fx.root)
    const result = await probe(fx)
    assert.equal(result.state, 'red shown')
    assert.deepEqual(snapshot(fx.root), before)
    assert.equal(readFileSync(join(fx.root, 'test/other.test.mjs'), 'utf8'), 'process.exit(0) // uncommitted\n')
  } finally {
    fx.cleanup()
  }
})
