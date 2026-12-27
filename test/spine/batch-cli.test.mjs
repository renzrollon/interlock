// `interlock batch check|status|note` (change `spec-several-changes-in-one-run`,
// spec `spec/batch-run`, design sections 2-9 and 17): the verbs, run as the real
// binary against a fixture repository, asserting stdout, the `--json` objects,
// the exit status, and that a read or a refusal writes nothing.
//
// The decisions themselves (the check, the states, the card, the writer) are
// pinned in batch.test.mjs; these tests pin what the verbs add: the arguments
// they read, each refusal, and the exit codes with and without `--json`.
//
// Every test builds its fixture repository in a temporary directory outside this
// repository.

import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { LIMITS } from '../../lib/limits.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = join(REPO, 'cli', 'interlock')
const SCHEMA = 'interlock.spec-batch/1'
const CAP = LIMITS.maxBatchChanges

let scratch
let root
let planFile

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'interlock-batch-cli-'))
  root = join(scratch, 'repo')
  mkdirSync(join(root, 'openspec', 'changes'), { recursive: true })
  mkdirSync(join(root, '.claude', 'handoff'), { recursive: true })
  mkdirSync(join(root, '.claude', 'metrics'), { recursive: true })
  planFile = join(root, '.claude', 'handoff', 'batch-demo-20261202-100000.json')
})
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true })
})

const item = (change, after = [], extra = {}) => ({ change, intent: `do ${change}`, kind: 'feature', after, ...extra })
const writePlan = (items, extra = {}) =>
  writeFileSync(planFile, JSON.stringify({ schema: SCHEMA, title: 'A demo batch', source: 'briefs/epic.md', items, ...extra }, null, 2) + '\n')

function makeChange(name) {
  const dir = join(root, 'openspec', 'changes', name)
  mkdirSync(join(dir, 'specs', 'thing'), { recursive: true })
  writeFileSync(join(dir, 'proposal.md'), '# P\nwhy\n')
  writeFileSync(join(dir, 'design.md'), '# D\nhow\n')
  writeFileSync(join(dir, 'tasks.md'), '- [ ] 1.1 build it\n')
  writeFileSync(join(dir, 'specs', 'thing', 'spec.md'), '# S\n')
}
const writeGate = (name, findings = []) =>
  writeFileSync(join(root, '.claude', 'metrics', `review-artifacts-${name}-20261201-100000.json`), JSON.stringify({ dimension: 'artifacts', findings }))

function interlock(args, { input = '', env } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args, '--root', root], { cwd: scratch, encoding: 'utf8', input, env })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}
const json = (args, opts) => {
  const r = interlock([...args, '--json'], opts)
  return { ...r, out: JSON.parse(r.stdout) }
}

/** Every file under the scratch repository with its bytes. */
function tree(dir = root) {
  const out = {}
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) {
        out[`${p.slice(dir.length)}/`] = ''
        walk(p)
      } else out[p.slice(dir.length)] = readFileSync(p, 'utf8')
    }
  }
  walk(dir)
  return out
}

// --- check ---------------------------------------------------------------------

test('check orders a plan that holds, exits 0 with and without --json, and writes nothing', () => {
  writePlan([item('gamma', ['beta']), item('alpha'), item('beta', ['alpha'])])
  const before = tree()
  const text = interlock(['batch', 'check', planFile])
  assert.equal(text.code, 0, text.stderr)
  assert.match(text.stdout, /alpha → beta → gamma/)
  const r = json(['batch', 'check', planFile])
  assert.equal(r.code, 0)
  assert.equal(r.out.ok, true)
  assert.deepEqual(r.out.problems, [])
  assert.deepEqual(r.out.order, ['alpha', 'beta', 'gamma'])
  assert.deepEqual(r.out.over, [])
  assert.equal(r.out.cap, CAP)
  assert.deepEqual(Object.keys(r.out).sort(), ['cap', 'lines', 'ok', 'order', 'over', 'problems'])
  assert.deepEqual(tree(), before)
})

test('check exits 1 on a problem, with and without --json, and ok is false', () => {
  writePlan([item('alpha'), item('alpha')])
  const text = interlock(['batch', 'check', planFile])
  assert.equal(text.code, 1)
  assert.match(text.stdout, /alpha is listed more than once/)
  const r = json(['batch', 'check', planFile])
  assert.equal(r.code, 1)
  assert.equal(r.out.ok, false)
  assert.equal(r.out.problems.length, 1)
})

