// The signing probe. No test here reads the developer's own signing setup: every git call is
// given an empty global configuration, and every signer is a stub script the test wrote.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { SIGNING_BANNER_PREFIXES, probeSigning, signingStart } from '../../lib/commit-signing.mjs'
import { LIMITS } from '../../lib/limits.mjs'

const SIGNS = `cat >/dev/null
printf '\\n[GNUPG:] SIG_CREATED D 1 8 00 1 ABCD\\n' >&2
printf -- '-----BEGIN PGP SIGNATURE-----\\nstub\\n-----END PGP SIGNATURE-----\\n'`
const REFUSES = `cat >/dev/null
echo 'stub signer: the key is locked' >&2
exit 2`
const SLEEPS = 'sleep 3'

const ENV = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')))
Object.assign(ENV, { GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' })

const TMPDIR = process.env.TMPDIR

// A repository with one commit, and a temporary directory of its own, so that what the
// probe leaves behind there can be seen.
function scratch(t, { signer = SIGNS, sign = 'true' } = {}) {
  const base = mkdtempSync(join(tmpdir(), 'signing-test-'))
  t.after(() => {
    if (TMPDIR === undefined) delete process.env.TMPDIR
    else process.env.TMPDIR = TMPDIR
    rmSync(base, { recursive: true, force: true })
  })
  const root = join(base, 'repo')
  const temp = join(base, 'tmp')
  mkdirSync(root)
  mkdirSync(temp)
  process.env.TMPDIR = temp
  const git = (...args) => execFileSync('git', args, { cwd: root, env: ENV, encoding: 'utf8' })
  git('init', '-q')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'commit.gpgsign', 'false')
  git('commit', '-q', '--allow-empty', '-m', 'first')
  const started = join(base, 'signer-started')
  const program = join(base, 'signer.sh')
  writeFileSync(program, `#!/bin/sh\n: > '${started}'\n${signer}\n`)
  chmodSync(program, 0o755)
  git('config', 'gpg.format', 'openpgp')
  git('config', 'gpg.program', program)
  if (sign === null) git('config', '--unset', 'commit.gpgsign')
  else git('config', 'commit.gpgsign', sign)
  const holds = () => [readdirSync(join(root, '.git', 'objects'), { recursive: true }).sort(), git('for-each-ref')]
  return { base, root, temp, started: () => existsSync(started), git, holds }
}

test('Probe, happy path — a repository that does not sign reads `not required`', t => {
  for (const sign of [null, 'false']) {
    const repo = scratch(t, { sign })
    assert.equal(probeSigning(repo.root, { env: ENV }).answer, 'not required')
    assert.equal(repo.started(), false)
  }
})

test('Probe, happy path — a signer that signs reads `can sign` and leaves the repository as it was', t => {
  const repo = scratch(t)
  const before = repo.holds()
  assert.deepEqual(probeSigning(repo.root, { env: ENV }), { answer: 'can sign', detail: '' })
  assert.equal(repo.started(), true)
  assert.deepEqual(repo.holds(), before)
  assert.deepEqual(readdirSync(repo.temp), [])
})

test('Probe, failure — a signer that refuses reads `cannot sign` with git\'s message', t => {
  const repo = scratch(t, { signer: REFUSES })
  const { answer, detail } = probeSigning(repo.root, { env: ENV })
  assert.equal(answer, 'cannot sign')
  assert.match(detail, /failed to sign.*the key is locked/)
  assert.doesNotMatch(detail, /\n/)
  assert.deepEqual(readdirSync(repo.temp), [])

  const long = scratch(t, { signer: `cat >/dev/null\nprintf '%0900d\\n' 0 >&2\nexit 2` })
  assert.equal(probeSigning(long.root, { env: ENV }).detail.length, LIMITS.commitReasonChars)
})

test('Probe, failure — a refusal that is not the signer\'s reads `cannot sign` too', t => {
  const repo = scratch(t)
  const run = (args, options) => args[0] === 'commit-tree'
    ? { status: 128, stdout: '', stderr: 'Author identity unknown\n' }
    : spawnSync('git', args, { ...options, encoding: 'utf8' })
  assert.deepEqual(probeSigning(repo.root, { env: ENV, run }), { answer: 'cannot sign', detail: 'Author identity unknown' })
  assert.deepEqual(readdirSync(repo.temp), [])
})

test('Probe, edge case — a signer that does not answer in time reads `not established`', t => {
  const repo = scratch(t, { signer: SLEEPS })
  const from = Date.now()
  const { answer, detail } = probeSigning(repo.root, { env: ENV, timeoutMs: 300 })
  assert.equal(answer, 'not established')
  assert.match(detail, /signer did not answer/)
  assert.ok(Date.now() - from < 2500, 'the probe waited for the signer')
  assert.deepEqual(readdirSync(repo.temp), [])
})

test('Probe, edge case — a directory that is not a repository reads `not established`', t => {
  const dir = mkdtempSync(join(tmpdir(), 'signing-bare-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const outside = probeSigning(dir, { env: { ...ENV, GIT_CEILING_DIRECTORIES: tmpdir() } })
  assert.equal(outside.answer, 'not established')
  assert.match(outside.detail, /not a git repository/)

  const noGit = probeSigning(dir, { env: ENV, run: () => ({ status: null, error: new Error('spawnSync git ENOENT') }) })
  assert.equal(noGit.answer, 'not established')
  assert.match(noGit.detail, /ENOENT/)
})

test('Probe, edge case — a git call that fails before git is asked for the signed commit reads `not established`', t => {
  const repo = scratch(t)
  repo.git('config', 'commit.gpgsign', 'banana')
  const { answer, detail } = probeSigning(repo.root, { env: ENV })
  assert.equal(answer, 'not established')
  assert.match(detail, /banana/)
  assert.doesNotMatch(detail, /\n/)
  assert.ok(detail.length <= LIMITS.commitReasonChars)
  assert.equal(repo.started(), false)
})

test('Probe, edge case — a setting in the environment is read as git reads it', t => {
  const repo = scratch(t, { sign: null })
  const global = join(repo.base, 'global.gitconfig')
  writeFileSync(global, '[commit]\n\tgpgsign = true\n')
  const env = { ...ENV, GIT_CONFIG_GLOBAL: global }
  assert.equal(probeSigning(repo.root, { env }).answer, 'can sign')

  const off = { ...env, GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false' }
  assert.equal(probeSigning(repo.root, { env: off }).answer, 'not required')
})

test('signingStart halts on `cannot sign`, speaks `not established`, and is silent otherwise', () => {
  const start = (answer, flags = {}) =>
    signingStart({ root: '/r', deps: { probeSigning: () => ({ answer, detail: 'why' }) } }, { flags })

  const halted = start('cannot sign')
  assert.ok(halted.halt.startsWith('CANNOT SIGN: why'))
  assert.match(halted.halt, /start again.*--no-commit/)
  assert.deepEqual(halted.banners, [])
  assert.deepEqual(start('not established'), { halt: null, banners: ['SIGNING NOT PROBED: why'] })
  assert.deepEqual(start('can sign'), { halt: null, banners: [] })
  assert.deepEqual(start('not required'), { halt: null, banners: [] })
  assert.deepEqual([...SIGNING_BANNER_PREFIXES], ['CANNOT SIGN:', 'SIGNING NOT PROBED:'])
})

test('signingStart makes no probe for a run that makes no commit', () => {
  const deps = { probeSigning: () => assert.fail('a run that makes no commit was probed') }
  for (const flags of [{ noCommit: true }, { applyOnly: true }]) {
    assert.deepEqual(signingStart({ root: '/r', deps }, { flags }), { halt: null, banners: [] })
  }
})
