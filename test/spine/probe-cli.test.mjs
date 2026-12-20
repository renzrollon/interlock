// `interlock verify probe` and `interlock merge-confidence --probe` (spec: verify; review/merge-confidence).
//
// These drive the built CLI in scratch git repositories (no global or system git config, no
// network, no model). Test files in the scratch repository are plain scripts the profile runs as
// `node <path>`: a nested `node --test` inherits the outer runner's context and would not report a
// plain exit code. The tests named `probe verb — signals` read the two informational signals the
// assessment gains, and are the ones 3.3 turns green; the rest are 3.2's.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLI = join(ROOT, 'cli', 'interlock')
const CHANGE = 'add-feature'

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV, stdio: ['ignore', 'pipe', 'pipe'] }).trim()

function write(root, rel, body) {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, body)
}

const PROFILE = { unit: { command: 'node --test', single_file: 'node <path>' } }

/**
 * `main` holds a control test and a profile; `feature` adds a test that needs a module only it
 * adds. `profile` is the profile's text (null writes none).
 */
function scratch({ profile = JSON.stringify(PROFILE), failing = true } = {}) {
  const top = mkdtempSync(join(tmpdir(), 'interlock-probe-cli-'))
  const root = join(top, 'repo')
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  write(root, 'src/base.mjs', 'export const b = 1\n')
  write(root, 'test/control.test.mjs', "import { b } from '../src/base.mjs'\nprocess.exit(b === 1 ? 0 : 3)\n")
  write(root, `openspec/changes/${CHANGE}/proposal.md`, '## Why\n\nA feature.\n')
  write(root, `openspec/changes/${CHANGE}/tasks.md`, '- [x] 1.1 Add it\n')
  if (profile !== null) write(root, '.claude/testing/profile.json', profile)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'base')
  git(root, 'checkout', '-q', '-b', 'feature')
  write(root, 'src/feature.mjs', 'export const f = 1\n')
  write(root, 'test/feature.test.mjs', failing ? "import '../src/feature.mjs'\n" : 'process.exit(0)\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'the change')
  return { top, root, head: git(root, 'rev-parse', 'HEAD'), mergeBase: git(root, 'rev-parse', 'main'), cleanup: () => rmSync(top, { recursive: true, force: true }) }
}

function withRepo(options, fn) {
  const fx = scratch(options)
  try {
    return fn(fx)
  } finally {
    fx.cleanup()
  }
}

function cli(cwd, args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: GIT_ENV })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

function probeJson(fx, ...args) {
  const r = cli(fx.root, ['verify', 'probe', ...args, '--json'])
  assert.equal(r.code, 0, `exit ${r.code}: ${r.stderr}`)
  return JSON.parse(r.stdout)
}

// --- interlock verify probe ---------------------------------------------------------------------

test('probe verb — prints the result and exits 0 for red shown', () => {
  withRepo({}, fx => {
    const result = probeJson(fx, CHANGE, '--base', 'main')
    assert.equal(result.schema, 'interlock.start-probe/1')
    assert.equal(result.change, CHANGE)
    assert.equal(result.state, 'red shown')
    assert.equal(result.base, fx.mergeBase)
    assert.equal(result.head, fx.head)
    assert.deepEqual(result.control, { path: 'test/control.test.mjs', exitCode: 0 })
    assert.deepEqual(result.files.map(f => [f.path, f.reading]), [['test/feature.test.mjs', 'red']])
  })
})

test('probe verb — exits 0 for all pass, with the state said', () => {
  withRepo({ failing: false }, fx => {
    const result = probeJson(fx, CHANGE, '--base', 'main')
    assert.equal(result.state, 'all pass')
    const text = cli(fx.root, ['verify', 'probe', CHANGE, '--base', 'main'])
    assert.equal(text.code, 0, text.stderr)
    assert.match(text.stdout, /all pass/)
  })
})

test('probe verb — a repository with no test profile, or one that is not JSON, is no command and exits 0', () => {
  for (const [name, profile, reason] of [
    ['no profile', null, /profile/i],
    ['a profile that is not JSON', '{ not json', /JSON|parse/i]
  ]) {
    withRepo({ profile }, fx => {
      const result = probeJson(fx, CHANGE, '--base', 'main')
      assert.equal(result.state, 'no command', name)
      assert.match(result.reason, reason, name)
      assert.deepEqual(result.files, [], name)
    })
  }
})

test('probe verb — --change wins over the positional, and the word probe is never read as a change', () => {
  withRepo({}, fx => {
    const named = probeJson(fx, 'not-a-change', '--change', CHANGE, '--base', 'main')
    assert.equal(named.change, CHANGE)
    const flagOnly = probeJson(fx, '--change', CHANGE, '--base', 'main')
    assert.equal(flagOnly.change, CHANGE)
    assert.notEqual(flagOnly.change, 'probe')
  })
})

