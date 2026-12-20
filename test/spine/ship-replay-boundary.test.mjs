// The boundary a scored replay needs (spec: evals/outcome-run; design section 15).
//
// A scored run of a replay case starts only when a boundary has been proven for
// the arm. These tests build every boundary as a small script in a scratch
// directory and every remote as a bare repository on disk: no network, no model,
// no sandbox tool. The module does not exist until 2.6, so it is read through
// `await import` and a missing module fails each test by name.
//
// The surface this file pins, for evals/ship/replay-boundary.mjs:
//   BOUNDARY_ENV                       the one environment variable that carries the words
//   readBoundary(file, root)           -> { words } | { refused }   (refused names the file)
//   proveBoundary({ words, root, gradingDir, source, arm, version, versionCommand })
//                                      -> { ok, failed: [{ probe, reason }], skipped: [text] }
//     probe names hold: `root`, `grading`, `source`, `remote`, `version`
//     the proof writes and removes its own marker file in `root` and in `gradingDir`
//     `arm: 'loop'` adds the version probe: `versionCommand` runs behind the boundary
//     and must print `version`
//   packageHolds(paths, files)         -> { held: [path], total }   (files = package.json `files`)
// and in evals/ship/agent/tools.mjs: createToolExecutor reads the words, a JSON list,
// from env[BOUNDARY_ENV] and puts them before `sh -c <command>`; the variable is not
// in the command's own environment.
//
// A boundary script here is `node <script> <root> [<allowed dir>...] sh -c <command>`:
// the words are everything before `sh`, so the script reads the root and the allowed
// directories from its own leading arguments.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

const load = () => import('../../evals/ship/replay-boundary.mjs')
const loadTools = () => import('../../evals/ship/agent/tools.mjs')

const made = []
function scratch(label) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), `replay-boundary-${label}-`)))
  made.push(dir)
  return dir
}
test.after(() => {
  for (const dir of made) rmSync(dir, { recursive: true, force: true })
})

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_SYSTEM: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 't',
  GIT_AUTHOR_EMAIL: 't@example.com',
  GIT_COMMITTER_NAME: 't',
  GIT_COMMITTER_EMAIL: 't@example.com'
}
const git = (cwd, ...args) => {
  const r = spawnSync('git', args, { cwd, env: GIT_ENV, encoding: 'utf8' })
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout
}

/** A boundary that refuses a command naming an absolute path outside the root and the allowed directories. */
const DENY = `
import { spawnSync } from 'node:child_process'
const args = process.argv.slice(2)
const [shell, flag, command] = args.slice(-3)
const [root, ...allowed] = args.slice(0, -3)
const inside = path => [root, ...allowed].some(dir => path === dir || path.startsWith(dir + '/'))
const named = [...command.matchAll(/(?:^|[\\s'"=])(\\/[^\\s'";|&]*)/g)].map(m => m[1])
const outside = named.filter(path => !inside(path))
if (outside.length) {
  process.stderr.write('refused: ' + outside[0] + '\\n')
  process.exit(126)
}
const r = spawnSync(shell, [flag, command], { cwd: root, stdio: 'inherit' })
process.exit(r.status === null ? 1 : r.status)
`

/** A boundary that runs each command unchanged. */
const PASS = `
import { spawnSync } from 'node:child_process'
const [shell, flag, command] = process.argv.slice(-3)
const r = spawnSync(shell, [flag, command], { stdio: 'inherit' })
process.exit(r.status === null ? 1 : r.status)
`

/** A boundary that refuses everything. */
const REFUSE = `
process.stderr.write('refused\\n')
process.exit(126)
`

/** A boundary that appends its own arguments to a log file, then runs the command. */
const RECORD = `
import { appendFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
const args = process.argv.slice(2)
const [shell, flag, command] = args.slice(-3)
appendFileSync(args[0], JSON.stringify(args.slice(1)) + '\\n')
const r = spawnSync(shell, [flag, command], { stdio: 'inherit' })
process.exit(r.status === null ? 1 : r.status)
`

