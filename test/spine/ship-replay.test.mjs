// The replay script (change build-eval-cases-from-what-already-shipped, design
// sections 1 to 3, 6, 8, 11, 12, 13 and 16; spec evals/outcome-fixtures).
//
// `evals/ship/replay.mjs` does not exist yet; task 3.1 adds it and turns this
// file green. Every form runs as a process of its own, over scratch
// repositories built here, with no network and no model:
//
//   build [--all | --change <name>... | --fix <commit>...] [--rebuild]
//         [--out <dir>] [--timeout-ms <n>] [--json]
//   check [--case <id>...] [--admit]
//   list [--later-fixes] [--json]
//   export --chronometer --out <dir> [--target <file>]
//
// Contract these tests pin where design.md leaves a detail open (3.1 follows it):
//   - The repository is the git root of the script's working directory, and
//     the state home is INTERLOCK_STATE_HOME (the tests point it at that root).
//     `build --out` defaults to <root>/evals/ship/replay; `check`, `list` and
//     `export` read the cases from there. The export's default target is the
//     package's own declaration, not one in the working directory.
//   - build.json is `{ schema: 'interlock.replay-build/1', entries: [...] }`,
//     each entry `{ id, outcome, reason, type, oracleLines, at }`.
//   - export.json's `notAdmitted` is `{ count, at }`, or `{ count: null,
//     reason }` when there is no build.json: never 0 for "not known".
//   - A printed outcome or reason is a line that begins with its label and is
//     followed by its count ("built: 2", "no test file 1").
//   - A refusal or a diagnosis is printed to stdout or stderr; the tests read
//     both and match tokens, never whole sentences.
//   - `check --admit` measures again from the commit, so a manifest whose
//     recorded hash is not the commit's content does not pass it.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { EVAL_CAPS } from '../../lib/limits.mjs'
import { buildReport } from '../../lib/report.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SCRIPT = join(REPO, 'evals', 'ship', 'replay.mjs')
const DECLARATION = join(REPO, 'evals', 'ship', 'replay', 'chronometer', 'target.json')
const CHRONOMETER_COMMIT = '822525f227d821746c77f11a0b40f6fd9157a1ca'

// A scratch repository is made with the file's own git environment: no global
// or system config, and an identity given by variables, so nothing here reads
// the developer's configuration or signs a commit.
const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}
for (const key of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_COMMON_DIR']) delete GIT_ENV[key]

let tmp
let counter = 0
before(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'replay-script-')))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const fresh = name => {
  const dir = join(tmp, `${name}-${++counter}`)
  mkdirSync(dir)
  return dir
}

const sha256 = text => createHash('sha256').update(text).digest('hex')
const heldOutOf = id => parseInt(sha256(id).slice(0, 8), 16) % 100 < EVAL_CAPS.replayHeldOutPercent

// --- processes --------------------------------------------------------------

function git(cwd, args, date) {
  const env = date ? { ...GIT_ENV, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : GIT_ENV
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env })
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

/** One form of the script, as a process of its own, run from `dir`. */
function replay(dir, args, env = {}) {
  assert.ok(existsSync(SCRIPT), 'evals/ship/replay.mjs does not exist yet')
  const r = spawnSync(process.execPath, [SCRIPT, ...args], {
    cwd: dir,
    encoding: 'utf8',
    env: { ...GIT_ENV, INTERLOCK_STATE_HOME: dir, ...env },
    timeout: 300_000
  })
  const stdout = r.stdout || ''
  const stderr = r.stderr || ''
  return { status: r.status, stdout, stderr, out: `${stdout}\n${stderr}`, error: r.error }
}

const build = (dir, args) => replay(dir, ['build', ...args])
const changes = (...names) => names.flatMap(name => ['--change', name])

// --- reading what a build wrote ----------------------------------------------

const replayDir = dir => join(dir, 'evals', 'ship', 'replay')
const casePath = (dir, id) => join(replayDir(dir), 'cases', `${id}.json`)
const readJson = path => JSON.parse(readFileSync(path, 'utf8'))
const manifestOf = (dir, id) => readJson(casePath(dir, id))
const hasManifest = (dir, id) => existsSync(casePath(dir, id))
const casesOf = dir => (existsSync(join(replayDir(dir), 'cases')) ? readdirSync(join(replayDir(dir), 'cases')).sort() : [])
const retiredOf = dir => (existsSync(join(replayDir(dir), 'retired')) ? readdirSync(join(replayDir(dir), 'retired')).sort() : [])
const buildSummary = (dir, out = replayDir(dir)) => readJson(join(out, 'build.json'))
const entryOf = (summary, id) => summary.entries.find(e => e.id === id)

const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
/** The count printed after a label that begins a line: "built: 2", "no test file 1". */
function countOf(text, label) {
  const re = new RegExp(`^[\\s>*+-]*${escapeRe(label)}[^\\w\\n]{0,12}(\\d+)\\b`, 'i')
  for (const line of text.split('\n')) {
    const m = re.exec(line)
    if (m) return Number(m[1])
  }
  return null
}

function filesUnder(dir) {
  if (!existsSync(dir)) return []
  const found = []
  const walk = current => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = join(current, entry.name)
      if (entry.isDirectory()) walk(full)
      else found.push(relative(dir, full))
    }
  }
  walk(dir)
  return found.sort()
}

// --- building a scratch repository ---------------------------------------------

/** Write, move and remove files, then commit them with a fixed date. Returns the full id. */
function commit(dir, { write = {}, move = [], remove = [] }, subject, date, body) {
  for (const [from, to] of move) {
    mkdirSync(dirname(join(dir, to)), { recursive: true })
    git(dir, ['mv', from, to])
  }
  for (const [path, text] of Object.entries(write)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), text)
  }
  if (Object.keys(write).length) git(dir, ['add', '--', ...Object.keys(write)])
  for (const path of remove) git(dir, ['rm', '-q', '--', path])
  git(dir, ['commit', '-q', '--allow-empty', '-m', subject, ...(body ? ['-m', body] : [])], date)
  return git(dir, ['rev-parse', 'HEAD'])
}

const PROFILE_PATH = '.claude/testing/profile.json'
const profileText = singleFile =>
  JSON.stringify({ version: 1, runner: 'node:test', unit: { command: 'node --test', cwd: '.', single_file: singleFile } }, null, 2) + '\n'
const GOOD_PROFILE = profileText('node --test <path>')
const FAILING_PROFILE = profileText('false <path>')
const SLEEPING_PROFILE = profileText('node -e "setTimeout(() => {}, 4000)" <path>')

const tasksText = items => `# Tasks\n\n${items.map(([done, id, title]) => `- [${done ? 'x' : ' '}] ${id} ${title}`).join('\n')}\n`
const proposalText = (title, source) =>
  `# ${title}\n\n## Why\n\nPeople need ${title.toLowerCase()} so callers stop doing it by hand.\n\n` +
  `## What Changes\n\n- Add \`${source}\` for ${title.toLowerCase()}.\n\n## Impact\n\n- IMPACT-MARKER\n`
function artifacts(name, items, title, source) {
  return {
    [`openspec/changes/${name}/proposal.md`]: proposalText(title, source),
    [`openspec/changes/${name}/tasks.md`]: tasksText(items)
  }
}
const archiveMove = (name, stamp) => [[`openspec/changes/${name}`, `openspec/changes/archive/${stamp}-${name}`]]

const TEST_HEAD = "import { test } from 'node:test'\nimport assert from 'node:assert/strict'\n"
const SRC_GREET = "export const greet = name => 'hello ' + name\n"
const TEST_GREET = `${TEST_HEAD}import { greet } from '../src/greet.mjs'\ntest('greets', () => assert.equal(greet('ann'), 'hello ann'))\n`
const SRC_SHOUT = 'export const shout = text => String(text).toUpperCase()\n'
const TEST_SHOUT = `${TEST_HEAD}import { shout } from '../src/shout.mjs'\ntest('shouts', () => assert.equal(shout('a'), 'A'))\n`
const SRC_CONFIG = "export const configName = 'scratch'\n"
const FIXTURE_INPUT = '{"name":"scratch"}\n'
const TEST_CONFIG =
  `${TEST_HEAD}import { readFileSync } from 'node:fs'\nimport { configName } from '../src/config.mjs'\n` +
  "const input = JSON.parse(readFileSync(new URL('./fixtures/input.json', import.meta.url), 'utf8'))\n" +
  "test('reads its fixture', () => assert.equal(configName, input.name))\n"
