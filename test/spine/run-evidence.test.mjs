// The run evidence record (spec: ship/run-evidence, review/pipeline-evidence).
//
// `lib/run-evidence.mjs` has three exports under test:
//
//   writeRunEvidence({ root, manifest, state, workDir, deps })
//       -> { written, path, reason }   never throws; `path` is repository-relative
//   placePaths(records, diffPaths, headBlobs)
//       -> { counts: { verified, changedSince, unrecorded },
//            paths: [{ path, state, runId }] }   `headBlobs` is a plain object: path -> blob id
//   checkEvidence({ root, base, head, gitText })
//       -> the object `interlock evidence check --json` prints
//
// `gitText(root, args, { input })` returns git's stdout and throws on failure, as the entry
// file's own helper does. The manifest is the run manifest's shape: runId, change, startSha
// flags.review / flags.strict and `untracked`, the `{ paths, reason }` that
// `untrackedAtStart(root, manifest, prior, deps)` gave when the run started. `workDir` is the absolute directory that holds
// `verify-final.json`. Every test builds what it reads in a scratch git repository with no
// global or system config, no network and no model.
//
// The module does not exist yet: it is read through `await import`, so each test is red on its
// own and the file still links.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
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

const evidenceModule = () => import('../../lib/run-evidence.mjs')

/** git's stdout, throwing on failure: the shape `checkEvidence` and `writeRunEvidence` are handed. */
function gitText(root, args, { input } = {}) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    input,
    env: GIT_ENV,
    stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe']
  })
}
const git = (root, ...args) => gitText(root, args).trim()

function write(root, rel, body) {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, body)
}

