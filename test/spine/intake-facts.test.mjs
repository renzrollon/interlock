// `lib/intake-facts.mjs` — the facts the change tier is read from (change
// record-the-tier-and-lane-a-change-would-take, task 1.4); task 2.3 turns it green.
//
// The module is read through `await import`, so a missing file fails each test on its own.
// Every test builds what it reads in a temporary directory, with no network; a test that
// needs git builds a scratch repository with this file's own git environment. Tests assert
// tokens and fields, never a whole sentence.
//
// The shape of a facts object is the one `lib/change-tier.mjs` reads (test/spine/change-tier.test.mjs):
//   { basis, width: {..., wide} | null, capabilities, tasks, sourceLines, sourceFiles,
//     devopsPaths, humanPaths, riskClass, paths, reasons }
// `paths` is the list the counts were made over (null when none is named). `reasons` maps a
// fact to why it is null: `reasons.sourceFiles`, `reasons.sourceLines`, `reasons.devopsPaths`,
// `reasons.humanPaths`, `reasons.width`. An unknown fact is null, never 0.
//
//   factsFromChange(root, name, { readAtRef })      basis 'planned', the review policy read at HEAD
//   factsFromMergeInput(root, name, input)          basis 'diff', from `input.diff`,
//                                                   `input.reviewPolicy` and `input.changedPaths`

import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { assessMergeConfidence } from '../../lib/merge-confidence.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const BIN = join(HERE, '..', '..', 'cli', 'interlock')
const FIXTURES = join(HERE, '..', 'fixtures', 'merge-confidence')
const load = () => import('../../lib/intake-facts.mjs')

const GIT_ENV = {
  ...process.env,
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid',
  GIT_AUTHOR_DATE: '2026-12-01T10:00:00Z',
  GIT_COMMITTER_DATE: '2026-12-01T10:00:00Z',
  GIT_CONFIG_NOSYSTEM: '1'
}

const git = (cwd, args) => execFileSync('git', ['-c', 'commit.gpgsign=false', ...args], { cwd, env: GIT_ENV, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

/** `readAtRef` as the CLI hands it to a gather: `{text}`, `{absent}`, or a throw naming the ref. */
function readAtRef(root, ref, path) {
  try {
    git(root, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  } catch {
    throw new Error(`cannot resolve "${ref}" to a commit`)
  }
  try {
    git(root, ['cat-file', '-e', `${ref}:${path}`])
  } catch {
    return { absent: true }
  }
  return { text: git(root, ['show', `${ref}:${path}`]) }
}

const NAME = 'add-widget'
const ALWAYS_HUMAN = '## Always Human Review\n\n- .github/workflows/\n'

let tmp

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'interlock-intake-facts-')))
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

/**
 * A scratch repository with one commit and, under it, a change whose `tasks.md` names `paths`.
 * `review` is the committed `REVIEW.md` text (null commits none). `git: false` leaves a plain directory.
 */
function scratch({ paths = ['lib/a.mjs', 'lib/b.mjs'], review = null, tasksText = null, useGit = true } = {}) {
  const root = join(tmp, 'repo')
  mkdirSync(root, { recursive: true })
  const dir = join(root, 'openspec', 'changes', NAME)
  mkdirSync(join(dir, 'specs', 'widget'), { recursive: true })
  writeFileSync(join(dir, 'proposal.md'), '# Proposal\n\nAdd a widget.\n')
  writeFileSync(join(dir, 'design.md'), '# Design\n\nA widget.\n')
  writeFileSync(join(dir, 'specs', 'widget', 'spec.md'), '# Delta\n')
  const tasks =
    tasksText ??
    ['# Tasks', '', ...paths.map((p, i) => `- [ ] 1.${i + 1} Edit \`${p}\``)].join('\n') + '\n'
  writeFileSync(join(dir, 'tasks.md'), tasks)
  writeFileSync(join(root, 'README.md'), 'fixture\n')
  if (review !== null) writeFileSync(join(root, 'REVIEW.md'), review)
  if (useGit) {
    git(root, ['init', '-q', '-b', 'main'])
    git(root, ['add', '-A'])
    git(root, ['commit', '-qm', 'base'])
  }
  return root
}

const validateWidth = root => {
  const r = spawnSync(process.execPath, [BIN, 'validate', NAME, '--root', root, '--json'], { encoding: 'utf8' })
  return JSON.parse(r.stdout).width
}

// --- factsFromChange ---------------------------------------------------------------------------

