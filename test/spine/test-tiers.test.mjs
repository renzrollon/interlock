// Which tests run when. `npm test` is the lean tier and `npm run test:full` is
// every file; a push to a pull request gets the first, and main, a release and a
// CI run started by hand get the second.
//
// This file must stay lean: if CI ever went back to the lean command everywhere,
// a pin in a full-only file would never run to say so.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { FULL_ONLY, capsJobs, collectTests, fullOnlyFor, selectTier } from '../../scripts/test-tiers.mjs'
import { parseArgs, runTier } from '../../scripts/test.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = path => readFileSync(join(ROOT, path), 'utf8')

const PASS = "import { test } from 'node:test'\ntest('a', () => {})\n"
const FAIL = "import { test } from 'node:test'\ntest('a', () => { throw new Error('no') })\n"

function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'interlock-test-tiers-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  mkdirSync(join(root, 'test'), { recursive: true })
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

function run(options) {
  const lines = []
  const code = runTier({ stdio: 'ignore', log: line => lines.push(line), ...options })
  return { code, out: lines.join('\n') }
}

// --- the list ---------------------------------------------------------------

test('the lean tier and the full-only list are every test file, share none, and list no path twice', () => {
  const all = collectTests(ROOT)
  const { run: lean, left } = selectTier(all, 'lean')
  assert.deepEqual([...lean, ...left].sort(), all)
  assert.deepEqual([...new Set(FULL_ONLY)].sort(), [...left].sort(), 'FULL_ONLY names a file that is not there, or names one twice')
  assert.equal(new Set(FULL_ONLY).size, FULL_ONLY.length)
  assert.ok(FULL_ONLY.every(f => existsSync(join(ROOT, f))))
  assert.deepEqual(selectTier(all, 'full'), { run: all, left: [] })
})

test('the pins this repository leans on most, and this file, are lean', () => {
  const { run: lean } = selectTier(collectTests(ROOT), 'lean')
  for (const file of ['test/skills.test.mjs', 'test/retired-names.test.mjs', 'test/spine/mod-pins.test.mjs', 'test/spine/package.test.mjs', 'test/spine/verify.test.mjs', 'test/spine/test-gate.test.mjs', 'test/spine/root-isolation.test.mjs', 'test/spine/test-tiers.test.mjs']) {
    assert.ok(lean.includes(file), `${file} must run on every npm test`)
  }
})

test('a changed path names the full-only test it would have needed', () => {
  const named = paths => fullOnlyFor(paths).map(n => n.test)
  assert.deepEqual(named(['lib/run.mjs']), ['test/spine/run.test.mjs'])
  assert.deepEqual(named(['test/spine/doctor.test.mjs']), ['test/spine/doctor.test.mjs'])
  assert.deepEqual(named(['cli/interlock']), ['test/spine/cli.test.mjs'])
  assert.deepEqual(named(['hooks/guard-commit.mjs']), ['test/hooks.test.mjs'])
  assert.deepEqual(named(['workflows/ship.js']), ['test/workflows.test.mjs'])
  assert.deepEqual(named(['.github/workflows/ci.yml']), ['test/spine/github-workflows.test.mjs'])
  assert.deepEqual(named(['docs/run.md', 'lib/limits.mjs', 'test/fixtures/run.mjs']), [])
  assert.deepEqual(fullOnlyFor(['lib/run.mjs']), [{ test: 'test/spine/run.test.mjs', because: 'lib/run.mjs' }])
})

// --- the runner -------------------------------------------------------------

test('lean runs all but the listed files, full runs all, and each says which tier it was', t => {
  // The listed file fails, so the exit code shows whether it ran.
  const root = tree(t, { 'test/a.test.mjs': PASS, 'test/deep/heavy.test.mjs': FAIL, 'test/mod/x.test.ts': 'not javascript' })
  const fullOnly = ['test/deep/heavy.test.mjs']

  const lean = run({ root, tier: 'lean', fullOnly })
  assert.equal(lean.code, 0, lean.out)
  assert.match(lean.out, /^TEST TIER: lean\. 1 of 2 files ran in [\d.]+ s\. 1 full-only files did not: npm run test:full/m)

  const full = run({ root, tier: 'full', fullOnly })
  assert.equal(full.code, 1, 'a failing file must fail the run')
  assert.match(full.out, /^TEST TIER: full\. 2 of 2 files ran in [\d.]+ s\.$/m)
})

test('an empty list is refused and starts nothing', t => {
  // `node --test` with no file would find and run this stray one.
  const root = tree(t, { 'stray.test.mjs': "import { writeFileSync } from 'node:fs'\nwriteFileSync('ran', '')\n" })
  const { code, out } = run({ root, tier: 'full' })
  assert.equal(code, 1)
  assert.match(out, /^NO TEST FILES: /m)
  assert.ok(!existsSync(join(root, 'ran')))
})

