// `interlock evidence check` (spec: review/pipeline-evidence).
//
// The verb reads run evidence records from git objects and places every path of the diff against
// them. These tests drive the built CLI in scratch git repositories (no global or system git
// config, no network, no model). A "ship commit" here is what a ship run leaves: the changed
// files and one record that lists them with git's blob ids, in one commit.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const CLI = join(ROOT, 'cli', 'interlock')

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

const CHANGE = 'add-widget'
const commitAll = (root, message) => {
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', message, '--allow-empty')
  return git(root, 'rev-parse', 'HEAD')
}

function scratchRepo() {
  const top = mkdtempSync(join(tmpdir(), 'interlock-evidence-cli-'))
  const root = join(top, 'repo')
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  write(root, 'lib/a.mjs', 'export const a = 1\n')
  write(root, 'README.md', 'fixture\n')
  commitAll(root, 'base')
  return { top, root, cleanup: () => rmSync(top, { recursive: true, force: true }) }
}

function withRepo(fn) {
  const fx = scratchRepo()
  try {
    return fn(fx.root, fx)
  } finally {
    fx.cleanup()
  }
}

const blobOf = (root, rel) => git(root, 'hash-object', '--', rel)

/**
 * Write `files` (path -> text), a record listing `listed` (default: the files) with the blob ids on
 * disk, and commit them together.
 */
function shipCommit(root, { change = CHANGE, runId, writtenAt, files, listed, archived = null, unit = 'green', e2e = null }) {
  for (const [path, body] of Object.entries(files)) write(root, path, body)
  const record = {
    schema: 'interlock.run-evidence/1',
    runId,
    change,
    base: git(root, 'rev-parse', 'HEAD'),
    writtenAt,
    cliVersion: '0.0.0-test',
    review: false,
    strict: false,
    verify: {
      unit: unit ? { status: unit, exitCode: 0, counts: {} } : null,
      typecheck: null,
      lint: null,
      build: null,
      e2e: e2e ? { status: e2e, passed: e2e === 'passed' } : null
    },
    redProof: null,
    paths: (listed || Object.keys(files)).map(path => ({ path, blob: blobOf(root, path) }))
  }
  const rel = archived
    ? `openspec/changes/archive/${archived}-${change}/evidence/${runId}.json`
    : `openspec/changes/${change}/evidence/${runId}.json`
  write(root, rel, `${JSON.stringify(record, null, 2)}\n`)
  return { sha: commitAll(root, `ship ${runId}`), rel }
}

function cli(cwd, args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd, encoding: 'utf8', env: GIT_ENV })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

const check = (root, ...args) => cli(root, ['evidence', 'check', ...args])
function checkJson(root, ...args) {
  const r = check(root, ...args, '--json')
  assert.equal(r.code, 0, `exit ${r.code}: ${r.stderr}`)
  return JSON.parse(r.stdout)
}

const T1 = '2026-12-01T00:00:00.000Z'
const T2 = '2026-12-02T00:00:00.000Z'

const branch = root => git(root, 'checkout', '-q', '-b', 'feature')

// --- the three states ------------------------------------------------------------------------

test('evidence check — a branch whose only commit holds a record reads every path verified and exits 0', () => {
  withRepo(root => {
    branch(root)
    shipCommit(root, { runId: 'run-1', writtenAt: T1, files: { 'lib/a.mjs': 'export const a = 2\n', 'lib/new.mjs': 'export {}\n' } })
    const r = check(root, '--base', 'main')
    assert.equal(r.code, 0, r.stderr)
    const json = checkJson(root, '--base', 'main')
    assert.deepEqual(json.counts, { verified: 2, changedSince: 0, unrecorded: 0 })
    assert.deepEqual(json.notVerified, [])
    assert.match(r.stdout, /\b2\b/)
    assert.match(r.stdout, /verified/)
  })
})

test('evidence check — the change’s conformance.md, listed by its record, reads verified too', () => {
  withRepo(root => {
    branch(root)
    shipCommit(root, {
      runId: 'run-1',
      writtenAt: T1,
      files: { 'lib/a.mjs': 'export const a = 2\n', [`openspec/changes/${CHANGE}/conformance.md`]: '# Conformance\n' }
    })
    const json = checkJson(root, '--base', 'main')
    assert.deepEqual(json.counts, { verified: 2, changedSince: 0, unrecorded: 0 })
  })
})

