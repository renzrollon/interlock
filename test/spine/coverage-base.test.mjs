// carry-run-evidence-to-the-merge, task 1.7: `computeBaselineAt` moves out of
// the entry file into lib/coverage-base.mjs, unchanged. Red until 2.4 moves it;
// the behaviour guard holds before and after, through the CLI that calls it.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const BIN = join(HERE, '..', '..', 'cli', 'interlock')

let dir
before(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), 'interlock-coverage-base-')))
})
after(() => rmSync(dir, { recursive: true, force: true }))

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}
const git = (root, ...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8', env: GIT_ENV })

function covRepo(sub, covScript) {
  const root = join(dir, sub)
  mkdirSync(join(root, '.claude', 'testing'), { recursive: true })
  mkdirSync(join(root, 'coverage'), { recursive: true })
  writeFileSync(join(root, 'lib.mjs'), 'a1\na2\n')
  writeFileSync(join(root, 'cov.mjs'), covScript)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'base')
  const base = git(root, 'rev-parse', 'HEAD').stdout.trim()
  writeFileSync(join(root, 'lib.mjs'), 'a1\na2\na3\na4\n')
  git(root, 'commit', '-q', '-am', 'head')
  writeFileSync(
    join(root, '.claude', 'testing', 'profile.json'),
    JSON.stringify({
      version: 1,
      unit: { command: 'npm test', cwd: '.' },
      coverage: { enabled: true, command: 'node cov.mjs', report_path: 'coverage/lcov.info', format: 'lcov' }
    })
  )
  // The head's own report, which the verb reads for the head figures.
  writeFileSync(join(root, 'coverage', 'lcov.info'), 'SF:lib.mjs\nDA:1,1\nDA:2,1\nDA:3,1\nDA:4,0\nend_of_record\n')
  return { root, base }
}

const COV_OK =
  "import { mkdirSync, writeFileSync } from 'node:fs'\n" +
  "mkdirSync('coverage', { recursive: true })\n" +
  "writeFileSync('coverage/lcov.info', 'SF:lib.mjs\\nDA:1,1\\nDA:2,0\\nend_of_record\\n')\n"
const COV_FAIL = 'process.exit(3)\n'

const worktrees = root => git(root, 'worktree', 'list').stdout.trim().split('\n').length

test('coverage base — lib/coverage-base.mjs exports computeBaselineAt', async () => {
  const mod = await import('../../lib/coverage-base.mjs').catch(() => ({}))
  assert.equal(typeof mod.computeBaselineAt, 'function')
})

test('coverage base — cli/interlock no longer holds a function of that name', () => {
  const source = readFileSync(BIN, 'utf8')
  assert.ok(!/function\s+computeBaselineAt\b/.test(source), 'the function body moved out of the entry file')
})

test('coverage base — (guard) the merge base is measured and its worktree removed on success', () => {
  const { root, base } = covRepo('ok', COV_OK)
  const r = spawnSync(process.execPath, [BIN, 'verify', 'coverage', '--base', base, '--compute-base', '--root', root, '--json'], {
    cwd: dir,
    encoding: 'utf8',
    env: GIT_ENV
  })
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.baseSha, base)
  assert.equal(out.baseTotalPct, 50)
  assert.equal(worktrees(root), 1, git(root, 'worktree', 'list').stdout)
})

test('coverage base — (guard) a failing command exits 1, names its status, and removes its worktree', () => {
  const { root, base } = covRepo('fail', COV_FAIL)
  const r = spawnSync(process.execPath, [BIN, 'verify', 'coverage', '--base', base, '--compute-base', '--root', root, '--json'], {
    cwd: dir,
    encoding: 'utf8',
    env: GIT_ENV
  })
  assert.equal(r.status, 1, r.stderr)
  assert.match(r.stderr, /status 3/)
  assert.equal(worktrees(root), 1, git(root, 'worktree', 'list').stdout)
})