const TEST_PASSING = `${TEST_HEAD}test('already passes', () => assert.equal(1 + 1, 2))\n`
const TEST_GONE =
  `${TEST_HEAD}import { existsSync } from 'node:fs'\nimport { gone } from '../src/gone.mjs'\n` +
  "test('the old module is gone', () => {\n  assert.equal(gone, true)\n  assert.equal(existsSync(new URL('../src/old.mjs', import.meta.url)), false)\n})\n"
const SRC_COUNTER = 'export const counter = () => 1\n'
const TEST_COUNTER = `${TEST_HEAD}import { counter } from './counter.mjs'\ntest('counts', () => assert.equal(counter(), 1))\n`
const SRC_SPREAD = 'export const spread = () => 1\n'
const TEST_SPREAD = `${TEST_HEAD}import { spread } from '../src/spread.mjs'\ntest('spreads', () => assert.equal(spread(), 1))\n`

/**
 * One archive's worth of changes, in a scratch repository on `main`:
 *   add-greeter  a feature commit, a follow-up that adds a ticked task, an archive commit
 *   add-config   a test and the fixture it reads
 *   add-docs     source only: no test file
 *   add-passing  a test that already passes at the base
 *   add-gone     a test that needs a deletion the case does not carry
 *   add-lib      a test whose path is outside `test/**`
 *   add-spread   a box ticked by a later commit
 *   add-ghost    never ticked, then archived
 * With `baseProfile` the base tracks a test profile; without it the profile is
 * written to the working tree only, as the repositories this was built from had.
 */
function corpus({ baseProfile }) {
  const dir = fresh(baseProfile ? 'corpus-base' : 'corpus-current')
  git(dir, ['init', '-q', '-b', 'main'])
  const shas = {}
  shas.base = commit(
    dir,
    {
      write: {
        'README.md': 'scratch\n',
        'src/old.mjs': 'export const old = 1\n',
        'src/existing.mjs': 'export const existing = 1\n',
        ...(baseProfile ? { [PROFILE_PATH]: GOOD_PROFILE } : {})
      }
    },
    'chore: base',
    '2026-01-01T12:00:00Z'
  )
  if (!baseProfile) {
    mkdirSync(join(dir, '.claude', 'testing'), { recursive: true })
    writeFileSync(join(dir, PROFILE_PATH), GOOD_PROFILE)
  }

  shas.greeter = commit(
    dir,
    {
      write: {
        ...artifacts('add-greeter', [[true, '1.1', 'Add the greeter'], [true, '1.2', 'Test the greeter']], 'A greeting helper', 'src/greet.mjs'),
        'src/greet.mjs': SRC_GREET,
        'test/greet.test.mjs': TEST_GREET
      }
    },
    'feat(greeter): add the greeter',
    '2026-01-02T12:00:00Z'
  )
  shas.followUp = commit(
    dir,
    {
      write: {
        'openspec/changes/add-greeter/tasks.md': tasksText([
          [true, '1.1', 'Add the greeter'],
          [true, '1.2', 'Test the greeter'],
          [true, '1.3', 'Shout']
        ]),
        'src/shout.mjs': SRC_SHOUT,
        'test/shout.test.mjs': TEST_SHOUT
      }
    },
    'chore(greeter): follow up',
    '2026-01-03T12:00:00Z'
  )
  shas.greeterArchive = commit(dir, { move: archiveMove('add-greeter', '2026-01-04') }, 'chore: archive add-greeter', '2026-01-04T12:00:00Z')

  shas.config = commit(
    dir,
    {
      write: {
        ...artifacts('add-config', [[true, '1.1', 'Add the config']], 'A config name', 'src/config.mjs'),
        'src/config.mjs': SRC_CONFIG,
        'test/fixtures/input.json': FIXTURE_INPUT,
        'test/config.test.mjs': TEST_CONFIG
      }
    },
    'feat(config): add the config name',
    '2026-01-05T12:00:00Z'
  )
  commit(dir, { move: archiveMove('add-config', '2026-01-06') }, 'chore: archive add-config', '2026-01-06T12:00:00Z')

  shas.docs = commit(
    dir,
    { write: { ...artifacts('add-docs', [[true, '1.1', 'Add the docs helper']], 'A docs helper', 'src/docs.mjs'), 'src/docs.mjs': 'export const docs = 1\n' } },
    'feat(docs): add the docs helper',
    '2026-01-07T12:00:00Z'
  )
  shas.passing = commit(
    dir,
    {
      write: {
        ...artifacts('add-passing', [[true, '1.1', 'Add the passing helper']], 'A passing helper', 'src/passing.mjs'),
        'src/passing.mjs': 'export const passing = 1\n',
        'test/passing.test.mjs': TEST_PASSING
      }
    },
    'feat(passing): add the passing helper',
    '2026-01-08T12:00:00Z'
  )
  shas.gone = commit(
    dir,
    {
      write: {
        ...artifacts('add-gone', [[true, '1.1', 'Replace the old module']], 'A replacement', 'src/gone.mjs'),
        'src/gone.mjs': 'export const gone = true\n',
        'test/gone.test.mjs': TEST_GONE
      },
      remove: ['src/old.mjs']
    },
    'feat(gone): replace the old module',
    '2026-01-09T12:00:00Z'
  )
  shas.lib = commit(
    dir,
    {
      write: {
        ...artifacts('add-lib', [[true, '1.1', 'Add the counter']], 'A counter', 'lib/counter.mjs'),
        'lib/counter.mjs': SRC_COUNTER,
        'lib/counter.test.mjs': TEST_COUNTER
      }
    },
    'feat(lib): add the counter',
    '2026-01-10T12:00:00Z'
  )
  shas.spreadFirst = commit(
    dir,
    {
      write: {
        ...artifacts('add-spread', [[true, '1.1', 'Add the spread'], [false, '1.2', 'Document the spread']], 'A spread', 'src/spread.mjs'),
        'src/spread.mjs': SRC_SPREAD,
        'test/spread.test.mjs': TEST_SPREAD
      }
    },
    'feat(spread): add the spread',
    '2026-01-11T12:00:00Z'
  )
  shas.spreadSecond = commit(
    dir,
    { write: { 'openspec/changes/add-spread/tasks.md': tasksText([[true, '1.1', 'Add the spread'], [true, '1.2', 'Document the spread']]) } },
    'chore(spread): tick the second task',
    '2026-01-12T12:00:00Z'
  )
  shas.ghost = commit(
    dir,
    { write: artifacts('add-ghost', [[false, '1.1', 'Never done']], 'A ghost', 'src/ghost.mjs') },
    'chore: plan add-ghost',
    '2026-01-13T12:00:00Z'
  )
  commit(dir, { move: archiveMove('add-ghost', '2026-01-14') }, 'chore: archive add-ghost', '2026-01-14T12:00:00Z')
  shas.tip = commit(dir, {}, 'chore: tip', '2026-01-20T12:00:00Z')
  return { dir, shas }
}

/**
 * Landed runs and the fixes after them: the corpus `list --later-fixes` and
 * `build --fix` are read over. Runs 1 and 2 landed on 2 and 3 January, run 3
 * on 20 February, and the tip is 1 March, so the window of the first two is
 * closed and the third is still open.
 */
const GREET_1 = SRC_GREET
const GREET_2 = "export const greet = name => (name ? 'hello ' + name : 'hello')\n"
const GREET_3 = `${GREET_2}// greeting and farewell\n`
const GREET_4 = `${GREET_3}export const shout = name => greet(name).toUpperCase()\n`
const GREET_5 = `${GREET_4}// much later\n`
const testImporting = (imports, body) => `${TEST_HEAD}${imports}\ntest('holds', () => {\n${body}\n})\n`

