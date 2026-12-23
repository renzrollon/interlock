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
import { baselineEnv, computeBaselineAt, usableBaseline } from '../../lib/coverage-base.mjs'
import { assembleRedProofPrompt } from '../../lib/prompts/red-proof.mjs'
import { assembleVerifyPrompt } from '../../lib/prompts/verify.mjs'
import { RUN_JUDGE_BANNER_PREFIXES, beforeJudge, readMeasured } from '../../lib/run-judge.mjs'
import { TEST_ENV_BANNER_PREFIXES, testEnv, testEnvLines } from '../../lib/test-env.mjs'
import { validateBaseline } from '../../lib/coverage.mjs'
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

// Nothing this module prints or records may hold it: a value, or what may be one.
const SECRET = 'sentinel-5f2c'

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
  const applied = testEnv({ unit: { env } }, 'unit', present)
  assert.deepEqual(applied.set, { A: 'x', N: '4', B: 'false' })
  assert.deepEqual(applied.missing, ['REF', 'GONE'])
})

test('testEnv: a value that holds a reference anywhere is not a value, and nothing is expanded', () => {
  const references = [
    './node_modules/.bin:$PATH', '${HOME}/bin', 'a-${B:-c}', '${{ secrets.DB }}', 'x-${{ secrets.DB }}-y', '{{ .Values.db }}',
    'postgres://{{db}}/x', '[[DB]]', '[[ secrets.db ]]', '<your key>'
  ]
  for (const value of references) {
    const present = testEnv({ unit: { env: { V: value } } }, 'unit', { V: 'the shell\'s' })
    assert.deepEqual([present.set, present.missing], [{}, []], value)
    assert.deepEqual(testEnv({ unit: { env: { V: value } } }, 'unit', {}).missing, ['V'], value)
  }
  // `$$` is one literal dollar, so a value that needs a `$` before a letter can be written.
  for (const [value, set] of [['pa$$word', 'pa$word'], ['$$2b$$10$$N9qo', '$2b$10$N9qo'], ['$$$$', '$$']])
    assert.deepEqual(testEnv({ unit: { env: { V: value } } }, 'unit', {}).set, { V: set }, value)
  assert.deepEqual(testEnv({ unit: { env: { V: '$$$HOME' } } }, 'unit', {}).missing, ['V'], 'a dollar, then a reference')
  for (const value of ['ends$', '^a$|b', 'cost $5', '[[1,2],[3]]', '{"a":{"b":{}}}', 'a < b > c', 'your-api-key']) {
    assert.deepEqual(testEnv({ unit: { env: { V: value } } }, 'unit', {}).set, { V: value }, value)
  }
})

test('testEnv: a written value that replaced a different shell value is named, by name only', () => {
  const env = { SAME: '1', OTHER: SECRET, NEW: 'n' }
  const applied = testEnv({ unit: { env } }, 'unit', { SAME: '1', OTHER: 'the shell\'s' })
  assert.deepEqual(applied.replaced, ['OTHER'])
  const text = testEnvLines(applied).join('\n')
  assert.match(text, /replaced a different one .*: OTHER$/m)
  assert.doesNotMatch(text, new RegExp(SECRET))
})

test('testEnv: an env that is not a map, and a name that is not one, are said without printing what may be a value', () => {
  for (const [env, shape] of [[[`KEY=${SECRET}`], 'a list'], [`KEY=${SECRET}`, 'a string'], [true, 'a boolean'], [7, 'a number']]) {
    const applied = testEnv({ unit: { env } }, 'unit', {})
    assert.deepEqual(applied.set, {})
    assert.equal(applied.notApplied.length, 1)
    assert.match(applied.notApplied[0], new RegExp(`^unit\\.env is ${shape}`))
    assert.doesNotMatch(testEnvLines(applied).join('\n'), new RegExp(SECRET))
  }
  const applied = testEnv({ e2e: { env: { 'MY-VAR': '1', [`KEY=${SECRET}`]: '', [SECRET]: 'x', OK: 'y' } } }, 'e2e', {})
  assert.deepEqual(applied.set, { OK: 'y' }, 'the good names still apply')
  assert.match(applied.notApplied[0], /^e2e\.env .*MY-VAR.* 2 more/)
  assert.doesNotMatch(applied.notApplied[0], new RegExp(`${SECRET}|KEY=`))
  for (const env of [undefined, null, {}]) assert.deepEqual(testEnv({ unit: { env } }, 'unit', {}).notApplied, [])
})