test('evidence check — a later edit reads changed since and a hand-made file unrecorded; exit 0 without --require and 1 with it', () => {
  withRepo(root => {
    branch(root)
    shipCommit(root, { runId: 'run-1', writtenAt: T1, files: { 'lib/a.mjs': 'export const a = 2\n', 'lib/b.mjs': 'b\n' } })
    write(root, 'lib/a.mjs', 'export const a = 3 // after review\n')
    write(root, 'docs/note.md', 'by hand\n')
    commitAll(root, 'by hand')
    const json = checkJson(root, '--base', 'main')
    assert.deepEqual(json.counts, { verified: 1, changedSince: 1, unrecorded: 1 })
    const states = Object.fromEntries(json.notVerified.map(n => [n.path, [n.state, n.runId]]))
    assert.deepEqual(states, { 'lib/a.mjs': ['changed since', 'run-1'], 'docs/note.md': ['unrecorded', null] })

    const report = check(root, '--base', 'main')
    assert.equal(report.code, 0)
    assert.match(report.stdout, /lib\/a\.mjs/)
    assert.match(report.stdout, /docs\/note\.md/)
    assert.match(report.stdout, /changed since/)
    const gate = check(root, '--base', 'main', '--require')
    assert.equal(gate.code, 1)
    assert.match(gate.stdout, /lib\/a\.mjs/)
  })
})

test('evidence check — a squashed branch, and one rebased onto a target that moved, still read verified', () => {
  withRepo(root => {
    branch(root)
    shipCommit(root, { runId: 'run-1', writtenAt: T1, files: { 'lib/a.mjs': 'export const a = 2\n' } })
    write(root, 'lib/c.mjs', 'c\n')
    const second = shipCommit(root, { runId: 'run-2', writtenAt: T2, files: { 'lib/c.mjs': 'c\n' } })
    assert.ok(second.sha)

    // Squash: one commit holding both records.
    git(root, 'checkout', '-q', '-b', 'squashed')
    git(root, 'reset', '-q', '--soft', 'main')
    commitAll(root, 'squashed')
    assert.deepEqual(checkJson(root, '--base', 'main').counts, { verified: 2, changedSince: 0, unrecorded: 0 })

    // The target moves, and the branch is rebased onto it: the records' bases are not the merge base.
    git(root, 'checkout', '-q', 'main')
    write(root, 'lib/elsewhere.mjs', 'moved\n')
    commitAll(root, 'target moved')
    git(root, 'checkout', '-q', 'feature')
    git(root, 'rebase', '-q', 'main')
    const json = checkJson(root, '--base', 'main')
    assert.deepEqual(json.counts, { verified: 2, changedSince: 0, unrecorded: 0 })
    assert.notEqual(json.mergeBase, JSON.parse(git(root, 'show', `HEAD~1:openspec/changes/${CHANGE}/evidence/run-1.json`)).base)
  })
})

// --- which records count -------------------------------------------------------------------------

test('evidence check — an archived record of another change at the merge base covers nothing and its run id is not printed', () => {
  withRepo(root => {
    write(root, 'lib/a.mjs', 'v1\n')
    shipCommit(root, { change: 'earlier', runId: 'run-archived-old', writtenAt: '2026-11-01T00:00:00.000Z', archived: '2026-11-02', files: { 'lib/a.mjs': 'v1\n' } })
    write(root, 'lib/a.mjs', 'v0\n')
    commitAll(root, 'moved on')
    branch(root)
    write(root, 'lib/a.mjs', 'v1\n')
    commitAll(root, 'by hand, back to the archived content')
    const json = checkJson(root, '--base', 'main')
    assert.deepEqual(json.counts, { verified: 0, changedSince: 0, unrecorded: 1 })
    const r = check(root, '--base', 'main')
    assert.doesNotMatch(r.stdout, /run-archived-old/)
    assert.doesNotMatch(JSON.stringify(json), /run-archived-old/)
  })
})