function fixCorpus() {
  const dir = fresh('fixes')
  git(dir, ['init', '-q', '-b', 'main'])
  const shas = {}
  shas.base = commit(
    dir,
    { write: { 'README.md': 'scratch\n', 'src/legacy.mjs': 'export const legacy = 1\n', [PROFILE_PATH]: GOOD_PROFILE } },
    'chore: base',
    '2026-01-01T12:00:00Z'
  )
  shas.run1 = commit(dir, { write: { 'src/greet.mjs': GREET_1 } }, 'feat(greeter): add the greeter', '2026-01-02T12:00:00Z')
  shas.run2 = commit(dir, { write: { 'src/farewell.mjs': "export const farewell = name => 'bye ' + name\n" } }, 'feat(farewell): add the farewell', '2026-01-03T12:00:00Z')
  shas.fixOne = commit(
    dir,
    {
      write: {
        'src/greet.mjs': GREET_2,
        'test/greet-empty.test.mjs': testImporting("import { greet } from '../src/greet.mjs'", "  assert.equal(greet(''), 'hello')")
      }
    },
    'fix: handle empty input',
    '2026-01-05T12:00:00Z',
    `The greeter regressed in ${shas.run1}.`
  )
  shas.fixBoth = commit(
    dir,
    {
      write: {
        'src/greet.mjs': GREET_3,
        'src/farewell.mjs': "export const farewell = name => (name ? 'bye ' + name : 'bye')\n",
        'test/both.test.mjs': testImporting(
          "import { greet } from '../src/greet.mjs'\nimport { farewell } from '../src/farewell.mjs'",
          "  assert.equal(greet(''), 'hello')\n  assert.equal(farewell(''), 'bye')"
        )
      }
    },
    'fix: handle empty greeting and farewell',
    '2026-01-06T12:00:00Z'
  )
  shas.fixLegacy = commit(
    dir,
    {
      write: {
        'src/legacy.mjs': 'export const legacy = 2\n',
        'test/legacy.test.mjs': testImporting("import { legacy } from '../src/legacy.mjs'", '  assert.equal(legacy, 2)')
      }
    },
    'fix: legacy value',
    '2026-01-07T12:00:00Z'
  )
  shas.feature = commit(
    dir,
    {
      write: {
        'src/greet.mjs': GREET_4,
        'test/shout-loud.test.mjs': testImporting("import { shout } from '../src/greet.mjs'", "  assert.equal(shout('a'), 'HELLO A')")
      }
    },
    'feat(greeter): shout',
    '2026-01-08T12:00:00Z'
  )
  shas.fixAfter = commit(
    dir,
    {
      write: {
        'src/greet.mjs': GREET_5,
        'test/greet-late.test.mjs': testImporting("import { greet } from '../src/greet.mjs'", "  assert.equal(greet('x'), 'hello x')")
      }
    },
    'fix: much later',
    '2026-02-01T12:00:00Z'
  )
  shas.run3 = commit(dir, { write: { 'src/late.mjs': 'export const late = () => 1\n' } }, 'feat(late): add late', '2026-02-20T12:00:00Z')
  shas.fixOpen = commit(
    dir,
    {
      write: {
        'src/late.mjs': 'export const late = () => 2\n',
        'test/late.test.mjs': testImporting("import { late } from '../src/late.mjs'", '  assert.equal(late(), 2)')
      }
    },
    'fix: late crash',
    '2026-02-21T12:00:00Z'
  )
  shas.tip = commit(dir, {}, 'chore: tip', '2026-03-01T12:00:00Z')
  plantRun(dir, 'run-1', 'add-greeter', shas.run1)
  plantRun(dir, 'run-2', 'add-farewell', shas.run2)
  plantRun(dir, 'run-3', 'add-late', shas.run3)
  return { dir, shas }
}

/** A recorded run: a start and a receipt that names the change and a commit. */
function plantRun(home, runId, change, commitId, ts = '2026-01-01T00:00:00.000Z') {
  const runs = join(home, '.claude', 'ship', 'runs')
  mkdirSync(runs, { recursive: true })
  const events = [
    { type: 'run-start', strict: false },
    {
      type: 'run-receipt',
      halted: false,
      remediationRounds: null,
      planStatus: 'match',
      reviewRaised: 0,
      reviewSurviving: 0,
      reviewBlockers: 0,
      reviewWarnings: 0,
      committed: true,
      commit: commitId
    }
  ]
  const lines = events.map((event, i) =>
    JSON.stringify({ schema: 'interlock.ship-run/1', ts: new Date(Date.parse(ts) + i * 1000).toISOString(), runId, change, seq: i + 1, ...event })
  )
  writeFileSync(join(runs, `${runId}.jsonl`), `${lines.join('\n')}\n`)
}

// A corpus is built once and copied for each test, so no test sees another's writes.
const memo = new Map()
function copyOf(kind) {
  if (!memo.has(kind)) {
    const made = kind === 'fixes' ? fixCorpus() : corpus({ baseProfile: kind === 'base' })
    memo.set(kind, made)
  }
  const made = memo.get(kind)
  const dir = fresh(`copy-${kind}`)
  cpSync(made.dir, dir, { recursive: true })
  return { dir, shas: made.shas }
}

const BUILT_CHANGES = ['add-greeter', 'add-config', 'add-lib', 'add-passing']
/** A copy of the base-profile corpus with four changes considered: three built, one not admitted. */
function builtCopy() {
  if (!memo.has('built')) {
    const fx = copyOf('base')
    const r = build(fx.dir, changes(...BUILT_CHANGES))
    assert.equal(r.status, 0, r.out)
    memo.set('built', fx)
  }
  const made = memo.get('built')
  const dir = fresh('copy-built')
  cpSync(made.dir, dir, { recursive: true })
  return { dir, shas: made.shas }
}

// --- a chronometer target declaration -------------------------------------------

const BRIEF_LINE = 'tests required, node:test, no sleeping'
const TARGET = {
  name: 'scratch',
  runner: 'node-test',
  install: null,
  testPaths: ['test/**'],
  sourcePaths: ['src/**', 'lib/**'],
  requiredAllowed: ['test/**', 'README.md'],
  briefLine: BRIEF_LINE
}
function writeTarget(over = {}, drop = []) {
  const file = join(fresh('target'), 'target.json')
  const declaration = { ...TARGET, ...over }
  for (const key of drop) delete declaration[key]
  writeFileSync(file, `${JSON.stringify(declaration, null, 2)}\n`)
  return file
}
const exportTo = (dir, out, extra = []) => replay(dir, ['export', '--chronometer', '--out', out, ...extra])

// ============================================================================
// build
// ============================================================================

test('replay script — build --change over a feature, a follow-up and an archive writes one admitted manifest naming the feature commit', () => {
  const fx = copyOf('base')
  const r = build(fx.dir, changes('add-greeter'))
  assert.equal(r.status, 0, r.out)

  assert.deepEqual(casesOf(fx.dir), ['add-greeter.json'])
  const raw = readFileSync(casePath(fx.dir, 'add-greeter'), 'utf8')
  const m = JSON.parse(raw)
  assert.equal(m.schema, 'interlock.replay-case/1')
  assert.equal(m.id, 'add-greeter')
  assert.equal(m.kind, 'shipped-change')
  assert.equal(m.change, 'add-greeter')
  assert.equal(m.commit, fx.shas.greeter, 'the feature commit, not the follow-up and not the archive')
  assert.equal(m.base, fx.shas.base)
  assert.equal(m.source, 'tasks-history')
  assert.match(m.revision, /^[0-9a-f]{12}$/)
  assert.equal(String(m.artifacts).replace(/\/$/, ''), 'openspec/changes/add-greeter')
  assert.equal(m.test.source, 'base')
  assert.equal(typeof m.test.singleFile, 'string')
  assert.equal(typeof m.heldOut, 'boolean')

  assert.ok(Number.isInteger(EVAL_CAPS.replayHeldOutPercent), 'the held-out share is one key of the limits surface')
  assert.equal(m.heldOut, heldOutOf('add-greeter'), 'the mark is a hash of the id against that share')

  const held = m.heldBack.find(f => f.path === 'test/greet.test.mjs')
  assert.ok(held, 'the new test is held back')
  assert.equal(held.role, 'test')
  assert.equal(held.status, 'added')
  assert.equal(held.sha256, sha256(TEST_GREET))
  assert.equal(held.tests, 1)
  assert.equal(m.heldBack.length, 1)
  const oracle = m.oracle.find(f => f.path === 'src/greet.mjs')
  assert.ok(oracle, 'the source the commit added is the reference')
  assert.equal(oracle.class, 'source')
  assert.equal(oracle.sha256, sha256(SRC_GREET))
  assert.ok(!m.oracle.some(f => f.path.startsWith('openspec/changes/')), 'the change artifacts are not the reference')
  assert.ok(m.admitted.base.red.includes('test/greet.test.mjs'))
  assert.ok(m.admitted.reference.passes.includes('test/greet.test.mjs'))
  assert.ok(!raw.includes('export const greet'), 'a manifest holds no file content')

  const summary = buildSummary(fx.dir)
  assert.equal(summary.schema, 'interlock.replay-build/1')
  const entry = entryOf(summary, 'add-greeter')
  assert.equal(entry.outcome, 'built')
  assert.equal(entry.type, 'feat')
  assert.ok(!existsSync(join(replayDir(fx.dir), 'retired')) || retiredOf(fx.dir).length === 0)

  assert.match(r.out, /built/)
  assert.match(r.out, /\bfeat\b/, 'the mix names the commit type')
  assert.match(r.out, /held out/i, 'the mix names the held-out count')
})

