// The test profile's `env` reaches the command (shared/TEST-PROFILE.md: "Extra env vars
// required for a green run"). `verify plan` always carried the map; these tests are about
// the process that is started, because that is where it used to be missing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { computeBaselineAt } from '../../lib/coverage-base.mjs'
import { assembleRedProofPrompt } from '../../lib/prompts/red-proof.mjs'
import { assembleVerifyPrompt } from '../../lib/prompts/verify.mjs'
import { testEnv, withTestEnv } from '../../lib/test-env.mjs'
import { planVerification } from '../../lib/verify.mjs'
import { probeStart } from '../../lib/verify-probe.mjs'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'interlock')
const PRINT = `node -p "[process.env.IL_MODE, process.env.IL_ZONE, process.env.IL_KEY].join('|')"`

const PROFILE = {
  unit: { command: PRINT, single_file: 'node <path>', env: { IL_MODE: 'unit', IL_ZONE: 'UTC', IL_KEY: '<your key>' } },
  e2e: { enabled: true, command: PRINT, env: { IL_MODE: 'e2e' } },
  coverage: { enabled: true, command: PRINT }
}

function scratch(profile = PROFILE) {
  const root = mkdtempSync(join(tmpdir(), 'interlock-env-'))
  if (profile !== null) {
    mkdirSync(join(root, '.claude/testing'), { recursive: true })
    writeFileSync(join(root, '.claude/testing/profile.json'), typeof profile === 'string' ? profile : JSON.stringify(profile))
  }
  return root
}

const clean = () => {
  const env = { ...process.env }
  for (const name of ['IL_MODE', 'IL_ZONE', 'IL_KEY']) delete env[name]
  return env
}
const exec = (root, args, env = clean()) =>
  spawnSync(process.execPath, [CLI, 'verify', 'exec', ...args], { cwd: root, encoding: 'utf8', env })