function scratchRepo() {
  const root = mkdtempSync(join(tmpdir(), 'interlock-run-evidence-'))
  git(root, 'init', '-q', '-b', 'main')
  write(root, 'lib/a.mjs', 'export const a = 1\n')
  write(root, 'lib/old.mjs', 'export const old = 1\n')
  write(root, 'README.md', 'fixture\n')
  // The run's own work directory is ignored, as it is in a real repository.
  write(root, '.gitignore', '.claude/ship/\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'base')
  return root
}

function withRepo(fn) {
  const root = scratchRepo()
  return Promise.resolve(fn(root)).finally(() => rmSync(root, { recursive: true, force: true }))
}

const commitAll = (root, message = 'work') => {
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', message, '--allow-empty')
  return git(root, 'rev-parse', 'HEAD')
}

/** The blob id git gives the file on disk, or null when it is absent. */
function blobOf(root, rel) {
  return existsSync(join(root, rel)) ? git(root, 'hash-object', '--', rel) : null
}

const CHANGE = 'add-widget'
const RUN_ID = 'run-20261219-aaaa'

function manifestOf(root, overrides = {}) {
  return {
    runId: RUN_ID,
    change: CHANGE,
    startSha: git(root, 'rev-parse', 'HEAD'),
    flags: { review: true, strict: true },
    untracked: { paths: [], reason: null },
    ...overrides
  }
}

function finalVerdict(overrides = {}) {
  return {
    context: 'final',
    runId: RUN_ID,
    halt: false,
    unit: { status: 'green', exitCode: 0, counts: { passed: 12, failed: 0 }, clusters: [], signals: [] },
    e2e: { status: 'failed', passed: false, exitCode: 1, reason: 'one scenario failed' },
    coverage: null,
    typecheck: { ran: true, exitCode: 0, passed: true, command: 'tsc' },
    lint: null,
    build: null,
    ...overrides
  }
}

function workDirOf(root, verdict = finalVerdict()) {
  const dir = join(root, '.claude', 'ship')
  mkdirSync(dir, { recursive: true })
  if (verdict !== null) writeFileSync(join(dir, 'verify-final.json'), JSON.stringify(verdict))
  return dir
}

const recordPath = (change = CHANGE, runId = RUN_ID) => `openspec/changes/${change}/evidence/${runId}.json`
const readRecord = (root, rel = recordPath()) => JSON.parse(readFileSync(join(root, rel), 'utf8'))

/** A run's edits: one edited, one added, one deleted file and a symbolic link. */
function makeRunEdits(root) {
  write(root, 'lib/a.mjs', 'export const a = 2\n')
  write(root, 'test/a.test.mjs', 'export {}\n')
  rmSync(join(root, 'lib/old.mjs'))
  symlinkSync('a.mjs', join(root, 'lib/link.mjs'))
}

async function run(root, overrides = {}) {
  const { writeRunEvidence } = await evidenceModule()
  return writeRunEvidence({
    root,
    manifest: manifestOf(root),
    state: {},
    ...overrides,
    // Lazy: the default verdict file must not overwrite the one an override already wrote.
    workDir: overrides.workDir ?? workDirOf(root)
  })
}

// =============================================================================
// writeRunEvidence — the record
// =============================================================================

test('run evidence — a run with an edited, an added and a deleted file writes the record of design section 2', async () => {
  await withRepo(async root => {
    const startSha = git(root, 'rev-parse', 'HEAD')
    makeRunEdits(root)
    const result = await run(root)
    assert.equal(result.written, true, result.reason)
    assert.equal(result.path, recordPath())
    const record = readRecord(root)

    assert.deepEqual(
      Object.keys(record).sort(),
      ['base', 'change', 'cliVersion', 'paths', 'redProof', 'review', 'runId', 'schema', 'strict', 'verify', 'writtenAt']
    )
    assert.equal(record.schema, 'interlock.run-evidence/1')
    assert.equal(record.runId, RUN_ID)
    assert.equal(record.change, CHANGE)
    assert.equal(record.base, startSha)
    assert.match(record.base, /^[0-9a-f]{40}$/)
    assert.ok(!Number.isNaN(Date.parse(record.writtenAt)), `writtenAt is not a time: ${record.writtenAt}`)
    assert.equal(typeof record.cliVersion, 'string')
    assert.equal(record.review, true)
    assert.equal(record.strict, true)

    const byPath = Object.fromEntries(record.paths.map(p => [p.path, p.blob]))
    assert.equal(byPath['lib/a.mjs'], blobOf(root, 'lib/a.mjs'))
    assert.equal(byPath['test/a.test.mjs'], blobOf(root, 'test/a.test.mjs'))
    assert.equal(byPath['lib/old.mjs'], null, 'a deleted path carries a null blob')
    assert.ok('lib/old.mjs' in byPath)
    for (const entry of record.paths) assert.deepEqual(Object.keys(entry).sort(), ['blob', 'path'])
  })
})

test('run evidence — a symbolic link is listed with the id git stores for its target text', async () => {
  await withRepo(async root => {
    makeRunEdits(root)
    const result = await run(root)
    assert.equal(result.written, true, result.reason)
    const record = readRecord(root)
    const link = record.paths.find(p => p.path === 'lib/link.mjs')
    assert.ok(link, 'the link is listed')
    commitAll(root)
    const stored = git(root, 'ls-tree', 'HEAD', 'lib/link.mjs').split(/\s+/)[2]
    assert.equal(link.blob, stored)
    // Not the id of the file the link points at.
    assert.notEqual(link.blob, blobOf(root, 'lib/a.mjs'))
  })
})

test('run evidence — the record is written through a rename and leaves no temporary file beside it', async () => {
  await withRepo(async root => {
    makeRunEdits(root)
    const result = await run(root)
    assert.equal(result.written, true, result.reason)
    assert.deepEqual(readdirSync(join(root, 'openspec/changes', CHANGE, 'evidence')), [`${RUN_ID}.json`])
  })
})

test('run evidence — no run evidence record is listed, in this change or in another', async () => {
  await withRepo(async root => {
    write(root, 'lib/a.mjs', 'export const a = 3\n')
    write(root, recordPath(CHANGE, 'run-earlier'), '{}\n')
    write(root, recordPath('other-change', 'run-9'), '{}\n')
    write(root, 'openspec/changes/archive/2026-12-01-old/evidence/run-1.json', '{}\n')
    write(root, 'openspec/notes/evidence.json', '{}\n')
    const result = await run(root)
    assert.equal(result.written, true, result.reason)
    const listed = readRecord(root).paths.map(p => p.path)
    assert.ok(listed.includes('lib/a.mjs'))
    assert.ok(listed.includes('openspec/notes/evidence.json'), 'a JSON file elsewhere under openspec is a path')
    assert.ok(!listed.some(p => /\/evidence\/[^/]+\.json$/.test(p) && p.startsWith('openspec/changes/')), `a record is listed: ${listed}`)
  })
})

test('run evidence — a second run writes a second file and does not list the first', async () => {
  await withRepo(async root => {
    write(root, 'lib/a.mjs', 'export const a = 4\n')
    const first = await run(root)
    assert.equal(first.written, true, first.reason)
    const second = await run(root, {
      manifest: manifestOf(root, { runId: 'run-20261219-bbbb' }),
      workDir: workDirOf(root, finalVerdict({ runId: 'run-20261219-bbbb' }))
    })
    assert.equal(second.written, true, second.reason)
    assert.deepEqual(readdirSync(join(root, 'openspec/changes', CHANGE, 'evidence')).sort(), [
      'run-20261219-aaaa.json',
      'run-20261219-bbbb.json'
    ])
    const listed = readRecord(root, second.path).paths.map(p => p.path)
    assert.ok(!listed.includes(first.path))
  })
})

test('run evidence — a path edited before the run, and a file committed during it, are both listed', async () => {
  await withRepo(async root => {
    // Dirty at the start: README.md is edited and uncommitted when the run begins.
    write(root, 'README.md', 'edited before the run\n')
    const startSha = git(root, 'rev-parse', 'HEAD')
    // A lane commit made after the start commit: not in `git status`, still differs from the base.
    write(root, 'lib/b.mjs', 'export const b = 1\n')
    git(root, 'add', 'lib/b.mjs')
    git(root, 'commit', '-q', '-m', 'lane')
    write(root, 'lib/a.mjs', 'export const a = 5\n')
    const result = await run(root, { manifest: manifestOf(root, { startSha }) })
    assert.equal(result.written, true, result.reason)
    const record = readRecord(root)
    assert.equal(record.base, startSha)
    const listed = record.paths.map(p => p.path)
    for (const path of ['README.md', 'lib/b.mjs', 'lib/a.mjs']) assert.ok(listed.includes(path), `${path} not in ${listed}`)
  })
})

// --- the stored final verdict -------------------------------------------------------

test('run evidence — the verdict is carried as the judge gave it: e2e without an exit code, a check not run as null', async () => {
  await withRepo(async root => {
    write(root, 'lib/a.mjs', 'export const a = 6\n')
    const result = await run(root)
    assert.equal(result.written, true, result.reason)
    const { verify } = readRecord(root)
    assert.deepEqual(verify.unit, { status: 'green', exitCode: 0, counts: { passed: 12, failed: 0 } })
    assert.deepEqual(verify.e2e, { status: 'failed', passed: false })
    assert.equal('exitCode' in verify.e2e, false)
    assert.deepEqual(verify.typecheck, { ran: true, exitCode: 0, passed: true })
    assert.equal(verify.lint, null)
    assert.equal(verify.build, null)
  })
})

test('run evidence — a skipped verification writes a record of nulls', async () => {
  await withRepo(async root => {
    write(root, 'lib/a.mjs', 'export const a = 7\n')
    const skipped = { context: 'final', skipped: [], unit: null, e2e: null, coverage: null, typecheck: null, lint: null, build: null, runId: RUN_ID }
    const result = await run(root, { workDir: workDirOf(root, skipped) })
    assert.equal(result.written, true, result.reason)
    const { verify } = readRecord(root)
    for (const key of ['unit', 'e2e', 'typecheck', 'lint', 'build']) assert.equal(verify[key], null, key)
  })
})

test('run evidence — a unit status of red-pre-existing is kept as the judge gave it', async () => {
  await withRepo(async root => {
    write(root, 'lib/a.mjs', 'export const a = 8\n')
    const verdict = finalVerdict({ unit: { status: 'red-pre-existing', exitCode: 1, counts: { passed: 10, failed: 2 } } })
    const result = await run(root, { workDir: workDirOf(root, verdict) })
    assert.equal(result.written, true, result.reason)
    assert.equal(readRecord(root).verify.unit.status, 'red-pre-existing')
  })
})

test('run evidence — redProof is the counts of a judged proof, and null when there is none or it is not judged yet', async () => {
  await withRepo(async root => {
    write(root, 'lib/a.mjs', 'export const a = 9\n')
    const judged = {
      redProof: {
        wave: 1,
        files: [
          { path: 'test/a.test.mjs', outcome: 'red' },
          { path: 'test/b.test.mjs', outcome: 'red' },
          { path: 'test/c.test.mjs', outcome: 'passes' }
        ],
        leftOut: [],
        skipped: null
      }
    }
    const withProof = await run(root, { state: judged })
    assert.equal(withProof.written, true, withProof.reason)
    assert.deepEqual(readRecord(root).redProof, { red: 2, passes: 1, notShown: 0, couldNotRun: 0, unproven: 0 })

    for (const [name, state] of [
      ['an empty state', {}],
      ['a proof planned and not judged', { redProof: { wave: 1, observed: ['test/a.test.mjs'] } }]
    ]) {
      const again = await run(root, { state })
      assert.equal(again.written, true, `${name}: ${again.reason}`)
      assert.equal(readRecord(root).redProof, null, name)
    }
  })
})

// --- what stops a record, and is said ---------------------------------------------------

async function refusal(root, overrides) {
  const before = existsSync(join(root, 'openspec'))
  const result = await run(root, overrides)
  assert.equal(result.written, false)
  assert.equal(typeof result.reason, 'string')
  assert.ok(result.reason.length > 0)
  assert.equal(result.path ?? null, null)
  // No partial file, and no evidence directory the refusal had to make.
  const dir = join(root, 'openspec/changes', CHANGE, 'evidence')
  assert.ok(!existsSync(dir) || readdirSync(dir).length === 0, 'a partial file was left behind')
  assert.equal(existsSync(join(root, 'openspec')), before)
  return result
}

test('run evidence — one path over the bound writes nothing and names the count and the bound', async () => {
  await withRepo(async root => {
    const bound = LIMITS.maxEvidencePaths
    assert.ok(Number.isInteger(bound) && bound > 0, 'LIMITS.maxEvidencePaths is a positive integer')
    for (let i = 0; i < bound + 1; i += 1) write(root, `gen/f${i}.txt`, `${i}\n`)
    const result = await refusal(root, {})
    assert.ok(result.reason.includes(String(bound + 1)), result.reason)
    assert.ok(result.reason.includes(String(bound)), result.reason)
  })
})

test('run evidence — a manifest with no start commit writes nothing and says the start commit is not known', async () => {
  await withRepo(async root => {
    write(root, 'lib/a.mjs', 'export const a = 10\n')
    const result = await refusal(root, { manifest: manifestOf(root, { startSha: null }) })
    assert.match(result.reason, /start commit/i)
  })
})

test('run evidence — a stored verdict that is absent, or another run’s, writes nothing', async () => {
  await withRepo(async root => {
    write(root, 'lib/a.mjs', 'export const a = 11\n')
    const absent = await refusal(root, { workDir: workDirOf(root, null) })
    assert.match(absent.reason, /final verdict/i)
    const other = await refusal(root, { workDir: workDirOf(root, finalVerdict({ runId: 'run-someone-else' })) })
    assert.match(other.reason, /final verdict/i)
    const noId = await refusal(root, { workDir: workDirOf(root, finalVerdict({ runId: undefined })) })
    assert.match(noId.reason, /final verdict/i)
  })
})

test('run evidence — a git that fails writes nothing, quotes git, and never reports an empty list', async () => {
  await withRepo(async root => {
    write(root, 'lib/a.mjs', 'export const a = 12\n')
    const deps = {
      gitText: () => {
        throw new Error('fatal: git exploded on purpose')
      }
    }
    const result = await refusal(root, { deps })
    assert.match(result.reason, /git exploded on purpose/)
  })
})

test('run evidence — a change directory that cannot be written writes nothing, names the file, and throws nothing', async () => {
  await withRepo(async root => {
    write(root, 'lib/a.mjs', 'export const a = 13\n')
    // A file where the evidence directory has to go.
    write(root, `openspec/changes/${CHANGE}/evidence`, 'not a directory\n')
    const { writeRunEvidence } = await evidenceModule()
    let result
    assert.doesNotThrow(() => {
      result = writeRunEvidence({ root, manifest: manifestOf(root), state: {}, workDir: workDirOf(root) })
    })
    result = await result
    assert.equal(result.written, false)
    assert.match(result.reason, /evidence/)
    assert.equal(readFileSync(join(root, `openspec/changes/${CHANGE}/evidence`), 'utf8'), 'not a directory\n')
    assert.deepEqual(readdirSync(join(root, 'openspec/changes', CHANGE)), ['evidence'])
  })
})

// =============================================================================
// what is the person's and not the run's (PR #59 review, M2 and M5)
// =============================================================================

const listedIn = root => readRecord(root).paths.map(p => p.path)

/** A run that starts now, over whatever the tree holds: its manifest, as `run start` builds it. */
async function startRun(root, { prior = null, change = CHANGE, ...overrides } = {}) {
  const { untrackedAtStart } = await evidenceModule()
  const manifest = manifestOf(root, { change, ...overrides })
  return { ...manifest, untracked: untrackedAtStart(root, manifest, prior) }
}

test('run evidence — a file untracked before the run is not listed, and a file the run creates is', async () => {
  await withRepo(async root => {
    write(root, 'notes/salary.txt', 'mine\n')
    const manifest = await startRun(root)
    assert.deepEqual(manifest.untracked, { paths: ['notes/salary.txt'], reason: null })
    write(root, 'lib/new.mjs', 'export {}\n')
    write(root, 'lib/a.mjs', 'export const a = 20\n')
    const result = await run(root, { manifest })
    assert.equal(result.written, true, result.reason)
    const text = readFileSync(join(root, recordPath()), 'utf8')
    assert.deepEqual(listedIn(root), ['lib/a.mjs', 'lib/new.mjs'])
    assert.ok(!text.includes('salary'), 'the name is nowhere in the committed file')
    assert.ok(!text.includes(blobOf(root, 'notes/salary.txt')), 'nor is its digest')
    assert.match(result.note, /\b1 file\(s\) untracked before the run/)
    assert.ok(!result.note.includes('salary'), 'the note counts and names nothing')
  })
})

test('run evidence — an untracked file with a secret’s name is not listed, whenever it appeared; a template and a tracked one are', async () => {
  await withRepo(async root => {
    write(root, 'config/.env', 'TRACKED=1\n')
    commitAll(root, 'a tracked .env')
    write(root, '.env', 'KEY=before\n')
    const manifest = await startRun(root, { startSha: git(root, 'rev-parse', 'HEAD') })
    write(root, '.env.local', 'KEY=during\n')
    write(root, 'certs/server.pem', 'pem\n')
    write(root, 'certs/staged.key', 'key\n')
    git(root, 'add', '-N', 'certs/staged.key')
    write(root, '.env.example', 'KEY=\n')
    write(root, 'config/.env', 'TRACKED=2\n')
    // A task that says it wrote one does not bring it back.
    const result = await run(root, { manifest, state: { reportedPaths: { 1.1: ['.env.local'] } } })
    assert.equal(result.written, true, result.reason)
    assert.deepEqual(listedIn(root), ['.env.example', 'config/.env'])
    assert.match(result.note, /\b4 new file\(s\) with a secret's name/)
  })
})

test('run evidence — a file untracked before the run is listed when a task reports it, and so are the change’s own artifacts', async () => {
  await withRepo(async root => {
    write(root, 'lib/draft.mjs', 'export const draft = 1\n')
    write(root, 'docs/notes/compound.md', '| note |\n')
    write(root, `openspec/changes/${CHANGE}/tasks.md`, '- [ ] 1.1 Do it\n')
    const manifest = await startRun(root, { notesPath: 'docs/notes/compound.md' })
    write(root, 'lib/draft.mjs', 'export const draft = 2\n')
    const result = await run(root, { manifest, state: { reportedPaths: { 1.1: ['./lib/draft.mjs'] } } })
    assert.equal(result.written, true, result.reason)
    assert.deepEqual(listedIn(root), ['docs/notes/compound.md', 'lib/draft.mjs', `openspec/changes/${CHANGE}/tasks.md`])
    assert.equal(result.note, null, 'nothing was left out, so nothing is said')
  })
})

test('run evidence — a run that follows one of its change that committed nothing lists what that run created', async () => {
  await withRepo(async root => {
    write(root, 'mine.txt', 'mine\n')
    const halted = { ...(await startRun(root)), halted: 'the suite is red', commit: null }
    write(root, 'lib/from-the-halted-run.mjs', 'export {}\n')

    const again = await startRun(root, { prior: halted })
    assert.deepEqual(again.untracked.paths, ['mine.txt'])
    const result = await run(root, { manifest: again })
    assert.equal(result.written, true, result.reason)
    assert.deepEqual(listedIn(root), ['lib/from-the-halted-run.mjs'])

    // The head moved after the halt (a rebase, a fix committed by hand): the list is still the halted run's.
    assert.deepEqual((await startRun(root, { prior: { ...halted, startSha: 'f'.repeat(40) } })).untracked.paths, ['mine.txt'])
    // So is the list of a run told not to commit, until the person commits its work.
    const noCommit = { ...halted, halted: null, commitSkipped: true }
    assert.deepEqual((await startRun(root, { prior: noCommit })).untracked.paths, ['mine.txt'])

    // Any other prior run says nothing about what is untracked now.
    for (const [name, prior] of [
      ['committed', { ...halted, commit: { ok: true, sha: 'abc1234' } }],
      ['told not to commit, and committed by hand since', { ...noCommit, startSha: 'f'.repeat(40) }],
      ['another change', { ...halted, change: 'other-change' }],
      ['an older release', { ...halted, untracked: undefined }]
    ]) {
      assert.deepEqual((await startRun(root, { prior })).untracked.paths.filter(p => !p.startsWith('openspec/')), ['lib/from-the-halted-run.mjs', 'mine.txt'], name)
    }
  })
})

test('run evidence — the run’s own work files are not listed in a repository that does not ignore them', async () => {
  await withRepo(async root => {
    write(root, '.gitignore', 'node_modules/\n')
    const startSha = commitAll(root, 'ignore no run state')
    const manifest = await startRun(root, { startSha })
    write(root, 'lib/a.mjs', 'export const a = 21\n')
    const result = await run(root, { manifest })
    assert.equal(result.written, true, result.reason)
    assert.deepEqual(listedIn(root), ['lib/a.mjs'])
    assert.equal(result.note, null)
  })
})

test('run evidence — when what was untracked at the start is not known, nothing is written and the reason is said', async () => {
  await withRepo(async root => {
    write(root, 'lib/a.mjs', 'export const a = 22\n')
    const { untrackedAtStart } = await evidenceModule()
    const failing = {
      gitText: () => {
        throw new Error('fatal: git exploded at the start')
      }
    }
    const untracked = untrackedAtStart(root, manifestOf(root), null, failing)
    assert.equal(untracked.paths, null)
    const failed = await refusal(root, { manifest: manifestOf(root, { untracked }) })
    assert.match(failed.reason, /untracked before this run/)
    assert.match(failed.reason, /git exploded at the start/)
    const older = await refusal(root, { manifest: manifestOf(root, { untracked: undefined }) })
    assert.match(older.reason, /untracked before this run/)
  })
})

test('run evidence — more untracked files at the start than the bound is not a list, and names the count and the bound', async () => {
  await withRepo(async root => {
    const bound = LIMITS.maxEvidencePaths
    for (let i = 0; i < bound + 1; i += 1) write(root, `gen/f${i}.txt`, `${i}\n`)
    const { untracked } = await startRun(root)
    assert.equal(untracked.paths, null)
    assert.ok(untracked.reason.includes(String(bound + 1)) && untracked.reason.includes(String(bound)), untracked.reason)
  })
})

test('run evidence — a change or a run id that is not one name writes nothing anywhere', async () => {
  await withRepo(async root => {
    write(root, 'lib/a.mjs', 'export const a = 23\n')
    const before = git(root, 'status', '--porcelain', '--untracked-files=all')
    for (const [overrides, reason] of [
      [{ change: '../../outside' }, /change/],
      [{ change: 'archive' }, /change/],
      [{ runId: '../../../outside' }, /run id/],
      [{ runId: 'a/b' }, /run id/]
    ]) {
      const verdict = finalVerdict({ runId: overrides.runId ?? RUN_ID })
      const result = await refusal(root, { manifest: manifestOf(root, overrides), workDir: workDirOf(root, verdict) })
      assert.match(result.reason, reason)
      assert.equal(git(root, 'status', '--porcelain', '--untracked-files=all'), before, JSON.stringify(overrides))
      assert.ok(!existsSync(join(root, '..', 'outside.json')) && !existsSync(join(root, 'outside.json')))
    }
  })
})

// =============================================================================
// placePaths — which record decides a path
// =============================================================================

const rec = (runId, writtenAt, paths, extra = {}) => ({ runId, change: CHANGE, writtenAt, paths, ...extra })
const BLOB_A = 'a'.repeat(40)
const BLOB_B = 'b'.repeat(40)
const BLOB_C = 'c'.repeat(40)

test('run evidence — placePaths: the newest record that lists a path decides it', async () => {
  const { placePaths } = await evidenceModule()
  const older = rec('run-1', '2026-12-01T00:00:00.000Z', [{ path: 'lib/a.mjs', blob: BLOB_A }])
  const newer = rec('run-2', '2026-12-02T00:00:00.000Z', [{ path: 'lib/a.mjs', blob: BLOB_B }])
  for (const records of [[older, newer], [newer, older]]) {
    const placed = placePaths(records, ['lib/a.mjs'], { 'lib/a.mjs': BLOB_B })
    assert.deepEqual(placed.counts, { verified: 1, changedSince: 0, unrecorded: 0 })
    assert.equal(placed.paths.find(p => p.path === 'lib/a.mjs').runId, 'run-2')
  }
})

test('run evidence — placePaths: equal times are decided by the greater run id, in either input order', async () => {
  const { placePaths } = await evidenceModule()
  const at = '2026-12-01T00:00:00.000Z'
  const low = rec('run-a', at, [{ path: 'lib/a.mjs', blob: BLOB_A }])
  const high = rec('run-b', at, [{ path: 'lib/a.mjs', blob: BLOB_B }])
  for (const records of [[low, high], [high, low]]) {
    const placed = placePaths(records, ['lib/a.mjs'], { 'lib/a.mjs': BLOB_B })
    assert.equal(placed.paths.find(p => p.path === 'lib/a.mjs').runId, 'run-b')
    assert.deepEqual(placed.counts, { verified: 1, changedSince: 0, unrecorded: 0 })
  }
})

test('run evidence — placePaths: equal blobs, and a deleted path absent at the head, read verified', async () => {
  const { placePaths } = await evidenceModule()
  const records = [
    rec('run-1', '2026-12-01T00:00:00.000Z', [
      { path: 'lib/a.mjs', blob: BLOB_A },
      { path: 'lib/old.mjs', blob: null }
    ])
  ]
  const placed = placePaths(records, ['lib/a.mjs', 'lib/old.mjs'], { 'lib/a.mjs': BLOB_A })
  assert.deepEqual(placed.counts, { verified: 2, changedSince: 0, unrecorded: 0 })
})

test('run evidence — placePaths: different blobs read changed since, no record reads unrecorded, and the counts sum to the diff', async () => {
  const { placePaths } = await evidenceModule()
  const records = [
    rec('run-1', '2026-12-01T00:00:00.000Z', [
      { path: 'lib/a.mjs', blob: BLOB_A },
      { path: 'lib/b.mjs', blob: BLOB_A },
      { path: 'lib/gone.mjs', blob: null }
    ])
  ]
  const diff = ['lib/a.mjs', 'lib/b.mjs', 'lib/gone.mjs', 'docs/note.md']
  // gone.mjs was recorded deleted and is present at the head: that differs.
  const placed = placePaths(records, diff, { 'lib/a.mjs': BLOB_A, 'lib/b.mjs': BLOB_C, 'lib/gone.mjs': BLOB_A, 'docs/note.md': BLOB_B })
  const state = path => placed.paths.find(p => p.path === path).state
  assert.equal(state('lib/a.mjs'), 'verified')
  assert.equal(state('lib/b.mjs'), 'changed since')
  assert.equal(state('lib/gone.mjs'), 'changed since')
  assert.equal(state('docs/note.md'), 'unrecorded')
  assert.equal(placed.paths.find(p => p.path === 'docs/note.md').runId ?? null, null)
  assert.deepEqual(placed.counts, { verified: 1, changedSince: 2, unrecorded: 1 })
  const sum = placed.counts.verified + placed.counts.changedSince + placed.counts.unrecorded
  assert.equal(sum, diff.length)
})

// =============================================================================
// checkEvidence — the one reader of records, over git objects
// =============================================================================

/**
 * Commit `files` (path -> text, null deletes) and a record listing them on the current branch.
 * Each listed path carries the blob git gives the file at that moment.
 */
function shipCommit(root, { change = CHANGE, runId, writtenAt, files, archived = null, unit = 'green', e2e = null, listed, mutate }) {
  for (const [path, body] of Object.entries(files)) {
    if (body === null) rmSync(join(root, path), { force: true })
    else write(root, path, body)
  }
  const paths = (listed || Object.keys(files)).map(path => ({ path, blob: blobOf(root, path) }))
  const record = {
    schema: 'interlock.run-evidence/1',
    runId,
    change,
    base: git(root, 'rev-parse', 'HEAD'),
    writtenAt,
    cliVersion: '0.0.0-test',
    review: false,
    strict: false,
    verify: { unit: unit ? { status: unit, exitCode: 0, counts: {} } : null, typecheck: null, lint: null, build: null, e2e: e2e ? { status: e2e, passed: e2e === 'passed' } : null },
    redProof: null,
    paths
  }
  const rel = archived ? `openspec/changes/archive/${archived}-${change}/evidence/${runId}.json` : recordPath(change, runId)
  write(root, rel, `${JSON.stringify(mutate ? mutate(record) : record, null, 2)}\n`)
  return { sha: commitAll(root, `ship ${runId}`), rel }
}

async function check(root, { base = 'main', head = 'HEAD', gitTextFn = gitText } = {}) {
  const { checkEvidence } = await evidenceModule()
  return checkEvidence({ root, base, head, gitText: gitTextFn })
}

test('run evidence — checkEvidence: a branch whose only commit holds a record reads every path verified', async () => {
  await withRepo(async root => {
    const baseSha = git(root, 'rev-parse', 'HEAD')
    git(root, 'checkout', '-q', '-b', 'feature')
    shipCommit(root, { runId: 'run-1', writtenAt: '2026-12-01T00:00:00.000Z', files: { 'lib/a.mjs': 'export const a = 2\n', 'lib/new.mjs': 'export {}\n' }, e2e: 'failed' })
    const result = await check(root)
    assert.equal(result.schema, 'interlock.evidence-check/1')
    assert.equal(result.checked, true)
    assert.equal(result.reason, null)
    assert.equal(result.mergeBase, baseSha)
    assert.equal(result.head, git(root, 'rev-parse', 'HEAD'))
    assert.equal(typeof result.base, 'string')
    assert.deepEqual(result.counts, { verified: 2, changedSince: 0, unrecorded: 0 })
    assert.deepEqual(result.notVerified, [])
    assert.deepEqual(result.unreadable, [])
    assert.deepEqual(result.runs, [{ runId: 'run-1', change: CHANGE, unit: 'green', e2e: 'failed' }])
  })
})

test('run evidence — checkEvidence: a file edited after the run reads changed since, and a hand-made file unrecorded', async () => {
  await withRepo(async root => {
    git(root, 'checkout', '-q', '-b', 'feature')
    shipCommit(root, { runId: 'run-1', writtenAt: '2026-12-01T00:00:00.000Z', files: { 'lib/a.mjs': 'export const a = 2\n', 'lib/b.mjs': 'export const b = 1\n' } })
    write(root, 'lib/a.mjs', 'export const a = 3 // fix round\n')
    write(root, 'docs/note.md', 'by hand\n')
    commitAll(root, 'by hand')
    const result = await check(root)
    assert.deepEqual(result.counts, { verified: 1, changedSince: 1, unrecorded: 1 })
    assert.deepEqual(
      result.notVerified.map(n => [n.path, n.state, n.runId]).sort(),
      [
        ['docs/note.md', 'unrecorded', null],
        ['lib/a.mjs', 'changed since', 'run-1']
      ]
    )
  })
})

test('run evidence — checkEvidence: a record the merge base already holds covers nothing, even when its blob matches', async () => {
  await withRepo(async root => {
    // An earlier run's archived record, already at the merge base, lists lib/a.mjs at v1.
    write(root, 'lib/a.mjs', 'v1\n')
    const earlier = shipCommit(root, { change: 'earlier', runId: 'run-old', writtenAt: '2026-11-01T00:00:00.000Z', archived: '2026-11-02', files: { 'lib/a.mjs': 'v1\n' } })
    assert.ok(earlier.sha)
    // lib/a.mjs moved on afterwards: the merge base holds v0.
    write(root, 'lib/a.mjs', 'v0\n')
    commitAll(root, 'revert to v0')
    git(root, 'checkout', '-q', '-b', 'feature')
    write(root, 'lib/a.mjs', 'v1\n')
    commitAll(root, 'by hand, back to v1')
    const result = await check(root)
    assert.deepEqual(result.counts, { verified: 0, changedSince: 0, unrecorded: 1 })
    assert.deepEqual(result.runs, [])
    assert.ok(!JSON.stringify(result).includes('run-old'), 'the archived run is named')
  })
})

test('run evidence — checkEvidence: a record only moved under archive by the diff covers nothing', async () => {
  await withRepo(async root => {
    const first = shipCommit(root, { runId: 'run-m', writtenAt: '2026-11-01T00:00:00.000Z', files: { 'lib/x.mjs': 'x1\n' } })
    write(root, 'lib/x.mjs', 'x0\n')
    commitAll(root, 'moved on')
    git(root, 'checkout', '-q', '-b', 'feature')
    mkdirSync(join(root, 'openspec/changes/archive/2026-12-01-add-widget/evidence'), { recursive: true })
    git(root, 'mv', first.rel, `openspec/changes/archive/2026-12-01-${CHANGE}/evidence/run-m.json`)
    write(root, 'lib/x.mjs', 'x1\n')
    commitAll(root, 'archive and edit')
    const result = await check(root)
    assert.deepEqual(result.counts, { verified: 0, changedSince: 0, unrecorded: 1 })
    assert.deepEqual(result.runs, [])
  })
})

test('run evidence — checkEvidence: records of two changes the diff brings both count, each with its change', async () => {
  await withRepo(async root => {
    git(root, 'checkout', '-q', '-b', 'feature')
    shipCommit(root, { change: 'first-change', runId: 'run-1', writtenAt: '2026-12-01T00:00:00.000Z', files: { 'lib/one.mjs': '1\n' } })
    shipCommit(root, { change: 'second-change', runId: 'run-2', writtenAt: '2026-12-02T00:00:00.000Z', files: { 'lib/two.mjs': '2\n' }, unit: 'red-pre-existing' })
    const result = await check(root)
    assert.deepEqual(result.counts, { verified: 2, changedSince: 0, unrecorded: 0 })
    assert.deepEqual(
      result.runs.map(r => [r.runId, r.change, r.unit]),
      [
        ['run-2', 'second-change', 'red-pre-existing'],
        ['run-1', 'first-change', 'green']
      ],
      'newest first'
    )
  })
})

test('run evidence — checkEvidence: a record archived with its change under a dated name still counts, with its date taken off', async () => {
  await withRepo(async root => {
    git(root, 'checkout', '-q', '-b', 'feature')
    shipCommit(root, { runId: 'run-1', writtenAt: '2026-12-01T00:00:00.000Z', archived: '2026-12-03', files: { 'lib/a.mjs': 'archived\n' } })
    const result = await check(root)
    assert.deepEqual(result.counts, { verified: 1, changedSince: 0, unrecorded: 0 })
    assert.equal(result.runs.length, 1)
    assert.equal(result.runs[0].change, CHANGE)
  })
})

test('run evidence — checkEvidence: the newest record that lists a path decides it, and a JSON file elsewhere is only a path', async () => {
  await withRepo(async root => {
    git(root, 'checkout', '-q', '-b', 'feature')
    shipCommit(root, { runId: 'run-1', writtenAt: '2026-12-01T00:00:00.000Z', files: { 'lib/a.mjs': 'one\n' } })
    shipCommit(root, { runId: 'run-2', writtenAt: '2026-12-02T00:00:00.000Z', files: { 'lib/a.mjs': 'two\n' } })
    const result = await check(root)
    assert.deepEqual(result.counts, { verified: 1, changedSince: 0, unrecorded: 0 })
    write(root, 'openspec/notes/evidence.json', JSON.stringify({ schema: 'interlock.run-evidence/1' }))
    commitAll(root, 'a json file elsewhere')
    const again = await check(root)
    assert.deepEqual(again.counts, { verified: 1, changedSince: 0, unrecorded: 1 })
    assert.deepEqual(again.notVerified.map(n => n.path), ['openspec/notes/evidence.json'])
  })
})

test('run evidence — checkEvidence: a record that is not well formed is named and covers nothing', async () => {
  await withRepo(async root => {
    git(root, 'checkout', '-q', '-b', 'feature')
    const bad = {
      'run-notjson': () => 'this is not json',
      'run-schema': r => ({ ...r, schema: 'interlock.run-evidence/2' }),
      'run-notime': r => ({ ...r, writtenAt: undefined }),
      'run-badtime': r => ({ ...r, writtenAt: 'last tuesday' }),
      'run-changemismatch': r => ({ ...r, change: 'some-other-change' }),
      'run-idmismatch': r => ({ ...r, runId: 'run-someone-else' })
    }
    write(root, 'lib/z.mjs', 'z\n')
    for (const [runId, mutate] of Object.entries(bad)) {
      const record = {
        schema: 'interlock.run-evidence/1',
        runId,
        change: CHANGE,
        base: git(root, 'rev-parse', 'HEAD'),
        writtenAt: '2026-12-01T00:00:00.000Z',
        cliVersion: 'x',
        review: false,
        strict: false,
        verify: { unit: null, typecheck: null, lint: null, build: null, e2e: null },
        redProof: null,
        paths: [{ path: 'lib/z.mjs', blob: blobOf(root, 'lib/z.mjs') }]
      }
      const out = mutate(record)
      write(root, recordPath(CHANGE, runId), typeof out === 'string' ? out : JSON.stringify(out))
    }
    commitAll(root, 'six bad records')
    const result = await check(root)
    assert.equal(result.checked, true)
    assert.deepEqual(result.counts, { verified: 0, changedSince: 0, unrecorded: 1 })
    assert.deepEqual(result.runs, [])
    assert.equal(result.unreadable.length, Object.keys(bad).length)
    for (const entry of result.unreadable) {
      assert.equal(typeof entry.reason, 'string')
      assert.ok(entry.reason.length > 0)
      assert.ok(Object.keys(bad).some(id => entry.file.includes(id)), entry.file)
    }
  })
})

test('run evidence — checkEvidence: a record over the byte bound is named, never loaded, and costs no other record', async () => {
  await withRepo(async root => {
    git(root, 'checkout', '-q', '-b', 'feature')
    shipCommit(root, { runId: 'run-1', writtenAt: '2026-12-01T00:00:00.000Z', files: { 'lib/a.mjs': 'one\n' } })
    const huge = shipCommit(root, { runId: 'run-2', writtenAt: '2026-12-02T00:00:00.000Z', files: { 'lib/b.mjs': 'two\n' } })
    write(root, huge.rel, JSON.stringify({ ...readRecord(root, huge.rel), padding: 'x'.repeat(LIMITS.maxEvidenceRecordBytes) }))
    commitAll(root, 'pad the record')
    const sha = git(root, 'rev-parse', `HEAD:${huge.rel}`)
    const { checkEvidence } = await evidenceModule()
    const loaded = []
    const result = checkEvidence({
      root,
      base: 'main',
      head: 'HEAD',
      gitText: (at, args, options) => {
        if (args[0] === 'cat-file') loaded.push(args[2])
        return gitText(at, args, options)
      }
    })
    assert.equal(result.checked, true, result.reason)
    assert.deepEqual(result.runs.map(r => r.runId), ['run-1'])
    assert.deepEqual(result.counts, { verified: 1, changedSince: 0, unrecorded: 1 })
    assert.deepEqual(result.unreadable.map(u => u.file), [huge.rel])
    assert.ok(result.unreadable[0].reason.includes(String(LIMITS.maxEvidenceRecordBytes)), result.unreadable[0].reason)
    assert.ok(!loaded.includes(sha), 'the record over the bound was read')
  })
})

test('run evidence — checkEvidence: a git that fails gives checked false with the reason, null counts and empty lists', async () => {
  await withRepo(async root => {
    const result = await check(root, {
      gitTextFn: () => {
        throw new Error('fatal: no merge base on purpose')
      }
    })
    assert.equal(result.schema, 'interlock.evidence-check/1')
    assert.equal(result.checked, false)
    assert.match(result.reason, /no merge base on purpose/)
    assert.equal(result.counts, null)
    assert.deepEqual(result.notVerified, [])
    assert.deepEqual(result.runs, [])
    assert.deepEqual(result.unreadable, [])
  })
})

test('run evidence — checkEvidence: an empty diff, and a diff of records alone, read three zeros', async () => {
  await withRepo(async root => {
    git(root, 'checkout', '-q', '-b', 'feature')
    const empty = await check(root)
    assert.deepEqual(empty.counts, { verified: 0, changedSince: 0, unrecorded: 0 })
    shipCommit(root, { runId: 'run-1', writtenAt: '2026-12-01T00:00:00.000Z', files: {}, listed: [] })
    const recordsOnly = await check(root)
    assert.deepEqual(recordsOnly.counts, { verified: 0, changedSince: 0, unrecorded: 0 })
    assert.equal(recordsOnly.runs.length, 1)
  })
})

test('run evidence — checkEvidence: reads git objects at the head, not the tree on disk', async () => {
  await withRepo(async root => {
    git(root, 'checkout', '-q', '-b', 'feature')
    shipCommit(root, { runId: 'run-1', writtenAt: '2026-12-01T00:00:00.000Z', files: { 'lib/a.mjs': 'two\n' } })
    const before = await check(root)
    write(root, 'lib/a.mjs', 'uncommitted edit\n')
    write(root, recordPath(CHANGE, 'run-uncommitted'), '{}\n')
    const after = await check(root)
    assert.deepEqual(after, before)
  })
})

// =============================================================================
// a release review's findings: what a restart keeps, and what a record must say
// =============================================================================

test('run evidence — a file the person makes after a halt is not listed by the run that resumes, and the halted run’s work still is', async () => {
  await withRepo(async root => {
    const { untrackedSeen } = await evidenceModule()
    write(root, 'mine.txt', 'mine\n')
    const first = await startRun(root)
    write(root, 'lib/from-the-halted-run.mjs', 'export {}\n')
    // The close notes what is untracked when the run stops.
    const halted = { ...first, halted: 'the suite is red', commit: null, untrackedSeen: untrackedSeen(root, first) }
    assert.deepEqual(halted.untrackedSeen, ['lib/from-the-halted-run.mjs', 'mine.txt'])

    write(root, 'personal-notes.txt', 'after the halt\n')
    const again = await startRun(root, { prior: halted })
    assert.deepEqual(again.untracked.paths, ['mine.txt', 'personal-notes.txt'])
    const result = await run(root, { manifest: again })
    assert.equal(result.written, true, result.reason)
    assert.deepEqual(listedIn(root), ['lib/from-the-halted-run.mjs'])
    const text = readFileSync(join(root, recordPath()), 'utf8')
    assert.ok(!text.includes('personal-notes'), 'the name is nowhere in the committed file')
    assert.ok(!text.includes(blobOf(root, 'personal-notes.txt')), 'nor is its digest')
    assert.match(result.note, /\b2 file\(s\) untracked before the run/)

    // What the earlier run saw is not known: nothing untracked now is taken as its work.
    const unknown = await startRun(root, { prior: { ...halted, untrackedSeen: null } })
    assert.deepEqual(unknown.untracked.paths.filter(p => !p.startsWith('openspec/')), ['lib/from-the-halted-run.mjs', 'mine.txt', 'personal-notes.txt'])
  })
})

test('run evidence — untrackedSeen: the list now, without the run’s work files and the change’s directory; null when git fails', async () => {
  await withRepo(async root => {
    const { untrackedSeen } = await evidenceModule()
    write(root, 'b.txt', 'b\n')
    write(root, 'a.txt', 'a\n')
    write(root, `openspec/changes/${CHANGE}/tasks.md`, '- [ ] 1.1\n')
    write(root, '.claude/ship/run.json', '{}\n')
    assert.deepEqual(untrackedSeen(root, manifestOf(root)), ['a.txt', 'b.txt'])
    const failing = { gitText: () => { throw new Error('git is gone') } }
    assert.equal(untrackedSeen(root, manifestOf(root), failing), null)
  })
})

test('run evidence — placePaths: an entry with no blob, or one that is not an object id, is never verified', async () => {
  const { placePaths } = await evidenceModule()
  const record = rec('run-1', '2026-12-01T00:00:00.000Z', [{ path: 'lib/gone.mjs' }, { path: 'lib/odd.mjs', blob: 'yes' }, { path: 'lib/undef.mjs', blob: undefined }])
  const placed = placePaths([record], ['lib/gone.mjs', 'lib/odd.mjs', 'lib/undef.mjs'], { 'lib/odd.mjs': 'yes' })
  assert.deepEqual(placed.counts, { verified: 0, changedSince: 3, unrecorded: 0 })
})

test('run evidence — checkEvidence: a record with an entry that has no blob, a blob that is no object id, no path or a path twice is unreadable and covers nothing', async () => {
  await withRepo(async root => {
    git(root, 'checkout', '-q', '-b', 'feature')
    const blob = () => blobOf(root, 'lib/a.mjs')
    const bad = {
      'run-noblob': r => ({ ...r, paths: [{ path: 'lib/old.mjs' }] }),
      'run-badblob': r => ({ ...r, paths: [{ path: 'lib/a.mjs', blob: 'deleted' }] }),
      'run-nopath': r => ({ ...r, paths: [{ blob: null }] }),
      'run-notobject': r => ({ ...r, paths: ['lib/a.mjs'] }),
      'run-twice': r => ({ ...r, paths: [{ path: 'lib/a.mjs', blob: blob() }, { path: 'lib/a.mjs', blob: null }] })
    }
    let at = 1
    for (const [runId, mutate] of Object.entries(bad)) {
      shipCommit(root, { runId, writtenAt: `2026-12-0${at++}T00:00:00.000Z`, files: { 'lib/a.mjs': 'export const a = 2\n', 'lib/old.mjs': null }, mutate })
    }
    const result = await check(root)
    assert.equal(result.checked, true)
    assert.deepEqual(result.counts, { verified: 0, changedSince: 0, unrecorded: 2 })
    assert.deepEqual(result.runs, [])
    assert.deepEqual(result.unreadable.map(u => u.file).sort(), Object.keys(bad).map(id => recordPath(CHANGE, id)).sort())
    for (const u of result.unreadable) assert.match(u.reason, /^paths\[\d\] /)
  })
})
