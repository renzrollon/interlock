// `interlock intake` — the reading verb and the record verb (change
// record-the-tier-and-lane-a-change-would-take, task 1.7); task 3.1 turns it green.
//
// Every test runs this tree's CLI (`node cli/interlock`), never the one on PATH, over a scratch
// git repository in a temporary directory, with no network. A test that writes passes
// `--state-home <temporary directory>`; none writes under this repository's `.claude/`. An
// unwritable state home is a file planted at `.claude/learning`: a `chmod` test reads writable
// under root. Tests assert tokens and fields, never a whole sentence.

import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync, realpathSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'interlock')
const NAME = 'add-widget'
const FILE = join('.claude', 'learning', 'intake.jsonl')
const WORKFLOWS = '## Always Human Review\n\n- .github/workflows/\n'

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

let tmp
let root
let home

beforeEach(() => {
  tmp = realpathSync(mkdtempSync(join(tmpdir(), 'interlock-intake-cli-')))
  root = join(tmp, 'repo')
  home = join(tmp, 'state')
  mkdirSync(home)
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

/** A scratch repository with one commit and a change whose tasks.md names `paths`. */
function scratch({ paths = ['lib/a.mjs', 'lib/b.mjs'], review = null } = {}) {
  mkdirSync(root, { recursive: true })
  const dir = join(root, 'openspec', 'changes', NAME)
  mkdirSync(join(dir, 'specs', 'widget'), { recursive: true })
  writeFileSync(join(dir, 'proposal.md'), '# Proposal\n\nAdd a widget.\n')
  writeFileSync(join(dir, 'design.md'), '# Design\n\nA widget.\n')
  writeFileSync(join(dir, 'specs', 'widget', 'spec.md'), '# Delta\n')
  writeFileSync(join(dir, 'tasks.md'), ['# Tasks', '', ...paths.map((p, i) => `- [ ] 1.${i + 1} Edit \`${p}\``)].join('\n') + '\n')
  writeFileSync(join(root, 'README.md'), 'fixture\n')
  if (review !== null) writeFileSync(join(root, 'REVIEW.md'), review)
  git(root, ['init', '-q', '-b', 'main'])
  git(root, ['add', '-A'])
  git(root, ['commit', '-qm', 'base'])
  return root
}

const run = args => {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd: tmp, encoding: 'utf8', input: '' })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}
const rows = dir => {
  const p = join(dir, FILE)
  return existsSync(p) ? readFileSync(p, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)) : []
}
const record = (...args) => run(['intake', 'record', '--root', root, '--state-home', home, ...args])
const SECRET_WORDS = /\b(tier|lane|depth|lean|strict|person)\b/i

// --- the reading -------------------------------------------------------------------------------