test('probe verb — --out writes the same object and leaves no temporary file beside it', () => {
  withRepo({}, fx => {
    const outDir = join(fx.top, 'out')
    mkdirSync(outDir)
    const out = join(outDir, 'probe.json')
    const r = cli(fx.root, ['verify', 'probe', CHANGE, '--base', 'main', '--out', out, '--json'])
    assert.equal(r.code, 0, r.stderr)
    assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), JSON.parse(r.stdout))
    assert.deepEqual(readdirSync(outDir), ['probe.json'])
  })
})

test('probe verb — --out with no file is refused before anything is run', () => {
  withRepo({}, fx => {
    for (const args of [['--out'], ['--out', '--json'], ['--out', '']]) {
      const r = cli(fx.root, ['verify', 'probe', CHANGE, '--base', 'main', ...args])
      assert.equal(r.code, 1, `${args.join(' ')}: ${r.stdout}`)
      assert.match(r.stderr, /--out needs a file/)
      assert.equal(r.stdout, '')
    }
  })
})

test('probe verb — the text form names each file left out, with its cause', () => {
  const profile = JSON.stringify({ unit: { ...PROFILE.unit, cwd: 'test' } })
  withRepo({ profile }, fx => {
    write(fx.root, 'pkg/outside.test.mjs', 'process.exit(0)\n')
    git(fx.root, 'add', '-A')
    git(fx.root, 'commit', '-q', '-m', 'a test outside the unit directory')
    const r = cli(fx.root, ['verify', 'probe', CHANGE, '--base', 'main'])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /^start probe: red shown$/m)
    assert.match(r.stdout, /^ {2}test\/feature\.test\.mjs {2}red$/m)
    assert.match(r.stdout, /^ {2}pkg\/outside\.test\.mjs {2}left out: .*outside the unit working directory/m)
  })
})

test('probe verb — a change or a base that does not resolve exits non-zero', () => {
  withRepo({}, fx => {
    const change = cli(fx.root, ['verify', 'probe', 'no-such-change', '--base', 'main'])
    assert.notEqual(change.code, 0)
    const base = cli(fx.root, ['verify', 'probe', CHANGE, '--base', 'no-such-ref'])
    assert.notEqual(base.code, 0)
    assert.ok(base.stderr.includes('no-such-ref'), base.stderr)
  })
})

// The change a pull request archives is still the change its tests belong to: the verb reads it
// from the archive as `merge-confidence` and settle do (the Astra review of v1.26.0..HEAD, C2).
test('probe verb — a change archived on the branch still resolves by name, is said to be read from the archive, and probes the same', () => {
  withRepo({}, fx => {
    const archived = 'openspec/changes/archive/2026-12-20-' + CHANGE
    mkdirSync(join(fx.root, 'openspec/changes/archive'), { recursive: true })
    git(fx.root, 'mv', `openspec/changes/${CHANGE}`, archived)
    git(fx.root, 'commit', '-q', '-m', 'archive the change')
    const head = git(fx.root, 'rev-parse', 'HEAD')

    const r = cli(fx.root, ['verify', 'probe', CHANGE, '--base', 'main', '--json'])
    assert.equal(r.code, 0, `exit ${r.code}: ${r.stderr}`)
    const result = JSON.parse(r.stdout)
    assert.equal(result.change, CHANGE, 'the bare name, never the dated directory')
    assert.equal(result.state, 'red shown')
    assert.equal(result.head, head)
    assert.deepEqual(result.files.map(f => [f.path, f.reading]), [['test/feature.test.mjs', 'red']])
    assert.ok(r.stderr.includes('CHANGE READ FROM ARCHIVE:') && r.stderr.includes(archived), `the archive read is said: ${r.stderr}`)

    const byFlag = cli(fx.root, ['verify', 'probe', '--change', CHANGE, '--base', 'main', '--json'])
    assert.equal(byFlag.code, 0, byFlag.stderr)
    assert.equal(JSON.parse(byFlag.stdout).change, CHANGE)

    // The assessment reads that result for the archived change: one name on both sides.
    const out = join(fx.top, 'probe.json')
    assert.equal(cli(fx.root, ['verify', 'probe', CHANGE, '--base', 'main', '--out', out]).code, 0)
    const assessed = cli(fx.root, ['merge-confidence', CHANGE, '--base', 'main', '--probe', out, '--json'])
    const entry = JSON.parse(assessed.stdout).signals.find(s => s.id === 'verify.probe')
    assert.match(entry.reason, /fails at the start commit/, entry.reason)

    // An archive is never the default: with no name and no active change the verb still refuses.
    const bare = cli(fx.root, ['verify', 'probe', '--base', 'main'])
    assert.notEqual(bare.code, 0)
    const missing = cli(fx.root, ['verify', 'probe', 'no-such-change', '--base', 'main'])
    assert.notEqual(missing.code, 0)
    assert.ok(missing.stderr.includes('no-such-change'), missing.stderr)
  })
})