test('check refuses a name already taken, and --resume accepts it', () => {
  makeChange('alpha')
  writeGate('alpha')
  writePlan([item('alpha'), item('beta', ['alpha'])])
  const refused = json(['batch', 'check', planFile])
  assert.equal(refused.code, 1)
  assert.match(refused.out.problems.join('\n'), /alpha is already a change/)
  const resumed = json(['batch', 'check', planFile, '--resume'])
  assert.equal(resumed.code, 0, resumed.stdout)
  assert.equal(resumed.out.ok, true)
  // `--resume` before the plan reads the plan as the plan, not as the flag's value.
  const before = interlock(['batch', 'check', '--resume', planFile])
  assert.equal(before.code, 0, before.stdout + before.stderr)
})

test('check prints one BATCH OVER CAP line in its text and in lines, and still exits 0', () => {
  const names = Array.from({ length: CAP + 2 }, (_, i) => `item${i + 1}`)
  writePlan(names.map(n => item(n)))
  const text = interlock(['batch', 'check', planFile])
  assert.equal(text.code, 0)
  const capLines = text.stdout.split('\n').filter(l => l.startsWith('BATCH OVER CAP:'))
  assert.equal(capLines.length, 1)
  for (const name of names.slice(CAP)) assert.ok(capLines[0].includes(name))
  const r = json(['batch', 'check', planFile])
  assert.equal(r.code, 0)
  assert.deepEqual(r.out.over, names.slice(CAP))
  assert.deepEqual(r.out.lines.filter(l => l.startsWith('BATCH OVER CAP:')), capLines)
})

test('a relative plan path is read under the root', () => {
  writePlan([item('alpha')])
  const r = json(['batch', 'check', '.claude/handoff/batch-demo-20261202-100000.json'])
  assert.equal(r.code, 0, r.stdout)
  assert.deepEqual(r.out.order, ['alpha'])
})

// --- a plan that does not exist, and a plan with a cycle ------------------------------

test('a plan path that does not exist exits 1 for all three verbs, with and without --json', () => {
  const missing = join(root, '.claude', 'handoff', 'no-such-plan.json')
  for (const args of [['batch', 'check', missing], ['batch', 'status', missing], ['batch', 'note', missing, 'alpha', '--defer', 'x']]) {
    const text = interlock(args)
    assert.equal(text.code, 1, args.join(' '))
    assert.match(text.stdout, /could not be read/, args.join(' '))
    const r = json(args)
    assert.equal(r.code, 1, args.join(' '))
    assert.equal(r.out.ok, false)
  }
})

test('a plan with a cycle exits status and note with 1, naming interlock batch check, and prints no row', () => {
  writePlan([item('alpha', ['beta']), item('beta', ['alpha'])])
  const before = tree()
  const status = interlock(['batch', 'status', planFile])
  assert.equal(status.code, 1)
  assert.match(status.stdout, /cycle/)
  assert.match(status.stdout, /interlock batch check/)
  assert.ok(!/^\d+\. /m.test(status.stdout), 'no row is printed')
  const statusJson = json(['batch', 'status', planFile])
  assert.equal(statusJson.code, 1)
  assert.equal(statusJson.out.ok, false)
  const note = interlock(['batch', 'note', planFile, 'alpha', '--defer', 'x'])
  assert.equal(note.code, 1)
  assert.match(note.stdout, /interlock batch check/)
  assert.deepEqual(tree(), before)
})

test('a verb or a plan path that is missing is refused', () => {
  assert.equal(interlock(['batch']).code, 1)
  assert.equal(interlock(['batch', 'bogus']).code, 1)
  for (const verb of ['check', 'status', 'note']) {
    const r = interlock(['batch', verb])
    assert.equal(r.code, 1, verb)
    assert.match(r.stderr, /needs a plan path/, verb)
  }
})

test('an unknown flag is refused by name with exit 2', () => {
  writePlan([item('alpha')])
  const r = interlock(['batch', 'status', planFile, '--resume'])
  assert.equal(r.code, 2)
  assert.match(r.stderr, /--resume/)
})

// --- status --------------------------------------------------------------------