test('testEnv: a kind with no test environment, and a profile of any shape, set nothing', () => {
  for (const kind of ['typecheck', 'lint', 'build', 'constructor']) {
    assert.deepEqual(testEnv(PROFILE, kind, {}), { set: {}, missing: [], replaced: [], notApplied: [] }, kind)
  }
  for (const profile of [null, undefined, [], { unit: null }, { unit: {} }]) {
    assert.deepEqual(testEnv(profile, 'unit', {}), { set: {}, missing: [], replaced: [], notApplied: [] })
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

test('verify exec: a profile that does not parse is said with a fixed reason, and never quoted', () => {
  const root = scratch(`{ "unit": { "env": { "DB": "${SECRET}" x`)
  within(root, () => {
    const r = exec(root, ['--kind', 'unit', '--command', 'node -e 0'])
    assert.equal(r.status, 0)
    assert.match(r.stderr, /TEST ENV NOT APPLIED: the test profile .*profile\.json could not be read \(it is not valid JSON\)/)
    assert.doesNotMatch(r.stderr, new RegExp(SECRET.slice(0, 8)))
    const lint = exec(root, ['--kind', 'lint', '--command', 'node -e 0'])
    assert.equal(lint.stderr, '', 'a kind with no test environment has none to lose')
  })
  const list = scratch('[]')
  within(list, () => assert.match(exec(list, ['--kind', 'unit', '--command', 'node -e 0']).stderr, /TEST ENV NOT APPLIED: .*it does not hold a JSON object/))
})

test('verify exec: what was missing or not applied is on the record line, and run judge raises both as banners', () => {
  const env = { IL_MODE: SECRET, IL_KEY: '<your key>', 'MY-VAR': SECRET, IL_ZONE: 'UTC' }
  const root = scratch({ unit: { command: 'node -e 0', env } })
  within(root, () => {
    const r = exec(root, ['--kind', 'unit', '--command', 'node -e 0', '--record', 'exec.jsonl'], { ...clean(), IL_ZONE: 'local' })
    assert.equal(r.status, 0, r.stderr)
    assert.match(r.stderr, /TEST ENV NOT SET: IL_KEY/)
    assert.match(r.stderr, /TEST ENV NOT APPLIED: unit\.env .*MY-VAR/)
    assert.match(r.stderr, /: IL_ZONE$/m)
    const at = join(root, '.claude/ship/verify-timings.jsonl')
    const written = readFileSync(at, 'utf8')
    assert.equal(readFileSync(join(root, 'exec.jsonl'), 'utf8'), written)
    const [line] = readMeasured(at).lines
    assert.deepEqual(line.env, ['IL_MODE', 'IL_ZONE'])
    assert.deepEqual(line.envMissing, ['IL_KEY'])
    assert.equal(line.envNotApplied.length, 1)

    const judged = at_ => beforeJudge({
      context: 'final',
      plan: { steps: [{ kind: 'unit', command: 'node -e 0' }], plannedAt: at_ },
      reported: [{ kind: 'unit', exitCode: 0 }],
      measured: readMeasured(at),
      manifest: {},
      state: null
    }).banners
    const banners = judged('2026-01-01T00:00:00.000Z')
    assert.equal(banners.length, 2, banners.join('\n'))
    assert.match(banners[0], /^TEST ENV NOT SET: final check: unit ran without IL_KEY\b/)
    assert.match(banners[1], /^TEST ENV NOT APPLIED: final check: unit \(unit\.env .*MY-VAR/)
    assert.doesNotMatch(r.stderr + written + banners.join(), new RegExp(SECRET))
    assert.ok(!judged('2999-01-01T00:00:00.000Z').some(b => b.startsWith('TEST ENV')), 'a line older than the plan is another check\'s')
  })
})

test('the words of the two stderr lines are the banners run judge raises', () => {
  assert.deepEqual(TEST_ENV_BANNER_PREFIXES, ['TEST ENV NOT SET:', 'TEST ENV NOT APPLIED:'])
  for (const prefix of TEST_ENV_BANNER_PREFIXES) assert.ok(RUN_JUDGE_BANNER_PREFIXES.includes(prefix), prefix)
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

test('verify probe and the merge-base coverage run start their commands under unit.env, and say what was missing', async () => {
  const root = scratch(null)
  const said = []
  const warn = l => said.push(l)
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

    const probe = await probeStart({ root, change: 'demo', base: 'main', profile: PROFILE, warn })
    assert.deepEqual(probe.control, { path: 'control.test.mjs', exitCode: 0 }, probe.reason)
    assert.equal(probe.state, 'red shown')
    assert.deepEqual(probe.testEnv, { missing: ['IL_KEY'], notApplied: [] })
    assert.match(said.join('\n'), /TEST ENV NOT SET: IL_KEY/)

    // A control that fails for want of a variable has its reason beside it, not a bare exit code.
    const unset = { unit: { ...PROFILE.unit, env: { IL_MODE: '${{ vars.MODE }}', IL_ZONE: SECRET } } }
    const blocked = await probeStart({ root, change: 'demo', base: 'main', profile: unset, warn })
    assert.equal(blocked.state, 'could not run')
    assert.match(blocked.reason, /control\.test\.mjs exited 1 .*\(TEST ENV NOT SET: IL_MODE\)/)
    const plain = await probeStart({ root, change: 'demo', base: 'main', profile: { unit: { ...PROFILE.unit, env: {} } }, warn })
    assert.equal('testEnv' in plain, false)
    assert.doesNotMatch(plain.reason, /TEST ENV/)
    said.length = 0

    const seen = []
    const figures = computeBaselineAt(
      root,
      'main',
      { unit: PROFILE.unit, coverage: { command: 'node cover.mjs', report_path: 'lcov.info' } },
      {
        gitText: (cwd, args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: GIT_ENV }),
        realOr: p => p,
        warn,
        readLcovFigures: text => (seen.push(text), { totals: { totalPct: 100 } })
      }
    )
    assert.equal(figures.totalPct, 100)
    assert.equal(seen.length, 1)
    assert.match(said.join('\n'), /TEST ENV NOT SET: IL_KEY/)
    assert.deepEqual(validateBaseline(figures), { ok: true, problems: [] }, 'what it returns is the record that is written')
    assert.equal(figures.ref, 'main')
    assert.deepEqual({ unitEnv: figures.unitEnv }, baselineEnv({ unit: PROFILE.unit }))
    assert.doesNotMatch(JSON.stringify([probe, blocked, figures, said]), new RegExp(`${SECRET}|UTC`))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// --- a baseline is compared only with a head measured under the same unit.env ------

const under = env => ({ unit: { command: 'x', ...(env === undefined ? {} : { env }) } })

test('baselineEnv: a digest of the values unit.env sets, nothing without one, and unknown without a profile', () => {
  const { unitEnv } = baselineEnv(under({ CI: '1', TZ: SECRET }))
  assert.match(unitEnv, /^[0-9a-f]{64}$/)
  assert.equal(baselineEnv(under({ TZ: SECRET, CI: 1 })).unitEnv, unitEnv, 'neither the order nor the JSON type is a change')
  assert.notEqual(baselineEnv(under({ CI: '1', TZ: 'UTC' })).unitEnv, unitEnv)
  assert.notEqual(baselineEnv(under({ CI: '1' })).unitEnv, unitEnv)
  for (const env of [undefined, {}, { KEY: '<yours>' }]) assert.deepEqual(baselineEnv(under(env)), {})
  assert.deepEqual(baselineEnv(null), { unitEnv: 'unknown' })
})

test('usableBaseline: a baseline measured under another unit.env is dropped and said, any other is kept', () => {
  const at = { sha: 'a'.repeat(40), totalPct: 50 }
  const withEnv = under({ CI: '1' })
  const read = (baseline, profile) => {
    const said = []
    return { used: usableBaseline(baseline, profile, l => said.push(l)), said }
  }
  const same = { ...at, ...baselineEnv(withEnv) }
  assert.deepEqual(read(same, withEnv), { used: same, said: [] })
  assert.deepEqual(read(at, under({})), { used: at, said: [] })
  assert.deepEqual(read(null, withEnv), { used: null, said: [] })
  for (const [baseline, profile] of [[at, withEnv], [same, under({})], [same, under({ CI: '2' })]]) {
    const { used, said } = read(baseline, profile)
    assert.equal(used, null)
    assert.match(said.join(), /coverage baseline at aaaaaaa .*unit\.env.*--compute-base/)
  }
  // Recorded where there was no profile to ask, as the default-branch job does: used, with the doubt said.
  const unknown = { ...at, unitEnv: 'unknown' }
  assert.equal(read(unknown, withEnv).used, unknown)
  assert.match(read(unknown, withEnv).said.join(), /not known/)
  assert.deepEqual(read(unknown, under({})).said, [])
})

test('verify coverage: a baseline taken without unit.env is not compared with a head measured under it', () => {
  const root = scratch(null)
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', env: GIT_ENV }).trim()
  const cli = (...args) => spawnSync(process.execPath, [CLI, 'verify', ...args, '--json'], { cwd: root, encoding: 'utf8', env: { ...clean(), ...GIT_ENV } })
  const profile = env =>
    writeFileSync(join(root, '.claude/testing/profile.json'), JSON.stringify({
      unit: { command: 'x', env },
      coverage: { enabled: true, command: 'node cover.mjs', report_path: 'lcov.info', format: 'lcov' }
    }))
  try {
    mkdirSync(join(root, '.claude/testing'), { recursive: true })
    git('init', '-q', '-b', 'main')
    writeFileSync(join(root, 'lib.mjs'), 'a\nb\n')
    writeFileSync(join(root, 'cover.mjs'), "import { writeFileSync } from 'node:fs'\nwriteFileSync('lcov.info', `SF:lib.mjs\\nDA:1,1\\nDA:2,${process.env.IL_MODE ? 1 : 0}\\nend_of_record\\n`)\n")
    git('add', '-A')
    git('commit', '-qm', 'base')
    writeFileSync(join(root, 'lcov.info'), 'SF:lib.mjs\nDA:1,1\nDA:2,1\nend_of_record\n')

    profile({})
    assert.equal(JSON.parse(cli('coverage', '--base', 'main', '--compute-base').stdout).baseTotalPct, 50)
    profile({ IL_MODE: SECRET })
    const stale = cli('coverage', '--base', 'main')
    assert.equal(stale.status, 0, stale.stderr)
    assert.equal(JSON.parse(stale.stdout).baseTotalPct, null)
    assert.match(stale.stderr, /unit\.env/)
    const again = cli('coverage', '--base', 'main', '--compute-base')
    assert.equal(JSON.parse(again.stdout).baseTotalPct, 100, again.stderr)
    assert.equal(JSON.parse(cli('coverage', '--base', 'main').stdout).baseTotalPct, 100, 'the new baseline is used as it stands')

    const recorded = cli('baseline')
    assert.equal(recorded.status, 0, recorded.stderr)
    assert.equal(JSON.parse(cli('coverage', '--base', 'main').stdout).baseTotalPct, 100, 'and so is one taken from a report')
    const file = readFileSync(join(root, '.claude/testing/coverage-baseline.json'), 'utf8')
    assert.doesNotMatch(file + stale.stderr + again.stderr + recorded.stdout, new RegExp(SECRET))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