test('intake facts — factsFromChange reads the width interlock validate reports and the paths tasks.md names, each one time', async () => {
  const { factsFromChange } = await load()
  const root = scratch({ tasksText: '# Tasks\n\n- [ ] 1.1 Edit `lib/a.mjs`\n- [ ] 1.2 Edit `lib/b.mjs` and again `lib/a.mjs`\n' })
  const facts = factsFromChange(root, NAME, { readAtRef })
  assert.deepEqual(facts.width, validateWidth(root))
  assert.deepEqual([...facts.paths].sort(), ['lib/a.mjs', 'lib/b.mjs'])
  assert.equal(facts.basis, 'planned')
  assert.equal(facts.sourceLines, null, 'a planned reading has no line count')
  assert.equal(facts.sourceFiles, 2)
  assert.equal(facts.capabilities, facts.width.capabilities)
  assert.equal(facts.tasks, facts.width.tasks)
})

test('intake facts — a tasks.md that names a test file and a doc file counts neither as a source file', async () => {
  const { factsFromChange } = await load()
  const root = scratch({ paths: ['lib/a.mjs', 'test/spine/a.test.mjs', 'docs/guide.md'] })
  const facts = factsFromChange(root, NAME, { readAtRef })
  assert.equal(facts.paths.length, 3)
  assert.equal(facts.sourceFiles, 1)
})

test('intake facts — a workflow file is one devops path, and one human path when REVIEW.md at HEAD lists its directory', async () => {
  const { factsFromChange } = await load()
  const plain = scratch({ paths: ['lib/a.mjs', '.github/workflows/ci.yml'] })
  const one = factsFromChange(plain, NAME, { readAtRef })
  assert.equal(one.devopsPaths, 1)
  assert.equal(one.humanPaths, 0, 'a HEAD with no REVIEW.md lists nothing')
  rmSync(plain, { recursive: true, force: true })

  const listed = scratch({ paths: ['lib/a.mjs', '.github/workflows/ci.yml'], review: ALWAYS_HUMAN })
  const two = factsFromChange(listed, NAME, { readAtRef })
  assert.equal(two.devopsPaths, 1)
  assert.equal(two.humanPaths, 1)
})

test('intake facts — REVIEW.md is read as committed at HEAD: a listed path added to the working copy raises nothing', async () => {
  const { factsFromChange } = await load()
  const root = scratch({ paths: ['lib/a.mjs', 'lib/release/publish.mjs'], review: ALWAYS_HUMAN })
  writeFileSync(join(root, 'REVIEW.md'), `${ALWAYS_HUMAN}- lib/release/\n`)
  const facts = factsFromChange(root, NAME, { readAtRef })
  assert.equal(facts.humanPaths, 0)
})

test('intake facts — a HEAD with no REVIEW.md gives humanPaths 0, and a narrow change leaves no fact a signal needs null', async () => {
  const { factsFromChange } = await load()
  for (const review of [null, ALWAYS_HUMAN]) {
    const root = scratch({ paths: ['lib/a.mjs', 'lib/b.mjs'], review })
    const facts = factsFromChange(root, NAME, { readAtRef })
    assert.equal(facts.humanPaths, 0)
    assert.equal(facts.devopsPaths, 0)
    assert.equal(facts.sourceFiles, 2)
    assert.notEqual(facts.width, null)
    assert.equal(typeof facts.riskClass, 'string')
    rmSync(root, { recursive: true, force: true })
  }
})

test('intake facts — a REVIEW.md at HEAD that does not parse gives humanPaths null with the problem as the reason', async () => {
  const { factsFromChange } = await load()
  const root = scratch({ paths: ['lib/a.mjs', 'lib/b.mjs'], review: '## Always Human Review\n\n- ../outside\n' })
  const facts = factsFromChange(root, NAME, { readAtRef })
  assert.equal(facts.humanPaths, null)
  assert.equal(typeof facts.reasons.humanPaths, 'string')
  assert.ok(facts.reasons.humanPaths.includes('../outside') || /REVIEW\.md/.test(facts.reasons.humanPaths), facts.reasons.humanPaths)
})

test('intake facts — a directory that is not a git repository gives null with that reason, and still gives devopsPaths', async () => {
  const { factsFromChange } = await load()
  const root = scratch({ paths: ['lib/a.mjs', '.github/workflows/ci.yml'], useGit: false })
  const facts = factsFromChange(root, NAME, { readAtRef })
  assert.equal(facts.humanPaths, null)
  assert.equal(facts.sourceFiles, null, 'the source class cannot be told apart without the policy')
  assert.equal(typeof facts.reasons.humanPaths, 'string')
  assert.ok(facts.reasons.humanPaths.length > 0)
  assert.equal(facts.devopsPaths, 1)
  assert.notEqual(facts.width, null)
})