test('replay script — a second build of a built change says already built and changes no byte of the manifest', () => {
  const fx = copyOf('base')
  assert.equal(build(fx.dir, changes('add-greeter')).status, 0)
  const before = readFileSync(casePath(fx.dir, 'add-greeter'))

  const r = build(fx.dir, changes('add-greeter'))
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /already built/)
  assert.ok(readFileSync(casePath(fx.dir, 'add-greeter')).equals(before), 'the manifest is byte for byte the same')
  assert.equal(entryOf(buildSummary(fx.dir), 'add-greeter').outcome, 'built', 'the summary entry still reads built')
  assert.equal(retiredOf(fx.dir).length, 0)
})

test('replay script — --rebuild with nothing changed keeps the revision and retires nothing', () => {
  const fx = copyOf('base')
  assert.equal(build(fx.dir, changes('add-greeter')).status, 0)
  const first = manifestOf(fx.dir, 'add-greeter')

  const r = build(fx.dir, [...changes('add-greeter'), '--rebuild'])
  assert.equal(r.status, 0, r.out)
  const again = manifestOf(fx.dir, 'add-greeter')
  assert.equal(again.revision, first.revision)
  assert.equal(again.commit, first.commit)
  assert.deepEqual(casesOf(fx.dir), ['add-greeter.json'])
  assert.equal(retiredOf(fx.dir).length, 0)
})

test('replay script — --rebuild after a receipt names another commit writes a new revision and retires the old manifest', () => {
  const fx = copyOf('base')
  assert.equal(build(fx.dir, changes('add-greeter')).status, 0)
  const oldBytes = readFileSync(casePath(fx.dir, 'add-greeter'))
  const old = JSON.parse(oldBytes)

  plantRun(fx.dir, 'run-1', 'add-greeter', fx.shas.followUp)
  const r = build(fx.dir, [...changes('add-greeter'), '--rebuild'])
  assert.equal(r.status, 0, r.out)

  const fresher = manifestOf(fx.dir, 'add-greeter')
  assert.equal(fresher.source, 'receipt')
  assert.equal(fresher.commit, fx.shas.followUp)
  assert.equal(fresher.base, fx.shas.greeter)
  assert.notEqual(fresher.revision, old.revision, 'no score of the old case may read as a score of the new one')
  assert.deepEqual(retiredOf(fx.dir), [`add-greeter@${old.revision}.json`])
  assert.ok(readFileSync(join(replayDir(fx.dir), 'retired', `add-greeter@${old.revision}.json`)).equals(oldBytes), 'the retired manifest is the one measured')
})

test('replay script — a receipt that carries an abbreviated commit id builds a manifest with the full id', () => {
  const fx = copyOf('base')
  plantRun(fx.dir, 'run-1', 'add-greeter', fx.shas.followUp.slice(0, 7))
  const r = build(fx.dir, changes('add-greeter'))
  assert.equal(r.status, 0, r.out)
  const m = manifestOf(fx.dir, 'add-greeter')
  assert.equal(m.commit, fx.shas.followUp)
  assert.equal(m.source, 'receipt')
})

test('replay script — two receipts that name different commits leave the change out and write no manifest', () => {
  const fx = copyOf('base')
  plantRun(fx.dir, 'run-1', 'add-greeter', fx.shas.greeter)
  plantRun(fx.dir, 'run-2', 'add-greeter', fx.shas.followUp)
  const r = build(fx.dir, changes('add-greeter'))
  assert.equal(r.status, 0, r.out)
  assert.deepEqual(casesOf(fx.dir), [])
  const entry = entryOf(buildSummary(fx.dir), 'add-greeter')
  assert.equal(entry.outcome, 'left out')
  assert.equal(entry.reason, 'more than one run commit')
})

test('replay script — a change whose work is spread over two commits is left out with both commits printed', () => {
  const fx = copyOf('base')
  const r = build(fx.dir, changes('add-spread'))
  assert.equal(r.status, 0, r.out)
  assert.deepEqual(casesOf(fx.dir), [])
  assert.equal(entryOf(buildSummary(fx.dir), 'add-spread').reason, 'more than one candidate commit')
  assert.ok(r.out.includes(fx.shas.spreadFirst.slice(0, 7)), 'the first commit is named')
  assert.ok(r.out.includes(fx.shas.spreadSecond.slice(0, 7)), 'the second commit is named')
})

test('replay script — a commit that adds a test and the fixture it reads is admitted with the fixture as support', () => {
  const fx = copyOf('base')
  const r = build(fx.dir, changes('add-config'))
  assert.equal(r.status, 0, r.out)
  const m = manifestOf(fx.dir, 'add-config')
  const test_ = m.heldBack.find(f => f.path === 'test/config.test.mjs')
  const support = m.heldBack.find(f => f.path === 'test/fixtures/input.json')
  assert.equal(test_.role, 'test')
  assert.equal(support.role, 'support')
  assert.equal(support.status, 'added')
  assert.equal(support.sha256, sha256(FIXTURE_INPUT))
  assert.ok(!m.admitted.base.red.includes('test/fixtures/input.json'), 'a support file is placed and never run')
  assert.ok(m.oracle.some(f => f.path === 'src/config.mjs' && f.class === 'source'))
})

test('replay script — a commit whose test needs a deletion the case does not carry is not admitted', () => {
  const fx = copyOf('base')
  const r = build(fx.dir, changes('add-gone'))
  assert.equal(r.status, 0, r.out)
  assert.deepEqual(casesOf(fx.dir), [])
  const entry = entryOf(buildSummary(fx.dir), 'add-gone')
  assert.equal(entry.outcome, 'not admitted')
  assert.equal(entry.reason, 'the reference fails the held-back tests')
})

test('replay script — a base with no test profile and a current one builds with source current', () => {
  const fx = copyOf('current')
  const r = build(fx.dir, changes('add-greeter'))
  assert.equal(r.status, 0, r.out)
  assert.equal(manifestOf(fx.dir, 'add-greeter').test.source, 'current')
})

test('replay script — no profile anywhere leaves the change out under no single-file test command', () => {
  const fx = copyOf('current')
  rmSync(join(fx.dir, PROFILE_PATH))
  const r = build(fx.dir, changes('add-greeter'))
  assert.equal(r.status, 0, r.out)
  assert.deepEqual(casesOf(fx.dir), [])
  assert.equal(entryOf(buildSummary(fx.dir), 'add-greeter').reason, 'no single-file test command')
})