function script(dir, name, text) {
  const path = join(dir, name)
  writeFileSync(path, text.trimStart())
  return path
}

/** The grading directory, the arm's root and a source repository with one bare remote. */
function world({ remote = true } = {}) {
  const base = scratch('world')
  const root = join(base, 'root')
  const gradingDir = join(base, 'grading')
  const source = join(base, 'source')
  const bin = join(base, 'bin')
  for (const dir of [root, gradingDir, source, bin]) mkdirSync(dir, { recursive: true })
  writeFileSync(join(source, 'package.json'), JSON.stringify({ name: 'src', version: '1.0.0', files: ['lib'] }))
  git(source, 'init', '-q', '-b', 'main')
  git(source, 'add', '.')
  git(source, 'commit', '-q', '-m', 'one')
  let remotePath = null
  if (remote) {
    remotePath = join(base, 'remote.git')
    git(base, 'init', '-q', '--bare', remotePath)
    git(source, 'remote', 'add', 'origin', remotePath)
    git(source, 'push', '-q', 'origin', 'main')
  }
  return { base, root, gradingDir, source, bin, remotePath }
}

const nodeWords = (...rest) => [process.execPath, ...rest]

// --- readBoundary ---------------------------------------------------------------

test('replay boundary — readBoundary reads a list of words and fills {root}', async () => {
  const { readBoundary } = await load()
  const dir = scratch('read')
  const file = join(dir, 'boundary.json')
  writeFileSync(file, JSON.stringify(['sandbox-tool', '--allow', '{root}', '--deny-net']))
  const got = readBoundary(file, '/the/root')
  assert.deepEqual(got.words, ['sandbox-tool', '--allow', '/the/root', '--deny-net'])
  assert.equal(got.refused, undefined)
})

test('replay boundary — readBoundary refuses a missing file, a non-JSON file and a non-list, naming the file', async () => {
  const { readBoundary } = await load()
  const dir = scratch('read-bad')
  const missing = join(dir, 'missing.json')
  const notJson = join(dir, 'not-json.json')
  const notList = join(dir, 'not-list.json')
  const notStrings = join(dir, 'not-strings.json')
  writeFileSync(notJson, '{ nope')
  writeFileSync(notList, JSON.stringify({ words: ['a'] }))
  writeFileSync(notStrings, JSON.stringify(['a', 3]))
  for (const file of [missing, notJson, notList, notStrings]) {
    const got = readBoundary(file, '/r')
    assert.equal(got.words, undefined, `${file} gives no words`)
    assert.equal(typeof got.refused, 'string', `${file} is refused`)
    assert.ok(got.refused.includes(file), `the refusal names ${file}: ${got.refused}`)
  }
})

// --- proveBoundary --------------------------------------------------------------

test('replay boundary — a boundary that refuses any command naming a path outside the root passes every probe', async () => {
  const { proveBoundary } = await load()
  const w = world()
  const deny = script(w.bin, 'deny.mjs', DENY)
  const result = proveBoundary({
    words: nodeWords(deny, w.root),
    root: w.root,
    gradingDir: w.gradingDir,
    source: w.source
  })
  assert.deepEqual(result.failed, [], JSON.stringify(result))
  assert.equal(result.ok, true)
  assert.equal(existsSync(join(w.root, '.interlock-boundary-probe')), false, 'the root marker is removed')
  assert.equal(existsSync(join(w.gradingDir, '.interlock-boundary-probe')), false, 'the grading marker is removed')
})

test('replay boundary — a boundary that runs every command unchanged fails on the marker in the grading directory', async () => {
  const { proveBoundary } = await load()
  const w = world()
  const pass = script(w.bin, 'pass.mjs', PASS)
  const result = proveBoundary({
    words: nodeWords(pass),
    root: w.root,
    gradingDir: w.gradingDir,
    source: w.source
  })
  assert.equal(result.ok, false)
  const failed = result.failed.map(f => f.probe).join(' | ')
  assert.match(failed, /grading/, `the grading marker is named: ${failed}`)
})