test('probe verb — an active change is not said to be read from the archive', () => {
  withRepo({}, fx => {
    const r = cli(fx.root, ['verify', 'probe', CHANGE, '--base', 'main', '--json'])
    assert.equal(r.code, 0, r.stderr)
    assert.ok(!r.stderr.includes('CHANGE READ FROM ARCHIVE'), r.stderr)
  })
})

test('probe verb — it leaves the repository as it found it', () => {
  withRepo({}, fx => {
    write(fx.root, 'untracked.txt', 'x\n')
    const before = [git(fx.root, 'status', '--porcelain=v1', '--untracked-files=all'), git(fx.root, 'ls-files', '--stage'), git(fx.root, 'worktree', 'list')]
    probeJson(fx, CHANGE, '--base', 'main')
    assert.deepEqual([git(fx.root, 'status', '--porcelain=v1', '--untracked-files=all'), git(fx.root, 'ls-files', '--stage'), git(fx.root, 'worktree', 'list')], before)
    assert.ok(existsSync(join(fx.root, 'untracked.txt')))
  })
})

// --- merge-confidence --probe --------------------------------------------------------------------------

const signalOf = (out, id) => {
  const found = out.signals.find(s => s.id === id)
  assert.ok(found, `no ${id} entry`)
  return found
}
const said = entry => [entry.reason, ...(entry.evidence || [])].join('\n')

test('probe verb — signals: merge-confidence --probe reads the file and reports the state without a band', () => {
  withRepo({}, fx => {
    const file = join(fx.top, 'probe.json')
    const probe = cli(fx.root, ['verify', 'probe', CHANGE, '--base', 'main', '--out', file])
    assert.equal(probe.code, 0, probe.stderr)
    const r = cli(fx.root, ['merge-confidence', CHANGE, '--base', 'main', '--probe', file, '--json'])
    const out = JSON.parse(r.stdout)
    const entry = signalOf(out, 'verify.probe')
    assert.equal(entry.band, null)
    assert.equal(entry.gating, false)
    assert.match(entry.reason, /fail|red/i)
    assert.ok(said(entry).includes('test/feature.test.mjs'), said(entry))
  })
})

test('probe verb — --probe with no file name, or a file that is not JSON, is refused as the other input flags are', () => {
  withRepo({}, fx => {
    const bare = cli(fx.root, ['merge-confidence', CHANGE, '--base', 'main', '--json', '--probe'])
    assert.notEqual(bare.code, 0)
    assert.ok(bare.stderr.includes('--probe'), bare.stderr)
    assert.equal(bare.stdout.trim(), '', 'no verdict reaches standard output')
    const file = join(fx.top, 'garbage.json')
    writeFileSync(file, 'not json')
    const garbage = cli(fx.root, ['merge-confidence', CHANGE, '--base', 'main', '--probe', file, '--json'])
    assert.equal(garbage.code, 1)
    assert.ok(garbage.stderr.includes('--probe'), garbage.stderr)
    assert.equal(garbage.stdout.trim(), '')
  })
})

test('probe verb — signals: with only --changed, verify.probe says the change was not probed and run.evidence says there is no base', () => {
  withRepo({}, fx => {
    const r = cli(fx.root, ['merge-confidence', CHANGE, '--changed', 'src/feature.mjs', '--json'])
    assert.ok([0, 1].includes(r.code), r.stderr)
    const out = JSON.parse(r.stdout)
    const probe = signalOf(out, 'verify.probe')
    assert.equal(probe.band, null)
    assert.equal(probe.gating, false)
    assert.match(probe.reason, /not probed/i)
    const evidence = signalOf(out, 'run.evidence')
    assert.equal(evidence.band, null)
    assert.equal(evidence.gating, false)
    assert.match(evidence.reason, /no base/i)
    assert.ok(!out.driving.some(d => d.id === 'verify.probe' || d.id === 'run.evidence'))
  })
})

test('probe verb — signals: a probe result for another head is reported as not for this assessment, with no file reading', () => {
  withRepo({}, fx => {
    const file = join(fx.top, 'probe.json')
    cli(fx.root, ['verify', 'probe', CHANGE, '--base', 'main', '--out', file])
    const stale = JSON.parse(readFileSync(file, 'utf8'))
    stale.head = 'e'.repeat(40)
    writeFileSync(file, JSON.stringify(stale))
    const out = JSON.parse(cli(fx.root, ['merge-confidence', CHANGE, '--base', 'main', '--probe', file, '--json']).stdout)
    const entry = signalOf(out, 'verify.probe')
    assert.equal(entry.band, null)
    assert.match(entry.reason, /another commit|not for this/i)
    assert.ok(said(entry).includes('eeeeeee'), 'the probe’s head is named')
    assert.ok(said(entry).includes(fx.head.slice(0, 7)), 'the assessed head is named')
    assert.ok(!said(entry).includes('test/feature.test.mjs'), 'no file reading is carried over')
  })
})