test('replay script — one of each outcome: the printed outcomes sum to the changes considered, and a change with no test file writes no manifest', () => {
  const fx = copyOf('base')
  assert.equal(build(fx.dir, changes('add-greeter')).status, 0)

  const r = build(fx.dir, changes('add-greeter', 'add-config', 'add-docs', 'add-passing', 'add-ghost'))
  assert.equal(r.status, 0, r.out)
  const text = r.out
  const outcomes = ['built', 'already built', 'left out', 'not admitted'].map(label => [label, countOf(text, label)])
  for (const [label, count] of outcomes) assert.ok(count !== null, `${label} is printed with its count:\n${text}`)
  assert.deepEqual(Object.fromEntries(outcomes), { built: 1, 'already built': 1, 'left out': 2, 'not admitted': 1 })
  assert.equal(outcomes.reduce((sum, [, n]) => sum + n, 0), 5, 'the four outcomes sum to the changes considered')

  assert.equal(countOf(text, 'no test file'), 1)
  assert.equal(countOf(text, 'no commit found'), 1)
  assert.equal(countOf(text, 'the parent passes the held-back tests'), 1)
  assert.match(text, /unknown/, 'a change left out before its commit was read has no type')

  const summary = buildSummary(fx.dir)
  assert.equal(entryOf(summary, 'add-docs').outcome, 'left out')
  assert.equal(entryOf(summary, 'add-docs').reason, 'no test file')
  assert.equal(entryOf(summary, 'add-ghost').reason, 'no commit found')
  assert.equal(entryOf(summary, 'add-passing').outcome, 'not admitted')
  assert.equal(entryOf(summary, 'add-passing').reason, 'the parent passes the held-back tests')
  assert.equal(entryOf(summary, 'add-greeter').outcome, 'built')
  assert.deepEqual(casesOf(fx.dir), ['add-config.json', 'add-greeter.json'])
})

test('replay script — building in two parts gives the same summary and the same marks as building at once', () => {
  const fx = copyOf('base')
  const parts = join(fx.dir, 'out-parts')
  const whole = join(fx.dir, 'out-whole')
  assert.equal(build(fx.dir, [...changes('add-greeter'), '--out', parts]).status, 0)
  const marksBefore = readJson(join(parts, 'cases', 'add-greeter.json')).heldOut
  assert.equal(build(fx.dir, [...changes('add-config', 'add-docs'), '--out', parts]).status, 0)
  assert.equal(build(fx.dir, [...changes('add-greeter', 'add-config', 'add-docs'), '--out', whole]).status, 0)

  const shape = out =>
    buildSummary(fx.dir, out)
      .entries.map(({ at, ...rest }) => rest)
      .sort((a, b) => (a.id < b.id ? -1 : 1))
  assert.deepEqual(shape(parts), shape(whole))
  assert.equal(shape(parts).length, 3)
  for (const id of ['add-greeter', 'add-config']) {
    assert.equal(readJson(join(parts, 'cases', `${id}.json`)).heldOut, readJson(join(whole, 'cases', `${id}.json`)).heldOut)
  }
  assert.equal(readJson(join(parts, 'cases', 'add-greeter.json')).heldOut, marksBefore, 'adding a case never moves another case\'s mark')
})

test('replay script — --rebuild of a case whose reference now fails retires it, and the next export does not write it and counts it as not admitted', () => {
  const fx = copyOf('current')
  assert.equal(build(fx.dir, changes('add-greeter', 'add-config')).status, 0)
  const old = manifestOf(fx.dir, 'add-greeter')
  writeFileSync(join(fx.dir, PROFILE_PATH), FAILING_PROFILE)

  const r = build(fx.dir, [...changes('add-greeter'), '--rebuild'])
  assert.equal(r.status, 0, r.out)
  assert.ok(!hasManifest(fx.dir, 'add-greeter'), 'a disproved case is not left in use')
  assert.deepEqual(retiredOf(fx.dir), [`add-greeter@${old.revision}.json`])
  const entry = entryOf(buildSummary(fx.dir), 'add-greeter')
  assert.equal(entry.outcome, 'not admitted')
  assert.equal(entry.reason, 'the reference fails the held-back tests')

  const out = join(fresh('harness'), 'out')
  const e = exportTo(fx.dir, out, ['--target', writeTarget()])
  assert.equal(e.status, 0, e.out)
  assert.ok(!existsSync(join(out, 'tasks', 'add-greeter')), 'the export does not write a retired case')
  assert.ok(existsSync(join(out, 'tasks', 'add-config')))
  const index = readJson(join(out, 'export.json'))
  assert.deepEqual(index.tasks.map(t => t.id), ['add-config'])
  assert.equal(index.notAdmitted.count, 1)
})

test('replay script — --rebuild with a time bound no test command can meet keeps the manifest and says it could not measure it', () => {
  const fx = copyOf('current')
  assert.equal(build(fx.dir, changes('add-greeter')).status, 0)
  const before = readFileSync(casePath(fx.dir, 'add-greeter'))
  writeFileSync(join(fx.dir, PROFILE_PATH), SLEEPING_PROFILE)

  const r = build(fx.dir, [...changes('add-greeter'), '--rebuild', '--timeout-ms', '500'])
  assert.equal(r.status, 0, r.out)
  assert.match(r.out, /could not measure/)
  assert.ok(readFileSync(casePath(fx.dir, 'add-greeter')).equals(before), 'the manifest is unchanged')
  assert.equal(retiredOf(fx.dir).length, 0)
  assert.equal(entryOf(buildSummary(fx.dir), 'add-greeter').outcome, 'built', 'the entry stays built')
})

// ============================================================================
// build --fix and list --later-fixes
// ============================================================================

const fixId = sha => `fix-${sha.slice(0, 12)}`

test('replay script — build --fix on a counted fix writes a later-fix manifest that names the run', () => {
  const fx = copyOf('fixes')
  const r = build(fx.dir, ['--fix', fx.shas.fixOne])
  assert.equal(r.status, 0, r.out)
  const m = manifestOf(fx.dir, fixId(fx.shas.fixOne))
  assert.equal(m.schema, 'interlock.replay-case/1')
  assert.equal(m.kind, 'later-fix')
  assert.equal(m.commit, fx.shas.fixOne)
  assert.equal(m.base, fx.shas.run2, 'the base is the fix\'s first parent')
  assert.equal(m.source, 'named')
  assert.equal(m.artifacts, null, 'a later-fix case has no artifacts')
  assert.equal(m.fixes.runId, 'run-1')
  assert.equal(m.fixes.change, 'add-greeter')
  assert.equal(m.change, 'add-greeter')
  assert.ok(m.heldBack.some(f => f.path === 'test/greet-empty.test.mjs' && f.role === 'test'))
  assert.ok(m.oracle.some(f => f.path === 'src/greet.mjs' && f.class === 'source'))
  assert.equal(entryOf(buildSummary(fx.dir), fixId(fx.shas.fixOne)).outcome, 'built')
})

test('replay script — with two matching runs build --fix names the one that landed last, on every run', () => {
  const fx = copyOf('fixes')
  const first = join(fx.dir, 'out-one')
  const second = join(fx.dir, 'out-two')
  assert.equal(build(fx.dir, ['--fix', fx.shas.fixBoth, '--out', first]).status, 0)
  assert.equal(build(fx.dir, ['--fix', fx.shas.fixBoth, '--out', second]).status, 0)
  for (const out of [first, second]) {
    const m = readJson(join(out, 'cases', `${fixId(fx.shas.fixBoth)}.json`))
    assert.equal(m.fixes.runId, 'run-2', 'the later landing: the farewell, on 3 January')
    assert.equal(m.fixes.change, 'add-farewell')
    assert.equal(m.change, 'add-farewell')
  }
})

test('replay script — build --fix refuses a feature commit, an open window, a fix after the window and a file no run added: exit 1, the cause named, nothing written', () => {
  const fx = copyOf('fixes')
  const cases = [
    ['a feature commit', fx.shas.feature, /fix or (?:a )?revert|not a fix/i],
    ['a window still open', fx.shas.fixOpen, /still open/i],
    ['a fix after the window', fx.shas.fixAfter, /after/i],
    ['a file no run added', fx.shas.fixLegacy, /no recorded run added/i]
  ]
  for (const [label, sha, cause] of cases) {
    const out = join(fresh('refused'), 'out')
    const r = build(fx.dir, ['--fix', sha, '--out', out])
    assert.equal(r.status, 1, `${label}: ${r.out}`)
    assert.match(r.out, cause, `${label} names its cause`)
    assert.deepEqual(filesUnder(out), [], `${label} writes nothing`)
  }
  assert.deepEqual(casesOf(fx.dir), [], 'and nothing is written beside the repository either')
})