test('evidence check — a branch that brings records of two changes reads both and prints each run id with its change', () => {
  withRepo(root => {
    branch(root)
    shipCommit(root, { change: 'first-change', runId: 'run-aaa', writtenAt: T1, files: { 'lib/one.mjs': '1\n' } })
    shipCommit(root, { change: 'second-change', runId: 'run-bbb', writtenAt: T2, files: { 'lib/two.mjs': '2\n' } })
    const json = checkJson(root, '--base', 'main')
    assert.deepEqual(json.counts, { verified: 2, changedSince: 0, unrecorded: 0 })
    assert.deepEqual(json.runs.map(r => [r.runId, r.change]), [['run-bbb', 'second-change'], ['run-aaa', 'first-change']])
    const text = check(root, '--base', 'main').stdout
    for (const token of ['run-aaa', 'run-bbb', 'first-change', 'second-change']) assert.ok(text.includes(token), `${token} is not printed`)
  })
})

test('evidence check — a record that does not parse is named and covers nothing', () => {
  withRepo(root => {
    branch(root)
    write(root, 'lib/a.mjs', 'export const a = 2\n')
    write(root, `openspec/changes/${CHANGE}/evidence/run-broken.json`, '{ not json')
    commitAll(root, 'a broken record')
    const json = checkJson(root, '--base', 'main')
    assert.deepEqual(json.counts, { verified: 0, changedSince: 0, unrecorded: 1 })
    assert.equal(json.unreadable.length, 1)
    assert.match(json.unreadable[0].file, /run-broken\.json/)
    assert.match(check(root, '--base', 'main').stdout, /run-broken\.json/)
  })
})

// --- --head and the working tree -------------------------------------------------------------------

test('evidence check — --head from a working tree at another commit reads that head, and uncommitted work moves nothing', () => {
  withRepo(root => {
    branch(root)
    const { sha } = shipCommit(root, { runId: 'run-1', writtenAt: T1, files: { 'lib/a.mjs': 'export const a = 2\n' } })
    const atHead = checkJson(root, '--base', 'main')
    git(root, 'checkout', '-q', 'main')
    const fromMain = checkJson(root, '--base', 'main', '--head', sha)
    assert.deepEqual(fromMain, atHead)

    // An uncommitted edit of a recorded file and an uncommitted record change nothing.
    git(root, 'checkout', '-q', 'feature')
    write(root, 'lib/a.mjs', 'uncommitted edit\n')
    write(root, `openspec/changes/${CHANGE}/evidence/run-uncommitted.json`, '{}\n')
    assert.deepEqual(checkJson(root, '--base', 'main'), atHead)
  })
})

// --- no record, empty diffs, modes ---------------------------------------------------------------------

test('evidence check — no record says so, exits 0, and exits 1 with --require', () => {
  withRepo(root => {
    branch(root)
    write(root, 'lib/a.mjs', 'export const a = 2\n')
    commitAll(root, 'by hand')
    const plain = check(root, '--base', 'main')
    assert.equal(plain.code, 0)
    assert.match(plain.stdout, /No run evidence record was found for this diff\./)
    assert.equal(check(root, '--base', 'main', '--require').code, 1)
    assert.deepEqual(checkJson(root, '--base', 'main').counts, { verified: 0, changedSince: 0, unrecorded: 1 })
  })
})

test('evidence check — an empty diff, and one that holds only a record, print three zeros and exit 0 both ways', () => {
  withRepo(root => {
    branch(root)
    for (const flags of [[], ['--require']]) {
      const r = check(root, '--base', 'main', ...flags)
      assert.equal(r.code, 0, r.stderr)
    }
    assert.deepEqual(checkJson(root, '--base', 'main').counts, { verified: 0, changedSince: 0, unrecorded: 0 })
    shipCommit(root, { runId: 'run-1', writtenAt: T1, files: {}, listed: [] })
    for (const flags of [[], ['--require']]) {
      const r = check(root, '--base', 'main', ...flags)
      assert.equal(r.code, 0, r.stderr)
    }
    assert.deepEqual(checkJson(root, '--base', 'main').counts, { verified: 0, changedSince: 0, unrecorded: 0 })
  })
})

