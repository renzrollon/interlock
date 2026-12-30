// What a step of the settle tester is given of the environment, and which values of the machine no
// published text may hold (change settle-tester-proof, task 5.6). Pure: names and values in memory.

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { stepEnvironment } from '../../lib/proof-env.mjs'

// Joined from two parts, so that no scanner reads a fixture as a credential.
const KEY = 'wJalrXUt' + 'nFEMIK7MDENG'
const PRESENT = {
  PATH: '/usr/bin', HOME: '/Users/x', LC_ALL: 'C', TMPDIR: '/tmp/x', https_proxy: 'http://u:hunter22@proxy.test:3128',
  EDITOR_THEME: 'dark', AWS_SECRET_ACCESS_KEY: KEY, DB_PASSWORD: 'correct-horse', NPM_TOKEN: 'npm-value-1', SESSION_COOKIE: 'c',
  DATABASE_URL: 'postgres://app:hunter22@db.test/app', SSH_AUTH_SOCK: '/tmp/agent', KEYBOARD: 'us', GONE: undefined
}
const names = env => Object.keys(env).sort()

test('proof env: a prepare or capture step is given what a command needs to start, and no more', () => {
  for (const phase of ['prepare', 'capture']) {
    const { env, withheld } = stepEnvironment(PRESENT, { phase })
    assert.deepEqual(names(env), ['HOME', 'LC_ALL', 'PATH', 'TMPDIR', 'https_proxy'], phase)
    assert.ok(withheld.includes('EDITOR_THEME') && withheld.includes('AWS_SECRET_ACCESS_KEY') && !withheld.includes('GONE'))
  }
})

test('proof env: a gate step loses what reads as a secret, by its name or by a password in a URL', () => {
  for (const phase of ['gate', 'linked-gate']) {
    const { env, withheld } = stepEnvironment(PRESENT, { phase })
    assert.deepEqual(withheld, ['AWS_SECRET_ACCESS_KEY', 'DATABASE_URL', 'DB_PASSWORD', 'NPM_TOKEN', 'SESSION_COOKIE'], phase)
    for (const name of ['EDITOR_THEME', 'SSH_AUTH_SOCK', 'KEYBOARD']) assert.equal(env[name], PRESENT[name], name)
  }
})

test('proof env: a name in pass is given whatever it reads as, and its value is the one of the machine', () => {
  assert.equal(stepEnvironment(PRESENT, { phase: 'capture', pass: ['NPM_TOKEN'] }).env.NPM_TOKEN, PRESENT.NPM_TOKEN)
  assert.ok(!('MISSING' in stepEnvironment(PRESENT, { phase: 'capture', pass: ['MISSING'] }).env))
})

test("proof env: git's numbered settings go together, or not at all when one holds a secret", () => {
  const settings = value => ({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'http.extraheader', GIT_CONFIG_VALUE_0: value })
  assert.deepEqual(names(stepEnvironment({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'commit.gpgsign', GIT_CONFIG_VALUE_0: 'false' }, { phase: 'capture' }).env).length, 3)
  for (const phase of ['capture', 'gate']) assert.deepEqual(names(stepEnvironment(settings('Authorization: x'), { phase }).env), [], phase)
})

test('proof env: a gate step is given no webhook address and no connection string', () => {
  const held = {
    SLACK_WEBHOOK_URL: 'https://hooks.example.com/T0/x9', AZURE_STORAGE_CONNECTION_STRING: 'AccountName=a;x=1', ConnectionStrings__Db: 'Server=db;Database=app',
    MAIN_DB: 'Server=db.test;User Id=app;Password=hunter22', STORE: 'DefaultEndpointsProtocol=https;AccountKey=abc=='
  }
  const free = { NODE_OPTIONS: '--max-old-space-size=4096', DB_HOST: 'db.test;port=5432', CONNECTION: 'keep-alive' }
  const { env, withheld } = stepEnvironment({ ...held, ...free }, { phase: 'gate' })
  assert.deepEqual(withheld, Object.keys(held).sort())
  assert.deepEqual(names(env), Object.keys(free).sort())
})

test('proof env: Failure — a secret whose name has no separator', () => {
  const held = ['AUTHORIZATION', 'HTTP_AUTHORIZATION', 'NPM_JWT', 'JENKINS_CREDS_PSW', 'SSHPASS', 'PRIVATEKEY', 'DEPLOY_PRIVATEKEY', 'SIGNINGKEY', 'MINIO_ACCESSKEY', 'privateKey', 'HOSTKEYS']
  const free = ['GIT_ASKPASS', 'SSH_ASKPASS', 'HOTKEY', 'MONKEY', 'SKIP_BYPASS', 'COMPASS', 'KEYBOARD', 'PASSENGER']
  const { env, withheld } = stepEnvironment(Object.fromEntries([...held, ...free].map(name => [name, 'x'])), { phase: 'gate' })
  assert.deepEqual(withheld, [...held].sort())
  assert.deepEqual(names(env), [...free].sort())
})

test("proof env: a value with a secret's shape is held back whatever its name", () => {
  const token = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0'
  const held = { REPO_URL: `https://${token}@github.test/o/r`, MIRROR: 'https://x7f3k9q2m4w8z1p5@git.test/o/r', HEADER: `Bearer ${KEY}`, NOTE: `use ${token}` }
  const free = { ORIGIN: 'ssh://git@github.test/o/r', DB: 'postgres://app@db.test/app', SHA: 'a'.repeat(40), PAGE: 'https://github.test/o/r' }
  const { env, withheld } = stepEnvironment({ ...held, ...free }, { phase: 'gate' })
  assert.deepEqual(withheld, Object.keys(held).sort())
  assert.deepEqual(names(env), Object.keys(free).sort())
})

test("proof env: a token in one of git's settings keeps all of them from a step", () => {
  const settings = value => ({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: `url.${value}.insteadOf`, GIT_CONFIG_VALUE_0: 'https://git.test/' })
  for (const phase of ['capture', 'gate']) {
    assert.deepEqual(names(stepEnvironment(settings('https://abcdefghij1234567890@git.test/'), { phase }).env), [], phase)
    assert.equal(names(stepEnvironment(settings('ssh://git@git.test/'), { phase }).env).length, 3, phase)
  }
})