test('replay script — list --later-fixes names the commits the report counts, each with every run it fixed', () => {
  const fx = copyOf('fixes')
  const report = buildReport(fx.dir, { stateHome: fx.dir, env: {} })
  assert.equal(report.indicators.laterFixes.fixCommits, 2, 'the report counts the two fixes inside a closed window')

  const r = replay(fx.dir, ['list', '--later-fixes'])
  assert.equal(r.status, 0, r.out)
  const at = sha => r.out.indexOf(sha.slice(0, 7))
  const counted = [fx.shas.fixOne, fx.shas.fixBoth]
  for (const sha of counted) assert.ok(at(sha) >= 0, `${sha.slice(0, 7)} is named`)
  for (const sha of [fx.shas.fixLegacy, fx.shas.fixAfter, fx.shas.fixOpen, fx.shas.feature]) {
    assert.equal(at(sha), -1, `${sha.slice(0, 7)} is not a counted fix`)
  }
  const [firstSha, secondSha] = at(fx.shas.fixOne) < at(fx.shas.fixBoth) ? counted : [...counted].reverse()
  const blocks = new Map([
    [firstSha, r.out.slice(at(firstSha), at(secondSha))],
    [secondSha, r.out.slice(at(secondSha))]
  ])
  assert.ok(blocks.get(fx.shas.fixBoth).includes('run-1') && blocks.get(fx.shas.fixBoth).includes('run-2'), 'a fix on two runs\' files names both runs')
  assert.ok(blocks.get(fx.shas.fixOne).includes('run-1') && !blocks.get(fx.shas.fixOne).includes('run-2'))
})

test('replay script — list prints the built cases and exits 0 with --json too', () => {
  const fx = builtCopy()
  const plain = replay(fx.dir, ['list'])
  assert.equal(plain.status, 0, plain.out)
  for (const id of ['add-greeter', 'add-config', 'add-lib']) assert.match(plain.out, new RegExp(id))
  const json = replay(fx.dir, ['list', '--json'])
  assert.equal(json.status, 0, json.out)
  assert.doesNotThrow(() => JSON.parse(json.stdout), 'one JSON document on stdout')
  assert.match(json.stdout, /add-greeter/)
})

// ============================================================================
// check
// ============================================================================

test('replay script — check exits 1 for a manifest with a missing field and names the field', () => {
  const fx = copyOf('base')
  assert.equal(build(fx.dir, changes('add-greeter')).status, 0)
  assert.equal(replay(fx.dir, ['check']).status, 0, 'a built manifest holds')
  assert.equal(replay(fx.dir, ['check', '--case', 'add-greeter']).status, 0)

  const original = readFileSync(casePath(fx.dir, 'add-greeter'), 'utf8')
  const m = JSON.parse(original)
  const { commit: _commit, ...withoutCommit } = m
  writeFileSync(casePath(fx.dir, 'add-greeter'), JSON.stringify(withoutCommit, null, 2))
  const missing = replay(fx.dir, ['check'])
  assert.equal(missing.status, 1, missing.out)
  assert.match(missing.out, /\bcommit\b/)

  writeFileSync(casePath(fx.dir, 'add-greeter'), JSON.stringify({ ...m, base: m.base.slice(0, 7) }, null, 2))
  const short = replay(fx.dir, ['check'])
  assert.equal(short.status, 1, short.out)
  assert.match(short.out, /\bbase\b/)

  writeFileSync(casePath(fx.dir, 'add-greeter'), original)
  assert.equal(replay(fx.dir, ['check']).status, 0)
})

test('replay script — check --admit runs admission again, and a manifest whose hash is not the commit\'s content does not pass it', () => {
  const fx = copyOf('base')
  assert.equal(build(fx.dir, changes('add-greeter')).status, 0)
  const admit = replay(fx.dir, ['check', '--admit'])
  assert.equal(admit.status, 0, admit.out)

  const m = manifestOf(fx.dir, 'add-greeter')
  m.heldBack[0].sha256 = '0'.repeat(64)
  writeFileSync(casePath(fx.dir, 'add-greeter'), JSON.stringify(m, null, 2))
  assert.equal(replay(fx.dir, ['check']).status, 0, 'the shape alone is well formed')
  const tampered = replay(fx.dir, ['check', '--admit'])
  assert.equal(tampered.status, 1, tampered.out)
})

// ============================================================================
// export
// ============================================================================

test('replay script — export --chronometer writes the target, one task directory per admitted case and the index', () => {
  const fx = builtCopy()
  const target = writeTarget()
  const out = join(fresh('harness'), 'out')
  const r = exportTo(fx.dir, out, ['--target', target])
  assert.equal(r.status, 0, r.out)

  assert.deepEqual(readJson(join(out, 'targets', 'scratch', 'target.json')), TARGET, 'a copy of the declaration, so the output is a harness root')

  const m = manifestOf(fx.dir, 'add-greeter')
  const task = readJson(join(out, 'tasks', 'add-greeter', 'task.json'))
  assert.equal(task.task, 'add-greeter')
  assert.equal(task.target, 'scratch')
  assert.equal(task.base, m.base)
  assert.equal(task.commit, m.commit)
  assert.ok(Array.isArray(task.strip))
  assert.deepEqual(task.hidden, m.heldBack.map(f => f.path))
  assert.deepEqual([...task.oracle].sort(), m.oracle.map(f => f.path).sort())
  assert.deepEqual(task.sha256, Object.fromEntries([...m.heldBack, ...m.oracle].map(f => [f.path, f.sha256])))

  const brief = readFileSync(join(out, 'tasks', 'add-greeter', 'brief.md'), 'utf8')
  assert.ok(brief.trimEnd().endsWith(BRIEF_LINE), 'the brief ends with the declaration\'s line')
  assert.match(brief, /greeting helper/i, 'the Why section')
  assert.ok(brief.includes('src/greet.mjs'), 'the What Changes section')
  assert.ok(!brief.includes('IMPACT-MARKER'), 'no other section of the proposal')
  assert.ok(!brief.includes(m.commit.slice(0, 7)), 'no commit id')

  const contract = readFileSync(join(out, 'tasks', 'add-greeter', 'contract.md'), 'utf8')
  assert.ok(contract.includes('src/greet.mjs'), 'the module the hidden test imports, and the source path the brief names')
  assert.match(contract, /\bgreet\b/, 'with the name it takes')

  const allowed = readFileSync(join(out, 'tasks', 'add-greeter', 'allowed.txt'), 'utf8').split('\n').filter(Boolean)
  assert.deepEqual(allowed.slice(0, TARGET.requiredAllowed.length), TARGET.requiredAllowed, 'the required entries first')
  assert.ok(allowed.includes('test/greet.test.mjs') && allowed.includes('src/greet.mjs'))

  const config = readJson(join(out, 'tasks', 'add-config', 'task.json'))
  assert.deepEqual([...config.hidden].sort(), ['test/config.test.mjs', 'test/fixtures/input.json'], 'the support file is hidden too')

  const index = readJson(join(out, 'export.json'))
  assert.equal(index.schema, 'interlock.replay-export/1')
  assert.equal(index.chronometer, CHRONOMETER_COMMIT)
  assert.deepEqual(index.tasks.map(t => t.id).sort(), ['add-config', 'add-greeter'])
  const entry = index.tasks.find(t => t.id === 'add-greeter')
  assert.equal(entry.revision, m.revision)
  assert.equal(entry.kind, 'shipped-change')
  assert.equal(entry.heldOut, m.heldOut)
  assert.equal(entry.oracleFiles, 1)
  assert.ok(entry.oracleLines >= 1)
  assert.equal(entry.hiddenFiles, 1)
  assert.equal(entry.hiddenTests, 1)
  assert.ok(Number.isInteger(entry.packageHolds))
  assert.equal(index.tasks.find(t => t.id === 'add-config').hiddenFiles, 2)

  assert.deepEqual(index.notExported.map(n => n.id), ['add-lib'], 'a hidden path outside the target\'s test paths')
  assert.ok(typeof index.notExported[0].reason === 'string' && index.notExported[0].reason)
  assert.ok(!existsSync(join(out, 'tasks', 'add-lib')))

  assert.equal(index.notAdmitted.count, 1, 'the one case the build did not admit')
  assert.equal(typeof index.notAdmitted.at, 'string', 'with the time of that build')
})