test('intake facts — a tasks.md that names no path gives devopsPaths, humanPaths and the source counts null, and the width still set', async () => {
  const { factsFromChange } = await load()
  const root = scratch({ tasksText: '# Tasks\n\n- [ ] 1.1 Think about it\n- [ ] 1.2 Do it\n' })
  const facts = factsFromChange(root, NAME, { readAtRef })
  assert.equal(facts.devopsPaths, null)
  assert.equal(facts.humanPaths, null)
  assert.equal(facts.sourceFiles, null)
  assert.equal(facts.sourceLines, null)
  assert.deepEqual(facts.width, validateWidth(root))
  assert.equal(facts.basis, 'planned')
})

test('intake facts — factsFromChange never throws and writes nothing, for a change that is not there', async () => {
  const { factsFromChange } = await load()
  const root = scratch()
  let facts
  assert.doesNotThrow(() => {
    facts = factsFromChange(root, 'no-such-change', { readAtRef })
  })
  assert.equal(facts.width, null)
  assert.equal(typeof facts.reasons.width, 'string')
  assert.equal(git(root, ['status', '--porcelain']), '')
})

// --- factsFromMergeInput -----------------------------------------------------------------------

const row = (path, lines) => ({ path, lines, binary: false })

/** The all-observable-green merge input with `files` as its diff. */
function mergeInput(files, policy = {}) {
  const input = JSON.parse(readFileSync(join(FIXTURES, 'all-observable-green.json'), 'utf8'))
  input.diff = {
    base: 'origin/main',
    changedLines: files.reduce((s, f) => s + f.lines, 0),
    changedFiles: files.length,
    binaryFiles: 0,
    paths: files.map(f => f.path),
    renamedFrom: [],
    files
  }
  input.changedPaths = files.map(f => f.path)
  if (policy === null) input.reviewPolicy = null
  else input.reviewPolicy = { ...input.reviewPolicy, sourcePaths: [], sourceProblems: [], ...policy }
  return input
}

const signalEvidence = (input, cls) => {
  const result = assessMergeConfidence(input)
  const entry = result.signals.find(s => s.id === 'diff.shape')
  return { entry, line: (entry.evidence || []).find(l => l.startsWith(`${cls}:`)) }
}

test('intake facts — factsFromMergeInput counts the source lines and files the diff-shape signal counts, on the diff basis', async () => {
  const { factsFromMergeInput } = await load()
  const root = scratch()
  const input = mergeInput([row('lib/a.mjs', 30), row('lib/b.mjs', 12), row('test/spine/a.test.mjs', 500), row('docs/note.md', 40)])
  const facts = factsFromMergeInput(root, NAME, input)
  assert.equal(facts.basis, 'diff')
  assert.equal(facts.sourceLines, 42)
  assert.equal(facts.sourceFiles, 2)
  const { line } = signalEvidence(input, 'source')
  assert.ok(line.includes(`${facts.sourceLines} changed line(s) in ${facts.sourceFiles} file(s)`), line)
  assert.deepEqual(facts.width, validateWidth(root))
})

test('intake facts — factsFromMergeInput reads the devops and always-human paths from the input', async () => {
  const { factsFromMergeInput } = await load()
  const root = scratch()
  const input = mergeInput([row('lib/a.mjs', 3), row('.github/workflows/ci.yml', 4), row('lib/release/publish.mjs', 2)], {
    humanPaths: ['lib/release']
  })
  const facts = factsFromMergeInput(root, NAME, input)
  assert.equal(facts.devopsPaths, 1)
  assert.equal(facts.humanPaths, 1)
})

test('intake facts — a merge input whose Counts as Source section has a problem gives null source counts with that reason, while diff.shape keeps its fallback to the totals', async () => {
  const { factsFromMergeInput } = await load()
  const root = scratch()
  const input = mergeInput([row('lib/a.mjs', 3), row('lib/b.mjs', 4)], { sourceProblems: ['the section is malformed'] })
  const facts = factsFromMergeInput(root, NAME, input)
  assert.equal(facts.sourceLines, null)
  assert.equal(facts.sourceFiles, null)
  assert.ok(String(facts.reasons.sourceLines).includes('the section is malformed'), JSON.stringify(facts.reasons))
  const { entry } = signalEvidence(input, 'source')
  assert.ok(entry.evidence.some(l => l.includes('every changed line and file was counted')), entry.evidence.join('\n'))
})

test('intake facts — a merge input with no review policy leaves human and the source counts unknown, with a reason', async () => {
  const { factsFromMergeInput } = await load()
  const root = scratch()
  const facts = factsFromMergeInput(root, NAME, mergeInput([row('lib/a.mjs', 3)], null))
  assert.equal(facts.humanPaths, null)
  assert.equal(facts.sourceFiles, null)
  assert.equal(typeof facts.reasons.humanPaths, 'string')
})