test('evidence check — a commit that changes only a recorded file’s mode leaves it verified', () => {
  withRepo(root => {
    branch(root)
    shipCommit(root, { runId: 'run-1', writtenAt: T1, files: { 'lib/run.sh': '#!/bin/sh\n' } })
    chmodSync(join(root, 'lib/run.sh'), 0o755)
    assert.ok((statSync(join(root, 'lib/run.sh')).mode & 0o111) !== 0)
    git(root, 'update-index', '--chmod=+x', 'lib/run.sh')
    commitAll(root, 'make it executable')
    assert.deepEqual(checkJson(root, '--base', 'main').counts, { verified: 1, changedSince: 0, unrecorded: 0 })
  })
})

// --- what the output says ------------------------------------------------------------------------------------

test('evidence check — the output defines verified as a match of content and prints each run’s unit and end-to-end status', () => {
  withRepo(root => {
    branch(root)
    shipCommit(root, { runId: 'run-pre', writtenAt: T1, files: { 'lib/a.mjs': 'export const a = 2\n' }, unit: 'red-pre-existing', e2e: 'failed' })
    shipCommit(root, { runId: 'run-skipped', writtenAt: T2, files: { 'lib/b.mjs': 'b\n' }, unit: null })
    const text = check(root, '--base', 'main').stdout
    assert.match(text, /content/i)
    assert.match(text, /not .*suite passed|no claim that a suite passed|suite/i)
    assert.match(text, /merge base/i)
    assert.match(text, /red-pre-existing/)
    assert.match(text, /not run/)
    const json = checkJson(root, '--base', 'main')
    assert.deepEqual(
      json.runs.map(r => [r.runId, r.unit, r.e2e]),
      [
        ['run-skipped', null, null],
        ['run-pre', 'red-pre-existing', 'failed']
      ]
    )
  })
})

test('evidence check — no output holds a verdict word or a score', () => {
  withRepo(root => {
    branch(root)
    shipCommit(root, { runId: 'run-1', writtenAt: T1, files: { 'lib/a.mjs': 'export const a = 2\n' } })
    write(root, 'docs/note.md', 'by hand\n')
    commitAll(root, 'by hand')
    for (const flags of [[], ['--require'], ['--json']]) {
      const r = check(root, '--base', 'main', ...flags)
      assert.doesNotMatch(r.stdout, /\b(MERGE|HUMAN|BLOCK)\b/, flags.join(' '))
      assert.doesNotMatch(r.stdout, /\bscore\b/i, flags.join(' '))
    }
    const json = checkJson(root, '--base', 'main')
    for (const key of ['verdict', 'score']) assert.ok(!(key in json), key)
  })
})

test('evidence check — --json holds every field of design section 4, in the checked and the not-checked form', () => {
  withRepo(root => {
    branch(root)
    shipCommit(root, { runId: 'run-1', writtenAt: T1, files: { 'lib/a.mjs': 'export const a = 2\n' } })
    const fields = ['base', 'checked', 'counts', 'head', 'mergeBase', 'notVerified', 'reason', 'runs', 'schema', 'unreadable']
    const ok = checkJson(root, '--base', 'main')
    assert.deepEqual(Object.keys(ok).sort(), fields)
    assert.equal(ok.schema, 'interlock.evidence-check/1')
    assert.equal(ok.checked, true)
    assert.equal(ok.reason, null)
    assert.equal(ok.head, git(root, 'rev-parse', 'HEAD'))
    assert.equal(ok.mergeBase, git(root, 'rev-parse', 'main'))
    assert.deepEqual(Object.keys(ok.runs[0]).sort(), ['change', 'e2e', 'runId', 'unit'])
  })
})

// --- a check that could not run, and a ref that names nothing ---------------------------------------------------------

function shallowClone(fx, root) {
  // main has a commit past the branch point and the feature branch has one: a depth-1 clone holds
  // both tips and not the merge base between them.
  git(root, 'checkout', '-q', '-b', 'feature')
  shipCommit(root, { runId: 'run-1', writtenAt: T1, files: { 'lib/a.mjs': 'export const a = 2\n' } })
  git(root, 'checkout', '-q', 'main')
  write(root, 'lib/elsewhere.mjs', 'moved\n')
  commitAll(root, 'target moved')
  const clone = join(fx.top, 'clone')
  git(fx.top, 'clone', '-q', '--depth', '1', '--no-single-branch', `file://${root}`, clone)
  return clone
}