test('replay script — an export with no build.json says the count of cases not admitted is not known', () => {
  const fx = builtCopy()
  rmSync(join(replayDir(fx.dir), 'build.json'))
  const out = join(fresh('harness'), 'out')
  const r = exportTo(fx.dir, out, ['--target', writeTarget()])
  assert.equal(r.status, 0, r.out)
  const index = readJson(join(out, 'export.json'))
  assert.equal(index.notAdmitted.count, null, 'not known is never 0')
  assert.equal(typeof index.notAdmitted.reason, 'string')
})

test('replay script — an export with no admitted case writes the index with no task and exits 0', () => {
  const fx = copyOf('base')
  const out = join(fresh('harness'), 'out')
  const r = exportTo(fx.dir, out, ['--target', writeTarget()])
  assert.equal(r.status, 0, r.out)
  const index = readJson(join(out, 'export.json'))
  assert.deepEqual(index.tasks, [])
  assert.equal(index.notAdmitted.count, null)
  assert.match(r.out, /no (?:admitted )?(?:case|task)|nothing to export/i, 'it says so')
})

test('replay script — without --target the export reads the declaration the package carries', () => {
  const fx = builtCopy()
  const out = join(fresh('harness'), 'out')
  const r = exportTo(fx.dir, out)
  assert.equal(r.status, 0, r.out)
  const declaration = readJson(DECLARATION)
  assert.deepEqual(readJson(join(out, 'targets', declaration.name, 'target.json')), declaration)
  const task = readJson(join(out, 'tasks', 'add-greeter', 'task.json'))
  assert.equal(task.target, declaration.name)
  const brief = readFileSync(join(out, 'tasks', 'add-greeter', 'brief.md'), 'utf8')
  assert.ok(brief.trimEnd().endsWith(declaration.briefLine))
})

test('replay script — a later-fix export has a brief from the commit and no commit id', () => {
  const fx = copyOf('fixes')
  assert.equal(build(fx.dir, ['--fix', fx.shas.fixOne]).status, 0)
  const out = join(fresh('harness'), 'out')
  const r = exportTo(fx.dir, out, ['--target', writeTarget()])
  assert.equal(r.status, 0, r.out)
  const id = fixId(fx.shas.fixOne)
  const task = readJson(join(out, 'tasks', id, 'task.json'))
  assert.equal(task.commit, fx.shas.fixOne)
  assert.deepEqual(task.hidden, ['test/greet-empty.test.mjs'])
  const brief = readFileSync(join(out, 'tasks', id, 'brief.md'), 'utf8')
  assert.match(brief, /handle empty input/i, 'the commit\'s subject')
  assert.ok(!brief.includes(fx.shas.run1) && !brief.includes(fx.shas.run1.slice(0, 7)), 'the commit it quotes is not named')
  assert.match(brief, /an earlier commit/)
  assert.ok(brief.trimEnd().endsWith(BRIEF_LINE))
  const index = readJson(join(out, 'export.json'))
  assert.equal(index.tasks.find(t => t.id === id).kind, 'later-fix')
})

test('replay script — an export refuses a declaration that lacks a field, naming it, and writes nothing', () => {
  const fx = builtCopy()
  const out = join(fresh('harness'), 'out')
  const r = exportTo(fx.dir, out, ['--target', writeTarget({}, ['briefLine'])])
  assert.equal(r.status, 1, r.out)
  assert.match(r.out, /briefLine/)
  assert.deepEqual(filesUnder(out), [])
  assert.ok(!existsSync(out))

  const unreadable = exportTo(fx.dir, out, ['--target', join(tmp, 'no-such-target.json')])
  assert.equal(unreadable.status, 1, unreadable.out)
  assert.ok(!existsSync(out))
})

test('replay script — an export refuses an --out that is not empty', () => {
  const fx = builtCopy()
  const out = fresh('occupied')
  writeFileSync(join(out, 'keep.txt'), 'kept\n')
  const r = exportTo(fx.dir, out, ['--target', writeTarget()])
  assert.equal(r.status, 1, r.out)
  assert.ok(r.out.includes(out), 'the refusal names the path')
  assert.deepEqual(filesUnder(out), ['keep.txt'])
})

test('replay script — an export refuses an --out under the repository\'s evals, and one reached through a link to it', () => {
  const fx = builtCopy()
  const target = writeTarget()
  const inside = join(fx.dir, 'evals', 'harness')
  const direct = exportTo(fx.dir, inside, ['--target', target])
  assert.equal(direct.status, 1, direct.out)
  assert.ok(!existsSync(inside))

  const suite = join(fx.dir, 'evals', 'suite')
  mkdirSync(suite, { recursive: true })
  const link = join(fresh('links'), 'out')
  symlinkSync(suite, link)
  const linked = exportTo(fx.dir, link, ['--target', target])
  assert.equal(linked.status, 1, linked.out)
  assert.deepEqual(filesUnder(suite), [], 'the real path is inside the suite, so nothing is written there')
})

test('replay script — an export refuses an --out under a directory that holds arms, tasks and targets', () => {
  const fx = builtCopy()
  const sibling = fresh('sibling')
  for (const name of ['arms', 'tasks', 'targets']) mkdirSync(join(sibling, name))
  const out = join(sibling, 'out')
  const r = exportTo(fx.dir, out, ['--target', writeTarget()])
  assert.equal(r.status, 1, r.out)
  assert.ok(r.out.includes(sibling), 'the refusal names the path')
  assert.ok(!existsSync(out))
  assert.deepEqual(filesUnder(sibling), [])
})

test('replay script — the declaration this change adds has every field the export reads', () => {
  assert.ok(existsSync(DECLARATION), 'evals/ship/replay/chronometer/target.json does not exist yet')
  const declaration = readJson(DECLARATION)
  assert.equal(declaration.name, 'interlock')
  assert.equal(declaration.runner, 'node-test')
  assert.equal(declaration.install, null)
  assert.ok(Array.isArray(declaration.testPaths) && declaration.testPaths.includes('test/**'))
  for (const key of ['requiredAllowed', 'sourcePaths']) {
    assert.ok(Array.isArray(declaration[key]) && declaration[key].length > 0, `${key} is a list`)
    assert.ok(declaration[key].every(entry => typeof entry === 'string' && entry), `${key} holds paths`)
  }
  assert.ok(typeof declaration.briefLine === 'string' && declaration.briefLine.trim(), 'the brief line')
})

// ============================================================================
// inputs a build, a check or an export cannot read
// ============================================================================

test('replay script — a build.json that does not parse stops the build before anything is measured, and is left as it was', () => {
  const fx = copyOf('base')
  assert.equal(build(fx.dir, changes('add-greeter')).status, 0)
  const summary = join(replayDir(fx.dir), 'build.json')
  for (const text of ['{ not json', '{"schema":"interlock.replay-build/1"}']) {
    writeFileSync(summary, text)
    const r = build(fx.dir, changes('add-config'))
    assert.equal(r.status, 1, r.out)
    assert.match(r.stderr, /build\.json could not be read/)
    assert.equal(readFileSync(summary, 'utf8'), text, 'the file is not rewritten')
    assert.equal(hasManifest(fx.dir, 'add-config'), false, 'nothing was built')
  }
})

test('replay script — a history that cannot be read leaves a change out as history not readable, and not as no commit found', () => {
  const dir = fresh('unborn')
  git(dir, ['init', '-q', '-b', 'main'])
  const r = build(dir, changes('add-greeter'))
  assert.equal(r.status, 0, r.out)
  assert.equal(countOf(r.stdout, 'history not readable'), 1, r.out)
  assert.equal(countOf(r.stdout, 'no commit found'), null, r.out)
})

test('replay script — over a shallow clone that lacks the base, a change is left out as history not readable and the build exits 0', () => {
  const fx = copyOf('base')
  git(fx.dir, ['branch', 'shipped', fx.shas.greeter])
  const clone = join(fresh('shallow'), 'clone')
  git(fx.dir, ['clone', '-q', '--depth', '1', '--branch', 'shipped', `file://${fx.dir}`, clone])
  const r = build(clone, changes('add-greeter'))
  assert.equal(r.status, 0, r.out)
  assert.equal(countOf(r.stdout, 'history not readable'), 1, r.out)
  assert.equal(hasManifest(clone, 'add-greeter'), false)
})