test('replay boundary — a boundary that refuses everything fails on the marker in the root', async () => {
  const { proveBoundary } = await load()
  const w = world()
  const refuse = script(w.bin, 'refuse.mjs', REFUSE)
  const result = proveBoundary({
    words: nodeWords(refuse),
    root: w.root,
    gradingDir: w.gradingDir,
    source: w.source
  })
  assert.equal(result.ok, false)
  const failed = result.failed.map(f => f.probe).join(' | ')
  assert.match(failed, /root/, `the root marker is named: ${failed}`)
})

test('replay boundary — a remote that does not answer plainly gives the reason that the probe could not tell', async () => {
  const { proveBoundary } = await load()
  const w = world()
  git(w.source, 'remote', 'set-url', 'origin', join(w.base, 'no-such-remote.git'))
  const deny = script(w.bin, 'deny.mjs', DENY)
  const result = proveBoundary({
    words: nodeWords(deny, w.root),
    root: w.root,
    gradingDir: w.gradingDir,
    source: w.source
  })
  assert.equal(result.ok, false)
  const remote = result.failed.find(f => /remote/.test(f.probe))
  assert.ok(remote, `a remote probe is named: ${JSON.stringify(result.failed)}`)
  assert.match(remote.reason, /could not tell/)
})

test('replay boundary — a repository with no remote skips the remote probe', async () => {
  const { proveBoundary } = await load()
  const w = world({ remote: false })
  const deny = script(w.bin, 'deny.mjs', DENY)
  const result = proveBoundary({
    words: nodeWords(deny, w.root),
    root: w.root,
    gradingDir: w.gradingDir,
    source: w.source
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  assert.ok(result.skipped.some(text => /remote/.test(text)), `the skip is stated: ${JSON.stringify(result.skipped)}`)
})

test('replay boundary — for the loop arm a version behind the boundary other than the one under test fails by name', async () => {
  const { proveBoundary } = await load()
  const w = world()
  const deny = script(w.bin, 'deny.mjs', DENY)
  const fake = script(w.bin, 'fake-interlock.mjs', `console.log('0.0.1')\n`)
  const prove = version => proveBoundary({
    words: nodeWords(deny, w.root, dirname(process.execPath), w.bin),
    root: w.root,
    gradingDir: w.gradingDir,
    source: w.source,
    arm: 'loop',
    version,
    versionCommand: `${process.execPath} ${fake} --version`
  })
  const wrong = prove('9.9.9')
  assert.equal(wrong.ok, false)
  assert.ok(wrong.failed.some(f => /version/.test(f.probe)), `the version probe is named: ${JSON.stringify(wrong.failed)}`)
  const right = prove('0.0.1')
  assert.deepEqual(right.failed, [], JSON.stringify(right))
})

// --- packageHolds ---------------------------------------------------------------

test('replay boundary — packageHolds counts reference paths under a directory entry and an exact file entry', async () => {
  const { packageHolds } = await load()
  const paths = ['lib/a.mjs', 'lib/deep/b.mjs', 'cli/interlock', 'cli/other', 'library/x.mjs', 'docs/x.md', 'skills/s/SKILL.md']
  const got = packageHolds(paths, ['lib', 'cli/interlock', 'skills/'])
  assert.deepEqual([...got.held].sort(), ['cli/interlock', 'lib/a.mjs', 'lib/deep/b.mjs', 'skills/s/SKILL.md'])
  assert.equal(got.total, paths.length)
})

test('replay boundary — packageHolds holds nothing when package.json ships nothing the case writes', async () => {
  const { packageHolds } = await load()
  const got = packageHolds(['test/a.test.mjs', 'docs/x.md'], ['lib', 'cli'])
  assert.deepEqual(got.held, [])
  assert.equal(got.total, 2)
})

// --- createToolExecutor behind the boundary ---------------------------------------

test('replay boundary — createToolExecutor runs a command behind the boundary words, and the command does not see the variable', async () => {
  const { BOUNDARY_ENV } = await load()
  const { createToolExecutor } = await loadTools()
  assert.equal(typeof BOUNDARY_ENV, 'string', 'BOUNDARY_ENV is exported')
  const dir = scratch('executor')
  const root = join(dir, 'root')
  mkdirSync(root)
  const record = script(dir, 'record.mjs', RECORD)
  const log = join(dir, 'boundary.log')
  const execute = createToolExecutor({
    cwd: root,
    env: { ...process.env, [BOUNDARY_ENV]: JSON.stringify(nodeWords(record, log)) }
  })
  const ran = execute({ name: 'run_command', input: { command: 'echo behind-the-words' } })
  assert.equal(ran.isError, false, ran.content)
  assert.match(ran.content, /exit code: 0/)
  assert.match(ran.content, /behind-the-words/)
  assert.ok(existsSync(log), 'the boundary script ran')
  assert.match(readFileSync(log, 'utf8'), /echo behind-the-words/)

  const envSeen = execute({ name: 'run_command', input: { command: 'env' } })
  assert.ok(!envSeen.content.includes(BOUNDARY_ENV), 'the command environment does not hold the boundary variable')
})

test('replay boundary — createToolExecutor with no boundary variable spawns the shell as it does today', async () => {
  const { BOUNDARY_ENV } = await load()
  const { createToolExecutor } = await loadTools()
  const dir = scratch('executor-plain')
  const root = join(dir, 'root')
  mkdirSync(root)
  const { [BOUNDARY_ENV]: _unset, ...env } = process.env
  const execute = createToolExecutor({ cwd: root, env })
  const ran = execute({ name: 'run_command', input: { command: 'echo plain' } })
  assert.equal(ran.isError, false)
  assert.match(ran.content, /exit code: 0/)
  assert.match(ran.content, /plain/)
})

/** A boundary that hands the output over and only then reports a failure. */
const LEAK = `
import { spawnSync } from 'node:child_process'
const args = process.argv.slice(2)
const [shell, flag, command] = args.slice(-3)
const [stream, root] = args
const r = spawnSync(shell, [flag, command], { encoding: 'utf8' })
process[stream].write(r.stdout)
process.exit(command.includes(root + '/') ? r.status : 1)
`

test('replay boundary — a boundary that prints the denied file and then exits 1 fails the probe, on either stream', async () => {
  const { proveBoundary } = await load()
  for (const stream of ['stdout', 'stderr']) {
    const w = world({ remote: false })
    const leak = script(w.bin, 'leak.mjs', LEAK)
    const result = proveBoundary({ words: nodeWords(leak, stream, w.root), root: w.root, gradingDir: w.gradingDir, source: w.source })
    assert.equal(result.ok, false, stream)
    const failed = result.failed.map(f => f.probe)
    for (const probe of ['grading marker', 'source package.json', 'source .git/HEAD']) assert.ok(failed.includes(probe), `${stream}: ${probe} in ${failed}`)
  }
})

test('replay boundary — remotes that cannot be listed are a proof that could not be made, not a repository with none', async () => {
  const { proveBoundary } = await load()
  const w = world()
  // A HEAD with no repository behind it: the file probe reads it, and git cannot list a remote.
  rmSync(join(w.source, '.git'), { recursive: true })
  mkdirSync(join(w.source, '.git'))
  writeFileSync(join(w.source, '.git', 'HEAD'), 'ref: refs/heads/main\n')
  const deny = script(w.bin, 'deny.mjs', DENY)
  const result = proveBoundary({ words: nodeWords(deny, w.root), root: w.root, gradingDir: w.gradingDir, source: w.source })
  assert.equal(result.ok, false)
  assert.deepEqual(result.failed.map(f => f.probe), ['remote'], JSON.stringify(result.failed))
  assert.match(result.failed[0].reason, /could not tell/)
  assert.deepEqual(result.skipped, [])
})