test('evidence check — a shallow clone without the merge base prints EVIDENCE NOT CHECKED:, places no path, and exits 0 or 1 with --require', () => {
  withRepo((root, fx) => {
    const clone = shallowClone(fx, root)
    const refs = ['--base', 'origin/main', '--head', 'origin/feature']
    const r = check(clone, ...refs)
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /^EVIDENCE NOT CHECKED:/m)
    assert.doesNotMatch(r.stdout, /\bverified\b.*\blib\//)
    const strict = check(clone, ...refs, '--require')
    assert.equal(strict.code, 1)
    assert.match(strict.stdout, /^EVIDENCE NOT CHECKED:/m)
    const json = JSON.parse(check(clone, ...refs, '--json').stdout)
    assert.equal(json.checked, false)
    assert.equal(typeof json.reason, 'string')
    assert.equal(json.counts, null)
    assert.deepEqual(json.notVerified, [])
    assert.deepEqual(json.runs, [])
    assert.deepEqual(json.unreadable, [])
    assert.equal(json.schema, 'interlock.evidence-check/1')
  })
})

test('evidence check — a --base or --head that names no commit exits 1 and names the ref', () => {
  withRepo(root => {
    branch(root)
    const base = check(root, '--base', 'no-such-ref')
    assert.equal(base.code, 1)
    assert.ok(base.stderr.includes('no-such-ref'), base.stderr)
    const head = check(root, '--base', 'main', '--head', 'no-such-head')
    assert.equal(head.code, 1)
    assert.ok(head.stderr.includes('no-such-head'), head.stderr)
  })
})

// --- it writes nothing ----------------------------------------------------------------------------------------------------

function tree(dir, prefix = '') {
  return readdirSync(dir, { withFileTypes: true })
    .filter(e => e.name !== '.git')
    .flatMap(e => (e.isDirectory() ? tree(join(dir, e.name), `${prefix}${e.name}/`) : [`${prefix}${e.name}:${statSync(join(dir, e.name)).mtimeMs}`]))
    .sort()
}

test('evidence check — the command creates and changes no file', () => {
  withRepo(root => {
    branch(root)
    shipCommit(root, { runId: 'run-1', writtenAt: T1, files: { 'lib/a.mjs': 'export const a = 2\n' } })
    write(root, 'untracked.txt', 'x\n')
    const before = { files: tree(root), status: git(root, 'status', '--porcelain=v1', '--untracked-files=all') }
    for (const flags of [[], ['--json'], ['--require']]) {
      const r = check(root, '--base', 'main', ...flags)
      assert.equal(r.code, 0, `${flags.join(' ')}: ${r.stderr}`)
    }
    assert.deepEqual({ files: tree(root), status: git(root, 'status', '--porcelain=v1', '--untracked-files=all') }, before)
  })
})

// A release review, finding 9: an exit before stdout drained cut the JSON a failing gate printed.
test('evidence check — --require --json prints the whole JSON to a pipe that is read late, and still exits 1', async () => {
  const { spawn } = await import('node:child_process')
  const fx = scratchRepo()
  try {
    branch(fx.root)
    for (let i = 0; i < 1500; i += 1) write(fx.root, `docs/${'by-hand-'.repeat(12)}${i}.md`, `${i}\n`)
    commitAll(fx.root, 'by hand')
    const child = spawn(process.execPath, [CLI, 'evidence', 'check', '--base', 'main', '--require', '--json'], { cwd: fx.root, env: GIT_ENV, stdio: ['ignore', 'pipe', 'ignore'] })
    const exited = new Promise(resolve => child.on('close', resolve))
    // Read nothing until the pipe is full and the process is waiting on it.
    await new Promise(resolve => setTimeout(resolve, 1500))
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', chunk => (out += chunk))
    const code = await exited
    assert.ok(out.length > 200_000, `the fixture printed ${out.length} bytes, too few to fill a pipe`)
    const json = JSON.parse(out)
    assert.equal(json.notVerified.length, 1500)
    assert.equal(code, 1)
  } finally {
    fx.cleanup()
  }
})