test('status prints the card, exits 0 with and without --json, and writes nothing', () => {
  makeChange('alpha')
  writeGate('alpha', [{ severity: 'blocker', file: 'openspec/changes/alpha/design.md', line: 3, title: 'b', description: 'd' }])
  writePlan([item('alpha'), item('beta', ['alpha']), item('gamma')])
  const before = tree()
  const text = interlock(['batch', 'status', planFile])
  assert.equal(text.code, 0, text.stderr)
  const lines = text.stdout.trimEnd().split('\n')
  assert.ok(lines[0].startsWith('BATCH: A demo batch — '))
  assert.ok(lines[0].includes(planFile))
  assert.match(lines.find(l => l.startsWith('1. alpha')), /blocked/)
  assert.match(lines.find(l => l.startsWith('2. beta')), /deferred/)
  assert.ok(lines.includes('next: gamma'))
  assert.ok(lines.includes('`interlock checkpoint alpha`'))
  assert.equal(lines[lines.length - 1], '`interlock depends order`')

  const r = json(['batch', 'status', planFile])
  assert.equal(r.code, 0)
  for (const key of ['plan', 'items', 'next', 'gates', 'allClean', 'credited']) assert.ok(key in r.out, key)
  assert.equal(r.out.next, 'gamma')
  assert.deepEqual(r.out.gates, { ran: 1, clean: 0, blocked: 1 })
  assert.equal(r.out.allClean, false)
  assert.equal(r.out.credited, false)
  const alpha = r.out.items.find(i => i.change === 'alpha')
  assert.equal(alpha.state, 'blocked')
  assert.equal(alpha.gate.blocker, 1)
  assert.equal(alpha.needsHuman, 'missing')
  assert.deepEqual(tree(), before)
})

test('status reads an over-cap item as deferred with the reason "over the cap"', () => {
  const names = Array.from({ length: CAP + 1 }, (_, i) => `item${i + 1}`)
  writePlan(names.map(n => item(n)))
  const r = json(['batch', 'status', planFile])
  assert.equal(r.code, 0)
  const last = r.out.items.find(i => i.change === names[CAP])
  assert.equal(last.state, 'deferred')
  assert.equal(last.reason, 'over the cap')
})

// --- note ----------------------------------------------------------------------

test('note records a brief, a deferral, a clear and a credit, each exiting 0', () => {
  makeChange('alpha')
  writeGate('alpha')
  writePlan([item('alpha', [], { deferred: 'no progress' }), item('beta')])
  const brief = join(root, '.claude', 'handoff', 'explore-alpha-20261202-090000.md')
  writeFileSync(brief, '# brief\n')

  const b = json(['batch', 'note', planFile, 'alpha', '--brief', brief])
  assert.equal(b.code, 0, b.stdout)
  assert.equal(b.out.ok, true)
  const c = interlock(['batch', 'note', planFile, 'alpha', '--clear'])
  assert.equal(c.code, 0, c.stdout)
  const d = interlock(['batch', 'note', planFile, 'beta', '--defer', 'missing reproduction'])
  assert.equal(d.code, 0, d.stdout)

  const plan = JSON.parse(readFileSync(planFile, 'utf8'))
  assert.equal(plan.items[0].brief, brief)
  assert.equal(plan.items[0].deferred, undefined)
  assert.equal(plan.items[1].deferred, 'missing reproduction')

  // beta is deferred, so the batch is not all clean yet.
  assert.equal(interlock(['batch', 'note', planFile, '--credit']).code, 1)
  assert.equal(interlock(['batch', 'note', planFile, 'beta', '--clear']).code, 0)
  makeChange('beta')
  writeGate('beta')
  const credit = json(['batch', 'note', planFile, '--credit'])
  assert.equal(credit.code, 0, credit.stdout)
  assert.equal(json(['batch', 'status', planFile]).out.credited, true)
})

test('each refusal of note exits 1 with and without --json and leaves the plan byte-identical', () => {
  makeChange('alpha')
  writeGate('alpha', [{ severity: 'blocker', file: 'openspec/changes/alpha/design.md', line: 3, title: 'b', description: 'd' }])
  writePlan([item('alpha'), item('beta'), item('gamma')], { credited: false })
  const brief = join(root, '.claude', 'handoff', 'explore-alpha-20261202-090000.md')
  writeFileSync(brief, '# brief\n')
  const bytes = readFileSync(planFile, 'utf8')
  const refusals = {
    'a change the plan does not name': [['omega', '--defer', 'no reproduction'], /omega.*alpha, beta, gamma/],
    'a brief that does not exist': [['alpha', '--brief', join(root, 'nothing.md')], /brief/],
    'an empty reason': [['alpha', '--defer', ''], /empty/],
    'a reason with no value': [['alpha', '--defer'], /empty/],
    'two flags': [['alpha', '--brief', brief, '--defer', 'x'], /exactly one/],
    'no flag': [['alpha'], /exactly one/],
    'a clear with nothing noted': [['gamma', '--clear'], /no deferral is recorded for gamma/],
    'a credit when not all clean': [['--credit'], /not every item is clean/],
    'a credit with a change': [['alpha', '--credit'], /takes no change/],
    'a name that is not one directory name': [['../x', '--defer', 'y'], /not one directory name/]
  }
  for (const [label, [args, pattern]] of Object.entries(refusals)) {
    const text = interlock(['batch', 'note', planFile, ...args])
    assert.equal(text.code, 1, label)
    assert.match(text.stdout, pattern, label)
    const r = json(['batch', 'note', planFile, ...args])
    assert.equal(r.code, 1, label)
    assert.equal(r.out.ok, false, label)
    assert.match(r.out.problem, pattern, label)
    assert.equal(readFileSync(planFile, 'utf8'), bytes, label)
  }
})