test('intake facts — a merge input with no diff leaves the source counts unknown, and a change that resolves keeps its width', async () => {
  const { factsFromMergeInput } = await load()
  const root = scratch()
  const input = mergeInput([row('lib/a.mjs', 3)])
  delete input.diff
  const facts = factsFromMergeInput(root, NAME, input)
  assert.equal(facts.basis, 'diff')
  assert.equal(facts.sourceLines, null)
  assert.equal(facts.sourceFiles, null)
  assert.notEqual(facts.width, null)
})

test('intake facts — a merge input for a name that resolves to no change has no width, with a reason, and still counts the diff', async () => {
  const { factsFromMergeInput } = await load()
  const root = scratch()
  const facts = factsFromMergeInput(root, 'no-such-change', mergeInput([row('lib/a.mjs', 3)]))
  assert.equal(facts.width, null)
  assert.equal(typeof facts.reasons.width, 'string')
  assert.equal(facts.sourceFiles, 1)
})

test('intake facts — a merge input that names no change at all reads without throwing', async () => {
  const { factsFromMergeInput } = await load()
  const root = scratch()
  assert.doesNotThrow(() => factsFromMergeInput(root, null, mergeInput([row('lib/a.mjs', 3)])))
  assert.doesNotThrow(() => factsFromMergeInput(root, NAME, undefined))
})

// --- root-level and extensionless infrastructure files (the Astra pre-release review, D4) -------

test('intake facts — a tasks.md naming src/app.js, package.json and Dockerfile counts the two infrastructure files, and the tier rule reads devops', async () => {
  const { factsFromChange } = await load()
  const { readChangeTier } = await import('../../lib/change-tier.mjs')
  const root = scratch({ tasksText: '# Tasks\n\n- [ ] 1.1 Edit `src/app.js`, bump `package.json` and update the Dockerfile.\n' })
  const facts = factsFromChange(root, NAME, { readAtRef })
  assert.deepEqual([...facts.paths].sort(), ['Dockerfile', 'package.json', 'src/app.js'])
  assert.equal(facts.devopsPaths, 2)
  const read = readChangeTier(facts)
  assert.equal(read.signals.devops, true)
  assert.equal(read.tier, 2)
})

test('intake facts — a tasks.md naming only a root-level manifest or a Dockerfile names a path, where it used to name none', async () => {
  const { factsFromChange } = await load()
  for (const [text, path] of [
    ['Bump the version in package.json.', 'package.json'],
    ['Rebuild from ./Dockerfile', 'Dockerfile'],
    ['Pin the base image in services/api/Dockerfile', 'services/api/Dockerfile'],
    ['Add the key to `.env.example`', '.env.example']
  ]) {
    const root = scratch({ tasksText: `# Tasks\n\n- [ ] 1.1 ${text}\n` })
    const facts = factsFromChange(root, NAME, { readAtRef })
    assert.deepEqual(facts.paths, [path], text)
    assert.equal(facts.devopsPaths, 1, text)
    assert.equal(facts.reasons.devopsPaths, null, text)
    rmSync(root, { recursive: true, force: true })
  }
})

test('intake facts — infraNamesIn reads no ordinary prose word, command, identifier or URL as a path', async () => {
  const { infraNamesIn } = await load()
  for (const text of [
    'Think about it, e.g. the lock on the table, then package the app and make it work.',
    'Run docker-compose up and compare the dockerfiles; dockerize the service.',
    'Read `process.env`, call `facts.paths` and `console.log`, and upgrade Node.js to v20.11.',
    'See https://example.com/package.json and https://example.com/docs/Dockerfile for the idea.',
    'Edit README.md, index.js and tasks.md.',
    'Change ../package.json outside the repository.',
    'The environment and the requirements are in the manifest; go mod tidy.'
  ]) {
    assert.deepEqual(infraNamesIn(text), [], text)
  }
  assert.deepEqual(infraNamesIn(null), [])
})

test('intake facts — infraNamesIn leaves dir/name.ext to the shared rule, and a name the two rules both read is counted one time', async () => {
  const { infraNamesIn, factsFromChange } = await load()
  assert.deepEqual(infraNamesIn('Edit `apps/web/package.json` and `.github/workflows/ci.yml`'), [])
  assert.deepEqual(infraNamesIn('Edit package.json, then go.mod, then (Cargo.toml) and "yarn.lock".'), ['package.json', 'go.mod', 'Cargo.toml', 'yarn.lock'])
  const root = scratch({ tasksText: '# Tasks\n\n- [ ] 1.1 Edit `lib/a.mjs` and package.json\n- [ ] 1.2 Edit ./package.json again\n' })
  const facts = factsFromChange(root, NAME, { readAtRef })
  assert.deepEqual([...facts.paths].sort(), ['lib/a.mjs', 'package.json'])
  assert.equal(facts.devopsPaths, 1)
})