test('intake verb — a planned reading prints one object with tier, lane, depth, signals, inputs and notEstablished, and creates no file', async () => {
  scratch()
  const r = run(['intake', NAME, '--root', root, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  for (const key of ['tier', 'lane', 'depth', 'signals', 'inputs', 'notEstablished']) assert.ok(key in out, key)
  assert.equal(out.inputs.basis, 'planned')
  assert.deepEqual(Object.keys(out.signals).sort(), ['devops', 'human', 'long', 'wide'])
  assert.equal(existsSync(join(root, '.claude')), false, 'nothing is created under the root')
  assert.equal(git(root, ['status', '--porcelain']), '')
  assert.deepEqual(readdirSync(home), [], 'nothing is created under the state home')
})

test('intake verb — a narrow change that names two source files has tier 1, lane lean and nothing not established, with REVIEW.md and without', async () => {
  for (const review of [WORKFLOWS, null]) {
    scratch({ review })
    const out = JSON.parse(run(['intake', NAME, '--root', root, '--json']).stdout)
    assert.equal(out.tier, 1, JSON.stringify(out.notEstablished))
    assert.equal(out.lane, 'lean')
    assert.equal(out.depth, 'lean')
    assert.deepEqual(out.notEstablished, [])
    rmSync(root, { recursive: true, force: true })
  }
})

test('intake verb — the text reading names the tier, and a text run exits 0', async () => {
  scratch()
  const r = run(['intake', NAME, '--root', root])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /tier/i)
  assert.match(r.stdout, /lane/i)
})

test('intake verb — with --base the reading is of the diff and carries a number of source lines', async () => {
  scratch()
  git(root, ['checkout', '-q', '-b', 'feat'])
  mkdirSync(join(root, 'lib'), { recursive: true })
  writeFileSync(join(root, 'lib', 'a.mjs'), 'export const a = 1\nexport const b = 2\n')
  git(root, ['add', '-A'])
  git(root, ['commit', '-qm', 'feat: a'])
  const r = run(['intake', NAME, '--root', root, '--base', 'main', '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.inputs.basis, 'diff')
  assert.equal(typeof out.inputs.sourceLines, 'number')
  assert.equal(out.inputs.sourceFiles, 1)
})

test('intake verb — --base on a ref that names no commit exits 1 with nothing on standard output', async () => {
  scratch()
  const r = run(['intake', NAME, '--root', root, '--base', 'no-such-ref', '--json'])
  assert.equal(r.code, 1)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /no-such-ref/)
})

test('intake verb — --base on a commit that shares no history with the head exits 0, wide established and the other three not', async () => {
  scratch()
  git(root, ['checkout', '-q', '--orphan', 'unrelated'])
  git(root, ['rm', '-rfq', '.'])
  writeFileSync(join(root, 'other.txt'), 'unrelated\n')
  git(root, ['add', '-A'])
  git(root, ['commit', '-qm', 'unrelated root'])
  git(root, ['checkout', '-q', 'main'])
  const r = run(['intake', NAME, '--root', root, '--base', 'unrelated', '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(typeof out.signals.wide, 'boolean')
  for (const s of ['long', 'devops', 'human']) assert.equal(out.signals[s], null, s)
  assert.equal(out.tier, null)
  assert.ok(r.stderr.length > 0, 'standard error names what git could not read')
})

test('intake verb — a name that matches no change exits non-zero with candidates', async () => {
  scratch()
  const r = run(['intake', 'no-such-change', '--root', root])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, new RegExp(NAME))
  assert.match(r.stderr, /candidates/)
})

test('intake verb — a flag the reading does not take is refused with exit 2', async () => {
  scratch()
  const r = run(['intake', NAME, '--root', root, '--point', 'spec'])
  assert.equal(r.code, 2)
})

// --- the record --------------------------------------------------------------------------------

test('intake verb — record --point spec appends one row and prints one line with recorded (spec) and no reading', async () => {
  scratch()
  const r = record('--point', 'spec', '--change', NAME)
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /recorded \(spec\)/)
  assert.equal(r.stdout.trim().split('\n').length, 1)
  assert.doesNotMatch(r.stdout, SECRET_WORDS)
  const written = rows(home)
  assert.equal(written.length, 1)
  assert.equal(written[0].point, 'spec')
  assert.equal(written[0].change, NAME)
  assert.equal(written[0].schema, 'interlock.intake/1')
  assert.equal(written[0].tier, 1)
})

test('intake verb — record --json has exactly the keys recorded, point, file and reason: true and null after a write', async () => {
  scratch()
  const r = record('--point', 'spec', '--change', NAME, '--json')
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(Object.keys(out).sort(), ['file', 'point', 'reason', 'recorded'])
  assert.equal(out.recorded, true)
  assert.equal(out.point, 'spec')
  assert.equal(out.file, join(home, FILE))
  assert.equal(out.reason, null)
  assert.doesNotMatch(Object.keys(out).join(' '), SECRET_WORDS)
})

test('intake verb — record --point dispatch --route spec appends a row with change null and the four signals null', async () => {
  scratch()
  const r = record('--point', 'dispatch', '--route', 'spec')
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /recorded \(dispatch\)/)
  const [row] = rows(home)
  assert.equal(row.point, 'dispatch')
  assert.equal(row.route, 'spec')
  assert.equal(row.change, null)
  assert.deepEqual(row.signals, { wide: null, long: null, devops: null, human: null })
  assert.equal(row.tier, null)
})

test('intake verb — record --point dispatch with a change reads the facts of that change', async () => {
  scratch()
  const r = record('--point', 'dispatch', '--route', 'ship', '--change', NAME)
  assert.equal(r.code, 0, r.stderr)
  const [row] = rows(home)
  assert.equal(row.change, NAME)
  assert.equal(row.route, 'ship')
  assert.equal(row.tier, 1)
})

test('intake verb — a point only the CLI writes, an unknown point, a route that is not listed, dispatch with no route, spec with no change and a change that does not resolve each exit 1 and append nothing', async () => {
  scratch()
  const refused = [
    ['--point', 'close', '--change', NAME],
    ['--point', 'settle', '--change', NAME],
    ['--point', 'bogus', '--change', NAME],
    ['--point', 'dispatch', '--route', 'shipit'],
    ['--point', 'dispatch'],
    ['--point', 'spec'],
    ['--point', 'spec', '--change', 'no-such-change'],
    ['--point', 'dispatch', '--route', 'ship', '--change', 'no-such-change'],
    []
  ]
  for (const args of refused) {
    const r = record(...args)
    assert.equal(r.code, 1, `${args.join(' ')}: ${r.stdout}${r.stderr}`)
    assert.doesNotMatch(r.stderr, /Unknown command/i, `${args.join(' ')}: the verb exists and refuses on its own`)
    assert.equal(rows(home).length, 0, args.join(' '))
    assert.equal(existsSync(join(root, FILE)), false, args.join(' '))
  }
})

test('intake verb — a refused close point says that the CLI itself writes close and settle, and a refused route lists the routes', async () => {
  scratch()
  const close = record('--point', 'close', '--change', NAME)
  assert.match(close.stderr, /close/)
  assert.match(close.stderr, /settle/)
  const route = record('--point', 'dispatch', '--route', 'shipit')
  assert.match(route.stderr, /none/)
  assert.match(route.stderr, /spec/)
})

test('intake verb — --state-home puts the row there and nowhere under the root', async () => {
  scratch()
  const r = record('--point', 'spec', '--change', NAME)
  assert.equal(r.code, 0, r.stderr)
  assert.equal(rows(home).length, 1)
  assert.equal(existsSync(join(root, '.claude', 'learning')), false)
})

test('intake verb — two records append two rows and leave the first line byte-identical', async () => {
  scratch()
  record('--point', 'spec', '--change', NAME)
  const first = readFileSync(join(home, FILE), 'utf8')
  record('--point', 'dispatch', '--route', 'none')
  const both = readFileSync(join(home, FILE), 'utf8')
  assert.ok(both.startsWith(first))
  assert.equal(rows(home).length, 2)
})

test('intake verb — a state home that cannot be written prints a line beginning INTAKE NOT RECORDED: and exits 0', async () => {
  scratch()
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'learning'), 'in the way')
  const r = record('--point', 'spec', '--change', NAME)
  assert.equal(r.code, 0, r.stderr)
  const said = (r.stdout + r.stderr).split('\n').find(l => l.startsWith('INTAKE NOT RECORDED:'))
  assert.ok(said, r.stdout + r.stderr)
  assert.ok(said.includes('intake.jsonl') || said.includes('learning'), said)
})