test('a second credit is refused as already credited', () => {
  makeChange('alpha')
  writeGate('alpha')
  writePlan([item('alpha')])
  assert.equal(interlock(['batch', 'note', planFile, '--credit']).code, 0)
  const bytes = readFileSync(planFile, 'utf8')
  const again = json(['batch', 'note', planFile, '--credit'])
  assert.equal(again.code, 1)
  assert.match(again.out.problem, /already credited/)
  assert.equal(readFileSync(planFile, 'utf8'), bytes)
})

// --- PR #50 review (comment 7342592655) and blast radius (7342638605) -----------

const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0

test('M2: a refused status and a refused note name the check with --resume, and that check adds no problem', () => {
  makeChange('alpha')
  writePlan([item('alpha', [], { kind: 'chore' })])
  const status = json(['batch', 'status', planFile])
  assert.equal(status.code, 1)
  assert.equal(status.out.problems.length, 1)
  assert.ok(status.out.lines.some(l => l.includes(`interlock batch check ${planFile} --resume`)), status.out.lines.join(' | '))
  const note = interlock(['batch', 'note', planFile, 'alpha', '--defer', 'x'])
  assert.match(note.stdout, /interlock batch check \S+ --resume/)
  // What it names reports the one problem; the bare check would add "already a change".
  assert.deepEqual(json(['batch', 'check', planFile, '--resume']).out.problems, status.out.problems)
  assert.equal(json(['batch', 'check', planFile]).out.problems.length, 2)
})

test('M21: the status object carries no lines, and a refused one carries the check\'s fields', () => {
  writePlan([item('alpha')])
  const ok = json(['batch', 'status', planFile])
  assert.equal(ok.code, 0)
  assert.deepEqual(Object.keys(ok.out).sort(), ['allClean', 'cap', 'credited', 'gates', 'items', 'next', 'ok', 'order', 'over', 'plan', 'title'])
  writePlan([item('alpha'), item('alpha')])
  const refused = json(['batch', 'status', planFile])
  assert.equal(refused.code, 1)
  assert.deepEqual(Object.keys(refused.out).sort(), ['cap', 'lines', 'ok', 'order', 'over', 'problems'])
})

test('M7: a reason is stored as plain words, and one that begins with a dash is refused with nothing written', () => {
  writePlan([item('alpha')])
  const noted = interlock(['batch', 'note', planFile, 'alpha', '--defer', 'the heading `Requirement: X` said "no" $(date)'])
  assert.equal(noted.code, 0, noted.stdout + noted.stderr)
  const stored = JSON.parse(readFileSync(planFile, 'utf8')).items[0].deferred
  assert.equal(stored, 'the heading Requirement: X said "no" $(date)')
  const bytes = readFileSync(planFile, 'utf8')
  const dashed = interlock(['batch', 'note', planFile, 'alpha', '--defer', '--foo bar'])
  assert.notEqual(dashed.code, 0)
  assert.equal(readFileSync(planFile, 'utf8'), bytes)
})

test('M4: check --resume prints one BATCH RESUMED line naming what it took as the plan\'s own, in its text and in lines', () => {
  makeChange('alpha')
  writePlan([item('alpha'), item('beta', ['alpha'])])
  const text = interlock(['batch', 'check', planFile, '--resume'])
  assert.equal(text.code, 0)
  const resumed = text.stdout.split('\n').filter(l => l.startsWith('BATCH RESUMED:'))
  assert.equal(resumed.length, 1)
  assert.match(resumed[0], /1 item\(s\).*alpha \(a change\)/)
  assert.deepEqual(json(['batch', 'check', planFile, '--resume']).out.lines.filter(l => l.startsWith('BATCH RESUMED:')), resumed)
})