test('replay script — a manifest that does not parse is kept and named, and is not counted in the admitted mix', () => {
  const fx = copyOf('base')
  assert.equal(build(fx.dir, changes('add-greeter')).status, 0)
  writeFileSync(casePath(fx.dir, 'add-greeter'), '{ broken')
  const r = build(fx.dir, changes('add-greeter'))
  assert.equal(r.status, 0, r.out)
  assert.match(r.stdout, /add-greeter: already built.*not readable JSON.*run check/)
  assert.match(r.stdout, /mix, admitted \(0\)/)
  assert.match(r.stdout, /held out: 0 of 0 admitted/)
  assert.equal(readFileSync(casePath(fx.dir, 'add-greeter'), 'utf8'), '{ broken')
})

test('replay script — two manifests that do not parse are retired under two names, and the rebuilt case is whole', () => {
  const fx = copyOf('base')
  assert.equal(build(fx.dir, changes('add-greeter')).status, 0)
  const built = manifestOf(fx.dir, 'add-greeter').revision
  for (const text of ['{ broken one', '{ broken two']) {
    writeFileSync(casePath(fx.dir, 'add-greeter'), text)
    const r = build(fx.dir, [...changes('add-greeter'), '--rebuild'])
    assert.equal(r.status, 0, r.out)
    assert.equal(manifestOf(fx.dir, 'add-greeter').revision, built)
  }
  const kept = retiredOf(fx.dir)
  assert.equal(kept.length, 2, kept.join(', '))
  assert.deepEqual(kept.map(name => readFileSync(join(replayDir(fx.dir), 'retired', name), 'utf8')).sort(), ['{ broken one', '{ broken two'])
  assert.deepEqual(casesOf(fx.dir), ['add-greeter.json'], 'no temporary file is left beside the case')
})

test('replay script — a change whose name a case id cannot hold is left out with its reason, and no manifest is written', () => {
  const fx = copyOf('base')
  commit(
    fx.dir,
    {
      write: {
        ...artifacts('add.dotted', [[true, '1.1', 'Add it']], 'A dotted name', 'src/dotted.mjs'),
        'src/dotted.mjs': 'export const dotted = 1\n',
        'test/dotted.test.mjs': testImporting("import { dotted } from '../src/dotted.mjs'", '  assert.equal(dotted, 1)')
      }
    },
    'feat(dotted): add it',
    '2026-01-21T12:00:00Z'
  )
  const r = build(fx.dir, changes('add.dotted'))
  assert.equal(r.status, 0, r.out)
  assert.equal(countOf(r.stdout, 'name not usable as a case id'), 1, r.out)
  assert.deepEqual(casesOf(fx.dir), [])
})

test('replay script — check with no --admit says when a manifest was edited after it was built', () => {
  const fx = copyOf('base')
  assert.equal(build(fx.dir, changes('add-greeter')).status, 0)
  assert.doesNotMatch(replay(fx.dir, ['check']).out, /does not match/)
  const m = manifestOf(fx.dir, 'add-greeter')
  m.heldBack[0].sha256 = '0'.repeat(64)
  writeFileSync(casePath(fx.dir, 'add-greeter'), JSON.stringify(m, null, 2))
  const r = replay(fx.dir, ['check'])
  assert.equal(r.status, 0, r.out)
  assert.match(r.stdout, /add-greeter: the revision does not match the manifest's own fields: run check --admit/)
})

test('replay script — an export counts what the package ships, and says when package.json could not tell it', () => {
  const fx = builtCopy()
  const target = writeTarget()
  const indexOf = label => {
    const out = join(fresh(label), 'out')
    const r = exportTo(fx.dir, out, ['--target', target])
    assert.equal(r.status, 0, r.out)
    return { index: readJson(join(out, 'export.json')), out: r.out }
  }
  writeFileSync(join(fx.dir, 'package.json'), JSON.stringify({ name: 'x', files: ['src'] }))
  const counted = indexOf('holds')
  assert.equal(counted.index.tasks.find(t => t.id === 'add-greeter').packageHolds, 1)
  assert.equal(counted.index.packageHoldsReason, undefined)

  for (const text of ['{ broken', JSON.stringify({ name: 'x' })]) {
    writeFileSync(join(fx.dir, 'package.json'), text)
    const { index, out } = indexOf('unknown')
    for (const t of index.tasks) assert.equal(t.packageHolds, null, 'never 0 for a package nobody read')
    assert.match(index.packageHoldsReason, /packageHolds was not computed/)
    assert.match(out, /package holds unknown/)
    assert.match(out, /packageHolds was not computed/)
  }
})

// --- a shallow clone is not a history with nothing in it --------------------------------------
//
// A depth-one clone holds the tip and nothing before it. The task list of an archived change is not at the
// tip, so its history reads as empty there. That is absence of evidence: the cases already built stay.

test('replay script — --rebuild over a shallow clone keeps every manifest already built, retires none, and says why', () => {
  const fx = copyOf('base')
  const names = ['add-greeter', 'add-config']
  assert.equal(build(fx.dir, changes(...names)).status, 0)
  assert.deepEqual(casesOf(fx.dir), names.map(n => `${n}.json`).sort())

  const clone = join(fresh('shallow-rebuild'), 'clone')
  git(fx.dir, ['clone', '-q', '--depth', '1', '--branch', 'main', `file://${fx.dir}`, clone])
  assert.equal(git(clone, ['rev-parse', '--is-shallow-repository']), 'true')
  // The shipped cases, as a checkout of the repository carries them.
  cpSync(replayDir(fx.dir), replayDir(clone), { recursive: true })
  const before = Object.fromEntries(names.map(n => [n, readFileSync(casePath(clone, n))]))

  const r = build(clone, [...changes(...names), '--rebuild'])
  assert.equal(r.status, 0, r.out)
  for (const n of names) {
    assert.ok(hasManifest(clone, n), `${n} is still a case: ${r.out}`)
    assert.ok(readFileSync(casePath(clone, n)).equals(before[n]), `${n} is unchanged`)
    assert.equal(entryOf(buildSummary(clone), n).outcome, 'built', 'the entry stays built')
  }
  assert.deepEqual(retiredOf(clone), [], 'nothing is retired on absence of evidence')
  assert.match(r.stderr, /this clone is shallow/)
  assert.match(r.stdout, /add-greeter: already built.*kept: the rebuild could not measure it \(history not readable.*shallow/)
  assert.equal(countOf(r.stdout, 'kept, not measured again'), 2, r.out)
  assert.equal(countOf(r.stdout, 'no commit found'), null, r.out)

  const json = build(clone, [...changes(...names), '--rebuild', '--json'])
  assert.equal(json.status, 0, json.out)
  const parsed = JSON.parse(json.stdout)
  for (const e of parsed.entries) assert.match(e.detail, /history not readable.*shallow/, JSON.stringify(e))
})

test('replay script — over a shallow clone a change with no shipped commit in it is left out as history not readable, never as no commit found', () => {
  const fx = copyOf('base')
  const clone = join(fresh('shallow-fresh'), 'clone')
  git(fx.dir, ['clone', '-q', '--depth', '1', '--branch', 'main', `file://${fx.dir}`, clone])
  const r = build(clone, changes('add-greeter'))
  assert.equal(r.status, 0, r.out)
  assert.equal(countOf(r.stdout, 'history not readable'), 1, r.out)
  assert.equal(countOf(r.stdout, 'no commit found'), null, r.out)
  assert.match(r.stdout, /git fetch --unshallow/)
  assert.equal(hasManifest(clone, 'add-greeter'), false)
})

test('replay script — a whole clone still reads a change nobody ticked as no commit found', () => {
  const fx = copyOf('base')
  const r = build(fx.dir, changes('add-ghost'))
  assert.equal(r.status, 0, r.out)
  assert.equal(countOf(r.stdout, 'no commit found'), 1, r.out)
  assert.doesNotMatch(r.stderr, /shallow/)
})