test('a lean run names the full-only test of an uncommitted and of a committed change', t => {
  const root = tree(t, { 'test/a.test.mjs': PASS, 'test/run.test.mjs': PASS, 'test/doctor.test.mjs': PASS, 'lib/run.mjs': '', 'lib/doctor.mjs': '' })
  const git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-c', 'commit.gpgsign=false', ...args], { cwd: root, stdio: 'pipe' })
  const fullOnly = ['test/doctor.test.mjs', 'test/run.test.mjs']
  git('init', '-q')
  git('add', '.')
  git('commit', '-qm', 'base')

  const alone = run({ root, tier: 'lean', fullOnly })
  assert.equal(alone.code, 0, alone.out)
  assert.match(alone.out, /^CHANGED-FILE CHECK NOT RUN: .*origin\/main/m, 'a checkout without origin/main must say so')

  git('update-ref', 'refs/remotes/origin/main', 'HEAD')
  assert.doesNotMatch(run({ root, tier: 'lean', fullOnly }).out, /NOT RUN/)

  writeFileSync(join(root, 'lib/run.mjs'), '// committed\n')
  git('commit', '-qam', 'ahead')
  writeFileSync(join(root, 'lib/doctor.mjs'), '// not committed\n')
  const { code, out } = run({ root, tier: 'lean', fullOnly })
  assert.equal(code, 0, 'the line informs, it does not fail the run')
  assert.match(out, /^FULL-ONLY TEST NOT RUN: test\/run\.test\.mjs \(lib\/run\.mjs changed\)\. Run: node --test test\/run\.test\.mjs$/m)
  assert.match(out, /^FULL-ONLY TEST NOT RUN: test\/doctor\.test\.mjs /m)
})

test('a Node without --test-concurrency runs uncapped and says so', t => {
  for (const [version, caps] of [['v18.18.2', false], ['v18.19.0', true], ['v20.9.0', false], ['v20.10.0', true], ['v22.0.0', true]]) {
    assert.equal(capsJobs(version), caps, version)
  }
  const root = tree(t, { 'test/a.test.mjs': PASS })
  const old = run({ root, tier: 'lean', version: 'v18.0.0' })
  assert.equal(old.code, 0, old.out)
  assert.match(old.out, /^TEST JOBS NOT CAPPED: Node v18\.0\.0/m)
  assert.doesNotMatch(run({ root, tier: 'full', version: 'v18.0.0' }).out, /NOT CAPPED/, 'full asks for no cap unless --jobs is given')
})

test('the runner refuses an argument it does not know', () => {
  assert.deepEqual(parseArgs(['full', '--jobs', '4']), { tier: 'full', jobs: 4, files: [] })
  assert.deepEqual(parseArgs(['times', 'test/a.test.mjs']), { tier: 'times', jobs: undefined, files: ['test/a.test.mjs'] })
  for (const argv of [[], ['fast'], ['lean', 'test/a.test.mjs'], ['full', '--job', '4'], ['full', '--jobs'], ['full', '--jobs', '0']]) {
    assert.equal(parseArgs(argv), null, argv.join(' '))
  }
})

// --- who runs which ---------------------------------------------------------

test('npm test is lean, test:full is full, and the test profile names npm test', () => {
  const { scripts } = JSON.parse(read('package.json'))
  assert.equal(scripts.test, 'node scripts/test.mjs lean')
  assert.equal(scripts['test:full'], 'node scripts/test.mjs full')
  assert.equal(JSON.parse(read('.claude/testing/profile.json')).unit.command, 'npm test')
  const instructions = read('.claude/CLAUDE.md')
  assert.ok(instructions.includes('`npm test`') && instructions.includes('`npm run test:full`'))
})

test('ci.yml runs lean on a pull request and the full suite on main and when started by hand', () => {
  const ci = read('.github/workflows/ci.yml').replace(/^\s*#.*$/gm, '')
  const triggers = /^on:\n((?:[ \t]+.*\n|\n)+)/m.exec(ci)?.[1] ?? ''
  assert.match(triggers, /^ {2}push:\n {4}branches: \[main\]\n/m)
  assert.match(triggers, /^ {2}pull_request:\s*$/m)
  assert.match(triggers, /^ {2}workflow_dispatch:\s*$/m, 'the full suite must be startable by hand on a branch')
  // Only a pull request is lean, so an event nobody thought of gets every test.
  const command = "run: ${{ github.event_name == 'pull_request' && 'npm test' || 'npm run test:full' }}"
  for (const job of ['test', 'test-release-npm']) {
    const body = new RegExp(`^ {2}${job}:\\n((?: {4}.*\\n|\\n)+)`, 'm').exec(ci)?.[1] ?? ''
    assert.ok(body.includes(command), `the ${job} job must pick its tier by event`)
  }
  assert.equal(ci.match(/\bnpm (?:run )?test\b/g).length, 4, 'a job runs a tier outside the two that pick it by event')
})