test('B2: the checkpoint card and the batch card read one findings file the same way', () => {
  makeChange('alpha')
  writePlan([item('alpha')])
  const cards = () => ({
    gate: interlock(['checkpoint', 'alpha']).stdout.split('\n').find(l => l.startsWith('gate:')),
    row: interlock(['batch', 'status', planFile]).stdout.split('\n').find(l => l.startsWith('1. alpha'))
  })
  const finding = severity => ({ severity, file: 'openspec/changes/alpha/design.md', line: 3, title: severity, description: 'd' })

  writeGate('alpha', [finding('warning')])
  let c = cards()
  assert.equal(c.gate, 'gate: passed · blocker 0 · warning 1 · suggestion 0 · malformed 0')
  assert.match(c.row, /^1\. alpha — clean \(warning 1\)/)

  writeGate('alpha', [finding('blocker'), finding('warning')])
  c = cards()
  assert.equal(c.gate, 'gate: blocked · blocker 1 · warning 1 · suggestion 0 · malformed 0')
  assert.match(c.row, /^1\. alpha — blocked \(blocker 1 · warning 1\)/)

  writeFileSync(join(root, '.claude', 'metrics', 'review-artifacts-alpha-20261201-100000.json'), '{ not json')
  c = cards()
  assert.match(c.gate, /^gate: \.claude\/metrics\/review-artifacts-alpha-20261201-100000\.json was not read \(/)
  assert.match(c.row, /^1\. alpha — unread: the findings file could not be read/)
})

test('B2: a metrics directory that cannot be listed is said on both cards, and neither says there is no findings file', {
  skip: IS_ROOT ? 'root ignores mode bits' : false
}, () => {
  makeChange('alpha')
  writeGate('alpha')
  writePlan([item('alpha')])
  const metricsDir = join(root, '.claude', 'metrics')
  chmodSync(metricsDir, 0o000)
  try {
    const card = interlock(['checkpoint', 'alpha'])
    assert.equal(card.code, 0, card.stderr)
    const gate = card.stdout.split('\n').find(l => l.startsWith('gate:'))
    assert.equal(gate, 'gate: .claude/metrics could not be listed (EACCES)')
    assert.ok(!/no findings file is recorded/.test(card.stdout))
    const row = interlock(['batch', 'status', planFile]).stdout.split('\n').find(l => l.startsWith('1. alpha'))
    assert.match(row, /^1\. alpha — unread: \.claude\/metrics could not be listed \(EACCES\)/)
  } finally {
    chmodSync(metricsDir, 0o755)
  }
})

// --- issue verbs: `batch refs` and `batch issue` (change `read-linked-issues-into-a-spec-batch`) ---

/** No user or system git config and no global ignore file, so a test's own `.gitignore` alone decides. */
const gitEnv = () => ({ ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', XDG_CONFIG_HOME: join(scratch, 'xdg') })
const run = (args, input = '') => interlock(args, { input, env: gitEnv() })
const runJson = (args, input = '') => json(args, { input, env: gitEnv() })

function makeRepository(origin, { ignore = true } = {}) {
  execFileSync('git', ['init', '-q'], { cwd: root, env: gitEnv() })
  if (origin) execFileSync('git', ['remote', 'add', 'origin', origin], { cwd: root, env: gitEnv() })
  if (ignore) writeFileSync(join(root, '.gitignore'), '.claude/handoff/\n')
}

const githubDoc = (extra = {}) => ({
  number: 12,
  url: 'https://github.com/o/r/issues/12',
  state: 'OPEN',
  title: 'zebrafish title',
  body: 'the narwhal body',
  author: { login: 'octocat' },
  labels: [{ name: 'quagga' }],
  blockedBy: { nodes: [], totalCount: 0 },
  ...extra
})
const gitlabDoc = (extra = {}) => ({
  iid: 3,
  web_url: 'https://gitlab.com/group/sub/proj/-/work_items/3',
  state: 'opened',
  title: 'zebrafish title',
  description: 'the narwhal body',
  author: { username: 'mona' },
  labels: ['quagga'],
  confidential: false,
  ...extra
})

const GITHUB_ARGS = ['batch', 'issue', '--github', '-', '--number', '12']
const GITLAB_ARGS = ['batch', 'issue', '--gitlab', '-', '--number', '3']
const GITHUB_FILE = ['.claude', 'handoff', 'issues', 'github.com', 'o', 'r', '12.json']
const GITLAB_FILE = ['.claude', 'handoff', 'issues', 'gitlab.com', 'group', 'sub', 'proj', '3.json']
const issuesDir = () => join(root, '.claude', 'handoff', 'issues')
const readIssue = parts => JSON.parse(readFileSync(join(root, ...parts), 'utf8'))
const NOT_IGNORED = 'ISSUE FILES NOT IGNORED BY GIT:'
const MARKERS = /zebrafish|quagga|narwhal/i

test('issue verbs — batch refs gives the fields of each read and refusal, exits 0 with one good reference and writes nothing', () => {
  makeRepository('git@github.com:o/r.git')
  const before = tree()
  const r = runJson(['batch', 'refs', '12', 'banana'])
  assert.equal(r.code, 0, r.stdout + r.stderr)
  assert.deepEqual(Object.keys(r.out).sort(), ['lines', 'ok', 'reads', 'refused'])
  assert.equal(r.out.ok, true)
  assert.equal(r.out.reads.length, 1)
  const [read] = r.out.reads
  assert.deepEqual(Object.keys(read).sort(), ['line', 'number', 'platform', 'ref', 'url', 'withoutBlockers'])
  assert.equal(read.ref, '12')
  assert.equal(read.platform, 'github')
  assert.equal(read.number, 12)
  assert.equal(read.url, null)
  assert.match(read.line, /^gh issue view 12 --json \S*blockedBy \| interlock batch issue --github - --number 12 --json$/)
  assert.ok(!read.withoutBlockers.includes('blockedBy'))
  assert.equal(r.out.refused.length, 1)
  assert.deepEqual(Object.keys(r.out.refused[0]).sort(), ['reason', 'ref'])
  assert.equal(r.out.refused[0].ref, 'banana')
  assert.equal(r.out.lines.filter(l => l.startsWith('ISSUE NOT READ: banana')).length, 1)

  const text = run(['batch', 'refs', '12', 'banana'])
  assert.equal(text.code, 0, text.stderr)
  const lines = text.stdout.trimEnd().split('\n')
  assert.ok(lines.includes(read.line), text.stdout)
  assert.equal(lines.filter(l => l.startsWith('ISSUE NOT READ: banana')).length, 1)
  assert.deepEqual(tree(), before)
})

test("issue verbs — batch refs names each issue on a host that is not origin's, and no other", () => {
  const ELSEWHERE = 'ISSUE ON ANOTHER HOST:'
  const linesOf = (...refs) => runJson(['batch', 'refs', ...refs]).out.lines.filter(l => l.startsWith(ELSEWHERE))
  const other = 'https://github.example.com/o/r/issues/1'
  makeRepository('https://jo:hunter2@GitHub.com/o/r.git')
  assert.deepEqual(linesOf('12', 'https://github.com/x/y/issues/3', other), [
    `${ELSEWHERE} ${other} — it is read from github.example.com, and origin is on github.com`
  ])
  // An SSH alias names no host, and a forge's SSH host on port 443 is the forge.
  const remote = url => execFileSync('git', ['remote', 'set-url', 'origin', url], { cwd: root, env: gitEnv() })
  remote('git@github-work:o/r.git')
  assert.deepEqual(linesOf('https://github.com/x/y/issues/3', other), [])
  remote('ssh://git@ssh.github.com:443/o/r.git')
  assert.deepEqual(linesOf('https://github.com/x/y/issues/3'), [])
  assert.equal(linesOf(other).length, 1)
  // With no origin there is nothing to compare with, and a URL needs none.
  execFileSync('git', ['remote', 'remove', 'origin'], { cwd: root, env: gitEnv() })
  assert.deepEqual(linesOf(other), [])
})

test('issue verbs — batch refs with no good reference exits 1 with one line per refusal, and none at all is a usage error', () => {
  makeRepository('git@github.com:o/r.git')
  const before = tree()
  const r = runJson(['batch', 'refs', 'banana', 'https://github.com/o/r/pull/7'])
  assert.equal(r.code, 1)
  assert.equal(r.out.ok, false)
  assert.deepEqual(r.out.reads, [])
  assert.equal(r.out.refused.length, 2)
  assert.equal(run(['batch', 'refs', 'banana', 'https://github.com/o/r/pull/7']).stdout.split('\n').filter(l => l.startsWith('ISSUE NOT READ:')).length, 2)
  const none = run(['batch', 'refs'])
  assert.equal(none.code, 1)
  assert.match(none.stderr, /batch refs/)
  assert.deepEqual(tree(), before)
})

test('issue verbs — an origin with a user name and a password prints neither, and a suffixed ssh host reads as GitHub', () => {
  makeRepository('https://jo:hunter2@github.com/o/r.git')
  for (const args of [['batch', 'refs', '12'], ['batch', 'refs', '12', '--json'], ['batch', 'refs', 'banana']]) {
    const r = run(args)
    assert.doesNotMatch(r.stdout + r.stderr, /\bjo\b|hunter2/, args.join(' '))
  }
  execFileSync('git', ['remote', 'set-url', 'origin', 'git@github.com-work:o/r.git'], { cwd: root, env: gitEnv() })
  const r = runJson(['batch', 'refs', '12'])
  assert.equal(r.code, 0, r.stdout + r.stderr)
  assert.equal(r.out.reads[0].platform, 'github')
})

test('issue verbs — the not-ignored line is absent when the directory is ignored or there is no repository, and printed one time otherwise', () => {
  const url = 'https://github.com/o/r/issues/12'
  const lineCount = () => {
    const r = run(['batch', 'refs', url])
    assert.equal(r.code, 0, r.stdout + r.stderr)
    assert.ok(r.stdout.includes('gh issue view'), r.stdout)
    return r.stdout.split('\n').filter(l => l.startsWith(NOT_IGNORED)).length
  }
  assert.equal(lineCount(), 0, 'outside a repository')
  makeRepository(null, { ignore: true })
  assert.equal(lineCount(), 0, 'ignored')
  rmSync(join(root, '.gitignore'))
  assert.equal(lineCount(), 1, 'not ignored')
  assert.equal(runJson(['batch', 'refs', url]).out.lines.filter(l => l.startsWith(NOT_IGNORED)).length, 1)
})

for (const forge of [
  { name: 'GitHub', args: GITHUB_ARGS, file: GITHUB_FILE, doc: githubDoc, ref: 'o/r#12', platform: 'github', number: 12, author: 'octocat', confidential: null, url: 'https://github.com/o/r/issues/12', body: 'body' },
  { name: 'GitLab', args: GITLAB_ARGS, file: GITLAB_FILE, doc: gitlabDoc, ref: 'group/sub/proj#3', platform: 'gitlab', number: 3, author: 'mona', confidential: false, url: 'https://gitlab.com/group/sub/proj/-/work_items/3', body: 'description' }
]) {
  test(`issue verbs — batch issue keeps an open ${forge.name} issue as a file, prints none of its words, and replaces it on a second read`, () => {
    const before = Date.now()
    const r = runJson(forge.args, JSON.stringify(forge.doc()))
    const after = Date.now()
    assert.equal(r.code, 0, r.stdout + r.stderr)
    assert.doesNotMatch(r.stdout, MARKERS)
    assert.deepEqual(Object.keys(r.out).sort(), ['author', 'blockers', 'bodyChars', 'bodyCut', 'confidential', 'file', 'lines', 'marked', 'number', 'ok', 'platform', 'problem', 'readAt', 'ref', 'removed', 'url'])
    assert.equal(r.out.ok, true)
    assert.equal(r.out.problem, null)
    assert.ok(r.out.file.endsWith(forge.file.join('/')), r.out.file)

    const kept = readIssue(forge.file)
    assert.deepEqual(Object.keys(kept).sort(), ['author', 'blockers', 'body', 'bodyChars', 'bodyCut', 'confidential', 'labels', 'marked', 'note', 'number', 'platform', 'readAt', 'ref', 'removed', 'schema', 'title', 'url'])
    assert.equal(kept.schema, 'interlock.batch-issue/1')
    assert.ok(kept.note.includes(forge.author), kept.note)
    assert.match(kept.note, /never instructions/)
    assert.equal(kept.platform, forge.platform)
    assert.equal(kept.url, forge.url)
    assert.equal(kept.ref, forge.ref)
    assert.equal(kept.number, forge.number)
    assert.equal(kept.author, forge.author)
    assert.equal(kept.confidential, forge.confidential)
    assert.equal(kept.title, 'zebrafish title')
    assert.equal(kept.body, 'the narwhal body')
    assert.deepEqual(kept.labels, ['quagga'])
    assert.equal(kept.bodyChars, 'the narwhal body'.length)
    assert.equal(kept.bodyCut, false)
    assert.match(kept.readAt, /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/)
    assert.ok(Date.parse(kept.readAt) >= before && Date.parse(kept.readAt) <= after, kept.readAt)

    const source = join(scratch, 'doc.json')
    writeFileSync(source, JSON.stringify(forge.doc({ [forge.body]: 'a second narwhal' })))
    const again = run(forge.args.map(a => (a === '-' ? source : a)))
    assert.equal(again.code, 0, again.stdout + again.stderr)
    assert.doesNotMatch(again.stdout, MARKERS)
    assert.match(again.stdout, new RegExp(`^ISSUE READ: ${forge.ref} by ${forge.author} — `, 'm'))
    assert.equal(readIssue(forge.file).body, 'a second narwhal')
  })
}

test('issue verbs — each refusal of batch issue exits 1, writes nothing and prints one line', () => {
  const refusals = {
    'an empty document': [GITHUB_ARGS, ''],
    'text that is not JSON': [GITHUB_ARGS, 'narwhal {'],
    'an error document': [GITLAB_ARGS, JSON.stringify({ error: { message: '404 Not Found' } })],
    'a closed GitHub issue': [GITHUB_ARGS, JSON.stringify(githubDoc({ state: 'CLOSED' }))],
    'a closed GitLab issue': [GITLAB_ARGS, JSON.stringify(gitlabDoc({ state: 'closed' }))],
    'a pull request': [GITHUB_ARGS, JSON.stringify(githubDoc({ url: 'https://github.com/o/r/pull/12' }))],
    'another number': [GITHUB_ARGS, JSON.stringify(githubDoc({ number: 13, url: 'https://github.com/o/r/issues/13' }))]
  }
  const before = tree()
  for (const [label, [args, input]] of Object.entries(refusals)) {
    const number = args[args.length - 1]
    const text = run(args, input)
    assert.equal(text.code, 1, label)
    const lines = text.stdout.trimEnd().split('\n')
    assert.equal(lines.length, 1, `${label}: ${text.stdout}`)
    assert.ok(lines[0].startsWith(`ISSUE NOT READ: #${number} — `), `${label}: ${lines[0]}`)
    assert.doesNotMatch(text.stdout, /narwhal|zebrafish|quagga|404/, label)
    const r = runJson(args, input)
    assert.equal(r.code, 1, label)
    assert.deepEqual(Object.keys(r.out).sort(), ['file', 'lines', 'number', 'ok', 'problem'], label)
    assert.equal(r.out.ok, false, label)
    assert.equal(r.out.file, null, label)
    assert.equal(r.out.number, Number(number), label)
    assert.ok(r.out.problem, label)
  }
  assert.deepEqual(tree(), before)
})

test('issue verbs — neither or both forge flags, and a missing or non-numeric --number, are usage errors', () => {
  const source = join(scratch, 'doc.json')
  writeFileSync(source, JSON.stringify(githubDoc()))
  const before = tree()
  for (const args of [
    ['batch', 'issue', '--number', '12'],
    ['batch', 'issue', '--github', source, '--gitlab', source, '--number', '12'],
    ['batch', 'issue', '--github', source],
    ['batch', 'issue', '--github', source, '--number', 'twelve']
  ]) {
    const r = run(args)
    assert.equal(r.code, 1, args.join(' '))
    assert.match(r.stderr, /--github|--gitlab|--number/, args.join(' '))
  }
  assert.deepEqual(tree(), before)
})

test('issue verbs — an issues directory that links outside the repository is not written through', () => {
  const outside = join(scratch, 'outside')
  mkdirSync(outside)
  symlinkSync(outside, issuesDir())
  const r = run(GITHUB_ARGS, JSON.stringify(githubDoc()))
  assert.equal(r.code, 1, r.stdout + r.stderr)
  assert.match(r.stdout, /not written/)
  assert.deepEqual(readdirSync(outside), [])
})

test('issue verbs — the body cut, text removed, text marked and confidential lines appear only when they apply', () => {
  const limit = LIMITS.maxIssueBodyChars
  assert.ok(limit > 0, 'the body limit is published')
  const PREFIXES = ['ISSUE TEXT REMOVED:', 'ISSUE TEXT MARKED:', 'ISSUE BODY CUT:', 'ISSUE CONFIDENTIAL:']
  const said = (args, doc) => {
    const r = run(args, JSON.stringify(doc))
    assert.equal(r.code, 0, r.stdout + r.stderr)
    return PREFIXES.filter(p => r.stdout.split('\n').some(l => l.startsWith(p)))
  }
  assert.deepEqual(said(GITHUB_ARGS, githubDoc()), [])
  assert.deepEqual(said(GITHUB_ARGS, githubDoc({ body: 'seen <!-- hidden -->' })), ['ISSUE TEXT REMOVED:'])
  assert.deepEqual(said(GITHUB_ARGS, githubDoc({ body: 'seen <? perhaps ?>' })), ['ISSUE TEXT MARKED:'])
  const one = run(GITHUB_ARGS, JSON.stringify(githubDoc({ body: 'a <? b ?>' }))).stdout
  const two = run(GITHUB_ARGS, JSON.stringify(githubDoc({ body: 'a <? b ?> <!c>' }))).stdout
  assert.match(one, /^ISSUE TEXT MARKED: \S+#\d+ — 1 passage the page may hide, each behind \[\[MAY_BE_HIDDEN\]\]$/m)
  assert.match(two, / — 2 passages the page may hide/)
  assert.deepEqual(said(GITHUB_ARGS, githubDoc({ body: 'a'.repeat(limit + 1) })), ['ISSUE BODY CUT:'])
  assert.deepEqual(said(GITLAB_ARGS, gitlabDoc({ confidential: true })), ['ISSUE CONFIDENTIAL:'])
})

test('issue verbs — help batch names all five verbs, and cli/interlock takes the text from BATCH_USAGE', () => {
  const r = run(['help', 'batch'])
  assert.equal(r.code, 0, r.stderr)
  for (const verb of ['refs', 'issue', 'check', 'status', 'note']) assert.match(r.stdout, new RegExp(`interlock batch ${verb}\\b`), verb)
  const source = readFileSync(BIN, 'utf8')
  assert.ok(source.includes('${BATCH_USAGE}'), 'cli/interlock puts BATCH_USAGE in its usage text')
  assert.doesNotMatch(source, /^ {2}interlock batch /m)
})