test('intake verb — a failed write under --json says recorded false with the error and exits 0', async () => {
  scratch()
  mkdirSync(join(home, '.claude'), { recursive: true })
  writeFileSync(join(home, '.claude', 'learning'), 'in the way')
  const r = record('--point', 'spec', '--change', NAME, '--json')
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(Object.keys(out).sort(), ['file', 'point', 'reason', 'recorded'])
  assert.equal(out.recorded, false)
  assert.equal(typeof out.reason, 'string')
})

test('intake verb — a flag the record does not take is refused with exit 2', async () => {
  scratch()
  const r = record('--point', 'spec', '--change', NAME, '--base', 'main')
  assert.equal(r.code, 2)
  assert.equal(rows(home).length, 0)
})

// --- the not-ignored notice through the verb (pull request #58 review, M8) -----------------------

test('intake verb — a record that creates the file in a state home git does not ignore says one line on standard error, exits 0, and the next record says none', async () => {
  scratch()
  git(home, ['init', '-q', '-b', 'main'])
  const first = record('--point', 'spec', '--change', NAME)
  assert.equal(first.code, 0, first.stderr)
  assert.match(first.stdout, /recorded \(spec\)/)
  assert.equal(first.stdout.trim().split('\n').length, 1, 'standard output is the one line it always was')
  const said = first.stderr.split('\n').filter(l => l.includes('intake record not ignored by git'))
  assert.equal(said.length, 1, first.stderr)
  assert.ok(said[0].startsWith('interlock: '), said[0])
  for (const token of ['intake.jsonl', '.gitignore']) assert.ok(said[0].includes(token), `the line lacks ${token}: ${said[0]}`)
  assert.equal(rows(home).length, 1)

  const second = record('--point', 'spec', '--change', NAME)
  assert.equal(second.code, 0, second.stderr)
  assert.doesNotMatch(second.stderr, /intake record not ignored by git/)
  assert.equal(rows(home).length, 2)
})

test('intake verb — the not-ignored line leaves the --json object as it is, and a state home that ignores the record gets no line', async () => {
  scratch()
  git(home, ['init', '-q', '-b', 'main'])
  const loud = record('--point', 'spec', '--change', NAME, '--json')
  assert.equal(loud.code, 0, loud.stderr)
  assert.match(loud.stderr, /intake record not ignored by git/)
  const out = JSON.parse(loud.stdout)
  assert.deepEqual(Object.keys(out).sort(), ['file', 'point', 'reason', 'recorded'])
  assert.equal(out.recorded, true)

  const quiet = join(tmp, 'ignoring')
  mkdirSync(quiet)
  git(quiet, ['init', '-q', '-b', 'main'])
  writeFileSync(join(quiet, '.gitignore'), '.claude/learning/intake.jsonl\n')
  const r = run(['intake', 'record', '--root', root, '--state-home', quiet, '--point', 'spec', '--change', NAME])
  assert.equal(r.code, 0, r.stderr)
  assert.doesNotMatch(r.stderr, /intake record not ignored by git/)
  assert.equal(rows(quiet).length, 1)
})