const within = (root, fn) => {
  try {
    return fn()
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}

test('testEnv: a written value wins, a name without one keeps the shell, and only a missing one is named', () => {
  const env = { A: 'x', N: 4, B: false, KEEP: '<set me>', REF: '${REF}', GONE: '', 'not a name': 'y' }
  const present = { A: 'from the shell', KEEP: 'kept' }
  assert.deepEqual(testEnv({ unit: { env } }, 'unit', present), {
    set: { A: 'x', N: '4', B: 'false' },
    missing: ['REF', 'GONE']
  })
  assert.deepEqual(withTestEnv({ unit: { env } }, 'unit', present), { A: 'x', N: '4', B: 'false', KEEP: 'kept' })
})

test('testEnv: a kind with no test environment, and a profile of any shape, set nothing', () => {
  for (const kind of ['typecheck', 'lint', 'build', 'constructor']) {
    assert.deepEqual(testEnv(PROFILE, kind, {}), { set: {}, missing: [] }, kind)
  }
  for (const profile of [null, undefined, [], { unit: null }, { unit: { env: ['A=1'] } }, { unit: { env: 'A=1' } }]) {
    assert.deepEqual(testEnv(profile, 'unit', {}), { set: {}, missing: [] })
  }
})

test('verify exec runs each kind under its own section, and says which names it set', () => {
  const root = scratch()
  within(root, () => {
    const unit = exec(root, ['--kind', 'unit', '--command', PRINT])
    assert.equal(unit.status, 0, unit.stderr)
    assert.equal(unit.stdout.trim(), 'unit|UTC|')
    assert.match(unit.stderr, /test environment from the profile: IL_MODE, IL_ZONE$/m)
    assert.match(unit.stderr, /TEST ENV NOT SET: IL_KEY/)
    assert.doesNotMatch(unit.stderr, /UTC/, 'a value is never printed')

    assert.equal(exec(root, ['--kind', 'e2e', '--command', PRINT]).stdout.trim(), 'e2e||')
    assert.equal(exec(root, ['--kind', 'coverage', '--command', PRINT]).stdout.trim(), 'unit|UTC|')
    const lint = exec(root, ['--kind', 'lint', '--command', PRINT])
    assert.equal(lint.stdout.trim(), '||')
    assert.equal(lint.stderr, '')

    const lines = readFileSync(join(root, '.claude/ship/verify-timings.jsonl'), 'utf8').trim().split('\n').map(l => JSON.parse(l))
    assert.deepEqual(lines.map(l => l.env), [['IL_MODE', 'IL_ZONE'], ['IL_MODE'], ['IL_MODE', 'IL_ZONE'], undefined])
  })
})

test('verify exec: the shell keeps a value the profile only names, and an unreadable profile is said', () => {
  const root = scratch()
  within(root, () => {
    const r = exec(root, ['--kind', 'unit', '--command', PRINT], { ...clean(), IL_KEY: 'from the shell', IL_ZONE: 'local' })
    assert.equal(r.stdout.trim(), 'unit|UTC|from the shell')
    assert.doesNotMatch(r.stderr, /NOT SET/)
  })
  const broken = scratch('{ not json')
  within(broken, () => {
    const r = exec(broken, ['--kind', 'unit', '--command', 'node -e "process.exit(3)"'])
    assert.equal(r.status, 3, 'the command still runs and its code still stands')
    assert.match(r.stderr, /TEST ENV NOT APPLIED: the test profile .*profile\.json could not be read/)
  })
})

test('every briefing that names a unit or e2e command runs it through verify exec with its kind', () => {
  const plan = planVerification(PROFILE, { e2e: true })
  const brief = assembleVerifyPrompt({ change: 'demo', context: 'final', steps: plan.steps })
  for (const kind of ['unit', 'coverage', 'e2e']) assert.match(brief, new RegExp(`^  interlock verify exec --kind ${kind} `, 'm'))
  const proof = assembleRedProofPrompt({
    change: 'demo', wave: 1, index: 1, cwd: '.', recordPath: '/r.jsonl', commands: [{ path: 'a.test.mjs', command: 'node a.test.mjs' }]
  })
  assert.match(proof, /^  interlock verify exec --kind unit /m)
})

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}

test('verify probe and the merge-base coverage run start their commands under unit.env', async () => {
  const root = scratch(null)
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', env: GIT_ENV }).trim()
  const NEEDS_ENV = "process.exit(process.env.IL_MODE === 'unit' ? 0 : 1)\n"
  try {
    git('init', '-q', '-b', 'main')
    writeFileSync(join(root, 'control.test.mjs'), NEEDS_ENV)
    writeFileSync(
      join(root, 'cover.mjs'),
      "import { writeFileSync } from 'node:fs'\n" +
        "if (process.env.IL_MODE !== 'unit') process.exit(1)\n" +
        "writeFileSync('lcov.info', 'SF:control.test.mjs\\nDA:1,1\\nend_of_record\\n')\n"
    )
    git('add', '-A')
    git('commit', '-qm', 'base')
    git('checkout', '-qb', 'feature')
    writeFileSync(join(root, 'new.test.mjs'), 'process.exit(1)\n')
    git('add', '-A')
    git('commit', '-qm', 'change')

    const probe = await probeStart({ root, change: 'demo', base: 'main', profile: PROFILE })
    assert.deepEqual(probe.control, { path: 'control.test.mjs', exitCode: 0 }, probe.reason)
    assert.equal(probe.state, 'red shown')

    const seen = []
    const figures = computeBaselineAt(
      root,
      'main',
      { unit: PROFILE.unit, coverage: { command: 'node cover.mjs', report_path: 'lcov.info' } },
      {
        gitText: (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV }),
        realOr: p => p,
        readLcovFigures: text => (seen.push(text), { totals: { totalPct: 100 } })
      }
    )
    assert.equal(figures.totalPct, 100)
    assert.equal(seen.length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
