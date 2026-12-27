// `interlock depends add|drop|check|order` (change `say-what-a-change-waits-for`,
// spec `change-dependencies`, design §4, §5, §6 and §11): the verbs, run as the
// real binary against a fixture repository, asserting stdout, the `--json`
// objects, the exit status, and that a refusal writes nothing.
//
// The decisions themselves (the record, the states, the lines) are pinned in
// depends.test.mjs; these tests pin what the verbs add: the arguments they read,
// each refusal and its `errors` code, the exit codes with and without `--json`,
// and that no directory name that is not one plain name is ever echoed.
//
// Every test builds its fixture repository in a temporary directory outside this
// repository.

import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = join(REPO, 'cli', 'interlock')
const CHANGES = join('openspec', 'changes')
const RECORD = 'depends-on.json'
const WIDGETS = 'specs/widgets/spec.md'
const GADGETS = 'specs/gadgets/spec.md'
const ODD = 'a b`c'

const requirement = title =>
  [`### Requirement: ${title}`, '', `${title} SHALL hold.`, '', '#### Scenario: It holds', '', '- **WHEN** a thing happens', '- **THEN** it holds', ''].join('\n')
const delta = (section, titles) => `## ${section} Requirements\n\n${titles.map(requirement).join('\n')}\n`
const tasksText = (done, total) =>
  `# Tasks\n\n${Array.from({ length: total }, (_, i) => `- [${i < done ? 'x' : ' '}] 1.${i + 1} Task ${i + 1}`).join('\n')}\n`

let scratch
let root
let outside

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'interlock-depends-cli-'))
  root = join(scratch, 'repo')
  outside = join(scratch, 'outside')
  mkdirSync(join(root, CHANGES), { recursive: true })
  mkdirSync(outside)
})
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true })
})

const cdir = name => join(root, CHANGES, name)
const recordPath = name => join(cdir(name), RECORD)
const put = (rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}

// A change with a proposal, tasks as [done, total] and delta specs as { capability: text }.
function makeChange(name, { tasks = [0, 1], specs } = {}) {
  const dir = join(CHANGES, name)
  put(join(dir, 'proposal.md'), `# ${name}\n\nWhy.\n`)
  put(join(dir, 'tasks.md'), tasksText(...tasks))
  const deltas = specs ?? { widgets: delta('ADDED', [`The ${name} widget`]), gadgets: delta('ADDED', [`The ${name} gadget`]) }
  for (const [capability, text] of Object.entries(deltas)) put(join(dir, 'specs', capability, 'spec.md'), text)
  return cdir(name)
}

const archive = (name, date = '2026-12-01') => {
  mkdirSync(join(root, CHANGES, 'archive'), { recursive: true })
  renameSync(cdir(name), join(root, CHANGES, 'archive', `${date}-${name}`))
}

function interlock(args) {
  const r = spawnSync(process.execPath, [BIN, ...args, '--root', root], { cwd: scratch, encoding: 'utf8', input: '' })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}
const json = args => {
  const r = interlock([...args, '--json'])
  return { ...r, out: JSON.parse(r.stdout) }
}
const lines = r => r.stdout.split('\n').filter(Boolean)
const readRecord = name => JSON.parse(readFileSync(recordPath(name), 'utf8'))

/** Every file under `dir`: path to bytes, so a test can compare two states. */
function tree(dir) {
  const out = {}
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else out[p.slice(dir.length)] = readFileSync(p, 'utf8')
    }
  }
  walk(dir)
  return out
}

const writeRecord = (name, entries) =>
  writeFileSync(recordPath(name), `${JSON.stringify({ schema: 'interlock.depends-on/1', dependsOn: entries }, null, 2)}\n`)

/** A recorded entry for `base`, hashed as `depends add` would, by running it. */
function declare(change, base, why = 'builds on it', extra = []) {
  const r = interlock(['depends', 'add', change, '--on', base, '--why', why, ...extra])
  assert.equal(r.code, 0, `declaring ${base}: ${r.stdout}${r.stderr}`)
}

// ---------------------------------------------------------------------------
// depends add
// ---------------------------------------------------------------------------

test('add records one entry with a hash for each delta spec, prints one line, and changes no file of the base', () => {
  makeChange('alpha')
  makeChange('beta')
  const alphaBefore = tree(cdir('alpha'))
  const r = interlock(['depends', 'add', 'beta', '--on', 'alpha', '--why', 'modifies a requirement alpha adds'])
  assert.equal(r.code, 0, r.stdout + r.stderr)
  assert.equal(lines(r).length, 1)
  assert.ok(/beta/.test(r.stdout) && /alpha/.test(r.stdout) && /open/.test(r.stdout), r.stdout)

  const rec = readRecord('beta')
  assert.equal(rec.schema, 'interlock.depends-on/1')
  assert.equal(rec.dependsOn.length, 1)
  const [entry] = rec.dependsOn
  assert.equal(entry.change, 'alpha')
  assert.equal(entry.why, 'modifies a requirement alpha adds')
  assert.match(entry.recordedAt, /^\d{4}-\d{2}-\d{2}T/)
  assert.deepEqual(entry.specs.map(s => s.path), [GADGETS, WIDGETS])
  assert.ok(entry.specs.every(s => /^[0-9a-f]{64}$/.test(s.sha256)))
  assert.deepEqual(tree(cdir('alpha')), alphaBefore, 'no file of alpha changed')
  assert.ok(readFileSync(recordPath('beta'), 'utf8').endsWith('}\n'))
  assert.deepEqual(readdirSync(cdir('beta')).filter(n => n.endsWith('.tmp')), [], 'no temporary file is left')
})

test('add --json prints change, base, written, state, errors and lines', () => {
  makeChange('alpha')
  makeChange('beta')
  const r = json(['depends', 'add', 'beta', '--on', 'alpha', '--why', 'x'])
  assert.equal(r.code, 0)
  assert.deepEqual(Object.keys(r.out).sort(), ['base', 'change', 'errors', 'lines', 'state', 'written'])
  assert.equal(r.out.change, 'beta')
  assert.equal(r.out.base, 'alpha')
  assert.equal(r.out.written, true)
  assert.equal(r.out.state, 'open')
  assert.deepEqual(r.out.errors, [])
  assert.equal(r.out.lines.length, 1)
})

test('two bases declared one after the other both stay, sorted by name', () => {
  makeChange('alpha')
  makeChange('beta')
  makeChange('gamma')
  declare('gamma', 'beta', 'y')
  declare('gamma', 'alpha', 'x')
  assert.deepEqual(readRecord('gamma').dependsOn.map(e => e.change), ['alpha', 'beta'])
})

test('add reads the change as --change like the positional after the verb, and --again does not swallow it', () => {
  makeChange('alpha')
  makeChange('beta')
  const r = interlock(['depends', 'add', '--change', 'beta', '--on', 'alpha', '--why', 'x'])
  assert.equal(r.code, 0, r.stdout + r.stderr)
  assert.equal(readRecord('beta').dependsOn[0].change, 'alpha')
  put(join(CHANGES, 'alpha', WIDGETS), delta('ADDED', ['Edited']))
  const again = interlock(['depends', 'add', '--again', 'beta', '--on', 'alpha', '--why', 'y'])
  assert.equal(again.code, 0, again.stdout + again.stderr)
  assert.equal(readRecord('beta').dependsOn[0].why, 'y')
})

test('declaring an unchanged base a second time writes nothing and exits 0', () => {
  makeChange('alpha')
  makeChange('beta')
  declare('beta', 'alpha', 'first')
  const before = readFileSync(recordPath('beta'), 'utf8')
  const r = interlock(['depends', 'add', 'beta', '--on', 'alpha', '--why', 'another reason'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /already recorded/)
  assert.equal(readFileSync(recordPath('beta'), 'utf8'), before)
  const j = json(['depends', 'add', 'beta', '--on', 'alpha', '--why', 'another reason'])
  assert.equal(j.out.written, false)
  assert.deepEqual(j.out.errors, [])
  assert.equal(readFileSync(recordPath('beta'), 'utf8'), before)
})

test('a moved base is not accepted by declaring it again, and --again records it as it is now', () => {
  makeChange('alpha')
  makeChange('beta')
  declare('beta', 'alpha', 'first')
  const before = readFileSync(recordPath('beta'), 'utf8')
  const oldHash = readRecord('beta').dependsOn[0].specs.find(s => s.path === WIDGETS).sha256
  put(join(CHANGES, 'alpha', WIDGETS), delta('ADDED', ['Edited since']))

  const refused = interlock(['depends', 'add', 'beta', '--on', 'alpha', '--why', 'x'])
  assert.equal(refused.code, 1)
  assert.ok(refused.stdout.includes(WIDGETS) && refused.stdout.includes('--again'), refused.stdout)
  assert.equal(readFileSync(recordPath('beta'), 'utf8'), before)
  const j = json(['depends', 'add', 'beta', '--on', 'alpha', '--why', 'x'])
  assert.equal(j.code, 1)
  assert.equal(j.out.errors.length, 1)
  assert.equal(j.out.errors[0].code, 'moved')
  assert.equal(j.out.written, false)

  const again = interlock(['depends', 'add', 'beta', '--on', 'alpha', '--why', 're-read after alpha changed', '--again'])
  assert.equal(again.code, 0, again.stdout + again.stderr)
  const rec = readRecord('beta')
  assert.equal(rec.dependsOn.length, 1)
  assert.equal(rec.dependsOn[0].why, 're-read after alpha changed')
  assert.notEqual(rec.dependsOn[0].specs.find(s => s.path === WIDGETS).sha256, oldHash)
})

test('add refuses a base that does not exist, naming the active changes and writing nothing', () => {
  makeChange('beta')
  makeChange('alpha')
  const r = json(['depends', 'add', 'beta', '--on', 'nope', '--why', 'x'])
  assert.equal(r.code, 1)
  assert.equal(r.out.errors[0].code, 'missing-base')
  assert.match(r.out.errors[0].message, /neither an active nor an archived change/)
  assert.ok(r.out.errors[0].message.includes('alpha') && r.out.errors[0].message.includes('beta'))
  assert.equal(r.out.state, null)
  assert.equal(existsSync(recordPath('beta')), false)
  assert.equal(interlock(['depends', 'add', 'beta', '--on', 'nope', '--why', 'x']).code, 1)
})

test('add refuses, with the code for each, a self edge, an empty reason, a base that is not one name, and a missing --on', () => {
  makeChange('alpha')
  makeChange('beta')
  const code = args => json(['depends', 'add', ...args])
  for (const [args, expected] of [
    [['beta', '--on', 'beta', '--why', 'x'], 'self'],
    [['beta', '--on', 'alpha', '--why', ''], 'empty-reason'],
    [['beta', '--on', 'alpha', '--why', '  \n '], 'empty-reason'],
    [['beta', '--on', 'alpha'], 'empty-reason'],
    [['beta', '--on', 'a b', '--why', 'x'], 'not-a-name'],
    [['beta', '--on', '../alpha', '--why', 'x'], 'not-a-name'],
    [['beta', '--why', 'x'], 'not-a-name']
  ]) {
    const r = code(args)
    assert.equal(r.code, 1, args.join(' '))
    assert.equal(r.out.errors.length, 1, args.join(' '))
    assert.equal(r.out.errors[0].code, expected, args.join(' '))
    assert.equal(r.out.ok, undefined)
    assert.equal(r.out.written, false)
    assert.equal(existsSync(recordPath('beta')), false, `${args.join(' ')} wrote nothing`)
  }
})

test('add names the cycle an edge would close and writes nothing for it', () => {
  makeChange('alpha')
  makeChange('beta')
  declare('beta', 'alpha')
  const r = json(['depends', 'add', 'alpha', '--on', 'beta', '--why', 'x'])
  assert.equal(r.code, 1)
  assert.equal(r.out.errors[0].code, 'cycle')
  assert.ok(r.out.errors[0].message.includes('alpha → beta → alpha'), r.out.errors[0].message)
  assert.equal(existsSync(recordPath('alpha')), false)
})

test('add does not write over a record that is unreadable, and says so with a fixed reason', () => {
  makeChange('alpha')
  makeChange('beta')
  writeFileSync(recordPath('beta'), 'SECRETWORD not json')
  const before = readFileSync(recordPath('beta'), 'utf8')
  const r = json(['depends', 'add', 'beta', '--on', 'alpha', '--why', 'x'])
  assert.equal(r.code, 1)
  assert.equal(r.out.errors[0].code, 'unreadable')
  assert.ok(r.out.errors[0].message.startsWith('DEPENDS RECORD UNREADABLE:'))
  assert.ok(!r.stdout.includes('SECRETWORD'))
  assert.equal(readFileSync(recordPath('beta'), 'utf8'), before)
})

test('add accepts an archived base and records the hashes of the archived copy', () => {
  makeChange('alpha')
  makeChange('beta')
  archive('alpha')
  const r = json(['depends', 'add', 'beta', '--on', 'alpha', '--why', 'extends what alpha landed'])
  assert.equal(r.code, 0, r.stdout)
  assert.equal(r.out.state, 'landed')
  const archived = join(root, CHANGES, 'archive', '2026-12-01-alpha', 'specs')
  const expected = readdirSync(archived).sort().map(c => `specs/${c}/spec.md`)
  assert.deepEqual(readRecord('beta').dependsOn[0].specs.map(s => s.path), expected)
})

test('add writes nothing when another change\'s record cannot be read, and names that record', () => {
  makeChange('alpha')
  makeChange('beta')
  makeChange('gamma')
  // alpha builds on gamma, so the new edge reaches gamma's record.
  declare('alpha', 'gamma')
  writeFileSync(recordPath('gamma'), 'not json')
  const r = json(['depends', 'add', 'beta', '--on', 'alpha', '--why', 'x'])
  assert.equal(r.code, 1)
  assert.equal(r.out.errors.length, 1)
  assert.equal(r.out.errors[0].code, 'input-unread')
  assert.equal(r.out.lines.filter(l => l.startsWith('DEPENDS INPUT NOT READ:')).length, 1)
  assert.ok(r.out.lines[0].includes('gamma'), r.out.lines[0])
  assert.equal(existsSync(recordPath('beta')), false)
})

test('add writes nothing when a spec file of the base leads out of the root, and names that file', () => {
  makeChange('alpha', { specs: { widgets: delta('ADDED', ['x']) } })
  makeChange('beta')
  const target = join(outside, 'spec.md')
  writeFileSync(target, delta('ADDED', ['Elsewhere']))
  const link = join(cdir('alpha'), WIDGETS)
  rmSync(link)
  symlinkSync(target, link)
  const r = json(['depends', 'add', 'beta', '--on', 'alpha', '--why', 'x'])
  assert.equal(r.code, 1)
  assert.equal(r.out.errors[0].code, 'input-unread')
  assert.equal(r.out.lines.filter(l => l.startsWith('DEPENDS INPUT NOT READ:')).length, 1)
  assert.ok(r.out.lines[0].includes(WIDGETS), r.out.lines[0])
  assert.ok(!r.stdout.includes(outside), 'the path outside the root is not printed')
  assert.equal(existsSync(recordPath('beta')), false)
})

test('a directory that is not one plain name is not offered, and is never echoed by add', () => {
  makeChange('beta')
  mkdirSync(join(root, CHANGES, ODD, 'specs'), { recursive: true })
  const r = interlock(['depends', 'add', 'beta', '--on', 'nope', '--why', 'x'])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /beta/)
  assert.ok(!(r.stdout + r.stderr).includes(ODD) && !(r.stdout + r.stderr).includes('`'), r.stdout + r.stderr)
  const j = json(['depends', 'add', 'beta', '--on', 'nope', '--why', 'x'])
  assert.ok(!j.stdout.includes('a b'), j.stdout)
  // The directory is no input either: a real add succeeds beside it and never prints it.
  makeChange('alpha')
  const ok = interlock(['depends', 'add', 'beta', '--on', 'alpha', '--why', 'x'])
  assert.equal(ok.code, 0, ok.stdout + ok.stderr)
  assert.ok(!(ok.stdout + ok.stderr).includes(ODD))
})

// ---------------------------------------------------------------------------
// depends drop
// ---------------------------------------------------------------------------

test('drop removes one entry, leaves the other, and prints one line', () => {
  makeChange('alpha')
  makeChange('beta')
  makeChange('gamma')
  declare('gamma', 'alpha')
  declare('gamma', 'beta')
  const r = interlock(['depends', 'drop', 'gamma', '--on', 'alpha'])
  assert.equal(r.code, 0, r.stdout + r.stderr)
  assert.equal(lines(r).length, 1)
  assert.deepEqual(readRecord('gamma').dependsOn.map(e => e.change), ['beta'])
})

test('dropping a base that is not recorded exits 1 and leaves the record byte-identical', () => {
  makeChange('alpha')
  makeChange('beta')
  declare('beta', 'alpha')
  const before = readFileSync(recordPath('beta'), 'utf8')
  const r = json(['depends', 'drop', 'beta', '--on', 'gamma'])
  assert.equal(r.code, 1)
  assert.deepEqual(Object.keys(r.out).sort(), ['base', 'change', 'errors', 'lines', 'written'])
  assert.equal(r.out.errors[0].code, 'not-recorded')
  assert.match(r.out.lines[0], /gamma is not a recorded base of beta/)
  assert.equal(r.out.written, false)
  assert.equal(readFileSync(recordPath('beta'), 'utf8'), before)
  assert.equal(interlock(['depends', 'drop', 'beta', '--on', 'gamma']).code, 1)
})

test('dropping the last base leaves the file with an empty list, and check says nothing is declared', () => {
  makeChange('alpha')
  makeChange('beta')
  declare('beta', 'alpha')
  assert.equal(interlock(['depends', 'drop', 'beta', '--on', 'alpha']).code, 0)
  assert.equal(existsSync(recordPath('beta')), true)
  assert.deepEqual(readRecord('beta').dependsOn, [])
  const r = interlock(['depends', 'check', 'beta'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /^BUILDS ON: nothing declared$/m)
})

test('drop refuses a base that is not one name, an unreadable record, and a change with no record, writing nothing', () => {
  makeChange('alpha')
  makeChange('beta')
  const notName = json(['depends', 'drop', 'beta', '--on', 'a b'])
  assert.equal(notName.code, 1)
  assert.equal(notName.out.errors[0].code, 'not-a-name')
  const none = json(['depends', 'drop', 'beta', '--on', 'alpha'])
  assert.equal(none.code, 1)
  assert.equal(none.out.errors[0].code, 'not-recorded')
  assert.equal(existsSync(recordPath('beta')), false)
  writeFileSync(recordPath('beta'), 'not json')
  const bad = json(['depends', 'drop', 'beta', '--on', 'alpha'])
  assert.equal(bad.code, 1)
  assert.equal(bad.out.errors[0].code, 'unreadable')
  assert.equal(readFileSync(recordPath('beta'), 'utf8'), 'not json')
})

// ---------------------------------------------------------------------------
// A name that does not resolve
// ---------------------------------------------------------------------------

test('add, drop and check answer error and candidates for a name that is not an active change, an archived one included', () => {
  makeChange('alpha')
  makeChange('old')
  archive('old')
  mkdirSync(join(root, CHANGES, ODD), { recursive: true })
  for (const argv of [
    ['depends', 'check', 'nope'],
    ['depends', 'check', 'old'],
    ['depends', 'add', 'nope', '--on', 'alpha', '--why', 'x'],
    ['depends', 'add', 'old', '--on', 'alpha', '--why', 'x'],
    ['depends', 'drop', 'nope', '--on', 'alpha'],
    ['depends', 'drop', 'old', '--on', 'alpha']
  ]) {
    const r = json(argv)
    assert.equal(r.code, 1, argv.join(' '))
    assert.equal(typeof r.out.error, 'string', argv.join(' '))
    assert.deepEqual(r.out.candidates, ['alpha'], argv.join(' '))
    assert.equal(r.out.ok, undefined, `${argv.join(' ')} has no ok`)
    assert.ok(!r.stdout.includes('a b'), 'the odd directory is not echoed')
    const text = interlock(argv)
    assert.equal(text.code, 1, argv.join(' '))
    assert.ok(!(text.stdout + text.stderr).includes(ODD), argv.join(' '))
  }
  assert.equal(existsSync(join(root, CHANGES, 'old')), false)
})

// ---------------------------------------------------------------------------
// depends check
// ---------------------------------------------------------------------------

test('check prints one BUILDS ON line for an open, unchanged base and exits 0', () => {
  makeChange('alpha', { tasks: [0, 12] })
  makeChange('beta')
  declare('beta', 'alpha', 'modifies what alpha adds')
  const r = interlock(['depends', 'check', 'beta'])
  assert.equal(r.code, 0)
  assert.equal(lines(r).length, 1, r.stdout)
  assert.match(r.stdout, /^BUILDS ON: alpha \(open, 12 tasks remaining\) — modifies what alpha adds$/m)
})

test('the JSON of check names an open base in bases[].state, the field a headless spec run stops on', () => {
  makeChange('alpha', { tasks: [0, 1] })
  makeChange('beta')
  declare('beta', 'alpha', 'needs alpha')
  const { bases } = JSON.parse(interlock(['depends', 'check', 'beta', '--json']).stdout)
  assert.deepEqual(bases.map(b => [b.change, b.state]), [['alpha', 'open']])
})

test('check on a change with no record prints nothing declared and exits 0; check reads --change like the positional', () => {
  makeChange('gamma')
  const r = interlock(['depends', 'check', 'gamma'])
  assert.equal(r.code, 0)
  assert.equal(r.stdout, 'BUILDS ON: nothing declared\n')
  const viaFlag = interlock(['depends', 'check', '--change', 'gamma'])
  assert.equal(viaFlag.stdout, r.stdout)
})

test('check fails on a missing base, with the BASE MISSING line, and on a base deleted after it was recorded', () => {
  makeChange('alpha')
  makeChange('beta')
  declare('beta', 'alpha')
  rmSync(cdir('alpha'), { recursive: true })
  const r = interlock(['depends', 'check', 'beta'])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /^BASE MISSING: alpha /m)
  const j = json(['depends', 'check', 'beta'])
  assert.equal(j.out.errors[0].code, 'missing-base')
  assert.equal(j.out.ok, false)
  assert.equal(j.out.bases[0].tasks, null)
  assert.equal(j.out.bases[0].moved, null)
})

test('check fails on a record that is not valid JSON, with one DEPENDS RECORD UNREADABLE line and no nothing-declared line', () => {
  makeChange('beta')
  writeFileSync(recordPath('beta'), 'POISONMARK {nope')
  const r = interlock(['depends', 'check', 'beta'])
  assert.equal(r.code, 1)
  assert.equal(lines(r).length, 1, r.stdout)
  assert.ok(r.stdout.startsWith('DEPENDS RECORD UNREADABLE:'))
  assert.ok(!r.stdout.includes('POISONMARK') && !r.stdout.includes('nothing declared'))
  assert.equal(json(['depends', 'check', 'beta']).out.errors[0].code, 'unreadable')
})

test('check reports a record that names its own change as that error alone, and exits 1', () => {
  makeChange('beta')
  writeRecord('beta', [{ change: 'beta', why: 'itself', recordedAt: '2026-12-01T06:00:00.000Z', specs: [] }])
  const r = json(['depends', 'check', 'beta'])
  assert.equal(r.code, 1)
  assert.deepEqual(r.out.errors.map(e => e.code), ['self'])
  assert.deepEqual(r.out.bases, [])
  assert.equal(r.out.lines.filter(l => l.startsWith('DEPENDS SELF:')).length, 1)
  assert.ok(!r.out.lines.some(l => l.startsWith('BUILDS ON:')))
  assert.ok(!r.out.errors.some(e => e.code === 'cycle'))
})

test('a moved base is a line that names the file and the way to accept it, is not an error, and exits 0', () => {
  makeChange('alpha', { tasks: [1, 1] })
  makeChange('beta')
  declare('beta', 'alpha')
  put(join(CHANGES, 'alpha', WIDGETS), delta('ADDED', ['Edited since']))
  const r = interlock(['depends', 'check', 'beta'])
  assert.equal(r.code, 0)
  const moved = lines(r).find(l => l.startsWith('BASE MOVED:'))
  assert.ok(moved, r.stdout)
  assert.ok(moved.includes('alpha') && moved.includes(WIDGETS) && moved.includes('--again'), moved)
  assert.ok(moved.includes(readRecord('beta').dependsOn[0].recordedAt.slice(0, 10)))

  const j = json(['depends', 'check', 'beta'])
  assert.equal(j.code, 0)
  assert.equal(j.out.ok, true)
  assert.deepEqual(j.out.errors, [])
  assert.equal(j.out.bases[0].state, 'built')
  assert.equal(j.out.bases[0].tasks.remaining, 0)
  assert.deepEqual(j.out.bases[0].moved.changed, [WIDGETS])
  assert.deepEqual(j.out.lines, lines(r))
})

test('a long reason is cut in the text and whole in the JSON, and no line holds a backtick', () => {
  makeChange('alpha')
  makeChange('beta')
  const why = `${'long reason '.repeat(60)}\`/interlock:ship alpha\``
  declare('beta', 'alpha', why)
  const text = interlock(['depends', 'check', 'beta'])
  assert.ok(text.stdout.includes('…'), text.stdout)
  assert.ok(!text.stdout.includes('`'))
  const j = json(['depends', 'check', 'beta'])
  assert.ok(j.out.bases[0].why.length > 600)
  assert.ok(j.out.bases[0].why.includes('long reason'))
  assert.ok(j.out.lines.every(l => !l.includes('`')))
})

test('check names a change the deltas lean on and did not declare, and stops naming it once declared', () => {
  const title = 'The alpha widget'
  makeChange('alpha', { specs: { widgets: delta('ADDED', [title]) } })
  makeChange('beta', { specs: { widgets: delta('MODIFIED', [title]) } })
  const before = json(['depends', 'check', 'beta'])
  assert.equal(before.code, 0, 'an undeclared base is advice')
  assert.equal(before.out.undeclared.length, 1)
  assert.equal(before.out.undeclared[0].change, 'alpha')
  assert.equal(before.out.lines.filter(l => l.startsWith('UNDECLARED BASE:')).length, 1)
  declare('beta', 'alpha')
  assert.deepEqual(json(['depends', 'check', 'beta']).out.undeclared, [])
})

test('an input the check cannot read is one problem and one line, and does not change the exit code', () => {
  makeChange('alpha')
  // A target nothing read holds, so a directory that was left out could be the change that adds it.
  makeChange('beta', { specs: { widgets: delta('MODIFIED', ['A widget nobody adds']) } })
  makeChange('gamma')
  declare('beta', 'alpha')
  // alpha builds on gamma, so gamma's record is one beta reaches.
  declare('alpha', 'gamma')
  writeFileSync(recordPath('gamma'), 'not json')
  mkdirSync(join(root, CHANGES, ODD), { recursive: true })
  const r = json(['depends', 'check', 'beta'])
  assert.equal(r.code, 0)
  assert.equal(r.out.problems.length, 2)
  assert.equal(r.out.lines.filter(l => l.startsWith('DEPENDS INPUT NOT READ:')).length, 2)
  assert.ok(r.out.problems.some(p => p.input.includes('gamma')))
  assert.ok(!r.stdout.includes('a b'), 'the odd directory is not echoed')
})

// ---------------------------------------------------------------------------
// depends order
// ---------------------------------------------------------------------------

function threeChanges({ alphaDone = 0 } = {}) {
  makeChange('alpha', { tasks: [alphaDone, 1] })
  makeChange('beta', { tasks: [0, 2] })
  makeChange('gamma', { tasks: [0, 3] })
  declare('beta', 'alpha')
  declare('gamma', 'beta')
}

test('order lists three changes with their bases first, and says free or waits for', () => {
  threeChanges()
  const r = interlock(['depends', 'order'])
  assert.equal(r.code, 0)
  assert.deepEqual(lines(r), [
    '1. alpha — open (0 of 1 done) · free',
    '2. beta — open (0 of 2 done) · waits for alpha',
    '3. gamma — open (0 of 3 done) · waits for beta'
  ])
})

test('order puts a base before its dependent whatever the names say, ties by name', () => {
  makeChange('zeta')
  makeChange('alpha')
  makeChange('mid')
  declare('alpha', 'zeta')
  assert.deepEqual(json(['depends', 'order']).out.order.map(o => o.change), ['mid', 'zeta', 'alpha'])
})

test('a built base frees its dependent in the JSON, and the object holds order, errors, problems and lines', () => {
  threeChanges({ alphaDone: 1 })
  const r = json(['depends', 'order'])
  assert.equal(r.code, 0)
  assert.deepEqual(Object.keys(r.out).sort(), ['errors', 'lines', 'order', 'problems'])
  const byName = Object.fromEntries(r.out.order.map(o => [o.change, o]))
  assert.equal(byName.alpha.state, 'built')
  assert.equal(byName.beta.free, true)
  assert.equal(byName.gamma.free, false)
  assert.deepEqual(byName.gamma.waitsFor, ['beta'])
})

test('an archived base is not listed and does not hold its dependent', () => {
  makeChange('alpha')
  makeChange('beta')
  declare('beta', 'alpha')
  archive('alpha')
  const r = json(['depends', 'order'])
  assert.deepEqual(r.out.order.map(o => o.change), ['beta'])
  assert.equal(r.out.order[0].free, true)
})

test('order prints (none) when no change is active', () => {
  const r = interlock(['depends', 'order'])
  assert.equal(r.code, 0)
  assert.equal(r.stdout, '(none)\n')
  assert.deepEqual(json(['depends', 'order']).out.order, [])
})

test('order exits 1 naming the cycle when the records hold one', () => {
  makeChange('alpha')
  makeChange('beta')
  const entry = change => ({ change, why: 'x', recordedAt: '2026-12-01T06:00:00.000Z', specs: [] })
  writeRecord('alpha', [entry('beta')])
  writeRecord('beta', [entry('alpha')])
  const r = interlock(['depends', 'order'])
  assert.equal(r.code, 1)
  assert.equal(lines(r).length, 1)
  assert.match(r.stdout, /^DEPENDS CYCLE: alpha → beta → alpha /)
  const j = json(['depends', 'order'])
  assert.equal(j.code, 1)
  assert.equal(j.out.order, null)
  assert.equal(j.out.errors[0].code, 'cycle')
})

test('order exits 1 naming the change whose record is unreadable, and orders nothing', () => {
  makeChange('alpha')
  makeChange('beta')
  writeFileSync(recordPath('beta'), 'not json')
  const r = interlock(['depends', 'order'])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /^DEPENDS RECORD UNREADABLE: .*openspec\/changes\/beta\/depends-on\.json/m)
  assert.ok(!/^1\. /m.test(r.stdout))
  const j = json(['depends', 'order'])
  assert.equal(j.out.order, null)
  assert.equal(j.out.errors[0].code, 'unreadable')
})

test('a directory that is not one plain name is said once and listed nowhere, and the order exits 0', () => {
  makeChange('alpha')
  mkdirSync(join(root, CHANGES, ODD), { recursive: true })
  const r = interlock(['depends', 'order'])
  assert.equal(r.code, 0)
  assert.equal(lines(r)[0], '1. alpha — open (0 of 1 done) · free')
  assert.equal(lines(r).filter(l => l.startsWith('DEPENDS INPUT NOT READ:')).length, 1)
  assert.match(r.stdout, /not one plain name/)
  assert.ok(!r.stdout.includes('a b') && !r.stdout.includes('`'), r.stdout)
  const j = json(['depends', 'order'])
  assert.equal(j.out.problems.length, 1)
  assert.ok(!j.stdout.includes('a b'))
})

test('an entry that names its own change is not an edge of the order', () => {
  makeChange('alpha')
  makeChange('beta')
  const entry = change => ({ change, why: 'x', recordedAt: '2026-12-01T06:00:00.000Z', specs: [] })
  writeRecord('beta', [entry('alpha'), entry('beta')])
  const r = interlock(['depends', 'order'])
  assert.equal(r.code, 0)
  assert.deepEqual(lines(r), ['1. alpha — open (0 of 1 done) · free', '2. beta — open (0 of 1 done) · waits for alpha'])
})

// ---------------------------------------------------------------------------
// The arguments
// ---------------------------------------------------------------------------

test('a flag a leaf does not take is refused by name with exit 2, and a missing verb is refused with exit 1', () => {
  makeChange('alpha')
  for (const argv of [
    ['depends', 'order', '--on', 'x'],
    ['depends', 'check', 'alpha', '--again'],
    ['depends', 'drop', 'alpha', '--on', 'x', '--why', 'y'],
    ['depends', 'add', 'alpha', '--bogus']
  ]) {
    const r = interlock(argv)
    assert.equal(r.code, 2, argv.join(' '))
    assert.match(r.stderr, /unknown flag --/)
  }
  const bare = interlock(['depends'])
  assert.equal(bare.code, 1)
  assert.match(bare.stderr, /depends needs a verb/)
  assert.equal(interlock(['depends', 'frob']).code, 1)
})

test('depends --help prints its four usage lines', () => {
  const r = spawnSync(process.execPath, [BIN, 'depends', '--help'], { encoding: 'utf8' })
  assert.equal(r.status, 0)
  for (const verb of ['add', 'drop', 'check', 'order']) assert.match(r.stdout, new RegExp(`^  interlock depends ${verb} `, 'm'), verb)
  for (const flag of ['--on', '--why', '--again']) assert.ok(r.stdout.includes(flag), flag)
})

test('every depends verb exits with the same code with and without --json', () => {
  makeChange('alpha')
  makeChange('beta')
  declare('beta', 'alpha')
  for (const argv of [
    ['depends', 'check', 'beta'],
    ['depends', 'check', 'alpha'],
    ['depends', 'order'],
    ['depends', 'add', 'beta', '--on', 'alpha', '--why', 'x'],
    ['depends', 'add', 'beta', '--on', 'nope', '--why', 'x'],
    ['depends', 'drop', 'beta', '--on', 'nope']
  ]) {
    assert.equal(json(argv).code, interlock(argv).code, argv.join(' '))
  }
})

// ---------------------------------------------------------------------------
// PR #49 review
// ---------------------------------------------------------------------------

test('add and drop with no --on name the flag, in the text and in the JSON (M6)', () => {
  makeChange('alpha')
  makeChange('beta')
  for (const args of [['depends', 'add', 'beta', '--why', 'x'], ['depends', 'drop', 'beta']]) {
    const r = interlock(args)
    assert.equal(r.code, 1, args.join(' '))
    assert.match(r.stdout, /--on <base>/, args.join(' '))
    assert.ok(!r.stdout.includes('must be one directory name'), 'the change name given was fine')
    const j = json(args)
    assert.equal(j.out.errors[0].code, 'not-a-name')
    assert.match(j.out.errors[0].message, /--on <base>/)
  }
})

test('a sibling record nothing reaches stops neither a check nor an add (M3)', () => {
  makeChange('alpha')
  makeChange('beta')
  makeChange('gamma')
  writeFileSync(recordPath('gamma'), 'not json')
  const first = json(['depends', 'check', 'beta'])
  assert.equal(first.code, 0)
  assert.deepEqual(first.out.problems, [])
  assert.deepEqual(first.out.lines, ['BUILDS ON: nothing declared'])
  declare('beta', 'alpha')
  const second = json(['depends', 'check', 'beta'])
  assert.deepEqual(second.out.problems, [])
})

test('check says a base whose tasks.md cannot be read is not read, never open, and still exits 0 (M2)', () => {
  makeChange('alpha', { tasks: [1, 1] })
  makeChange('beta')
  declare('beta', 'alpha')
  rmSync(join(cdir('alpha'), 'tasks.md'))
  mkdirSync(join(cdir('alpha'), 'tasks.md'))
  writeFileSync(join(cdir('alpha'), 'tasks.md', 'x'), 'x')
  const r = json(['depends', 'check', 'beta'])
  assert.equal(r.code, 0)
  assert.equal(r.out.bases[0].state, 'unread')
  assert.equal(r.out.problems.length, 1)
  assert.match(r.out.lines[0], /^BUILDS ON: alpha \(state not read\) — /)
  assert.match(r.out.lines[1], /^DEPENDS INPUT NOT READ: openspec\/changes\/alpha\/tasks\.md .* then run interlock depends check beta again$/)
})

test('order lists a change whose tasks.md cannot be read as not read, holds its dependents, and exits 0 (M2)', () => {
  makeChange('alpha', { tasks: [1, 1] })
  makeChange('beta')
  declare('beta', 'alpha')
  rmSync(join(cdir('alpha'), 'tasks.md'))
  mkdirSync(join(cdir('alpha'), 'tasks.md'))
  writeFileSync(join(cdir('alpha'), 'tasks.md', 'x'), 'x')
  const r = interlock(['depends', 'order'])
  assert.equal(r.code, 0, r.stdout + r.stderr)
  assert.equal(lines(r)[0], '1. alpha — state not read · free')
  assert.equal(lines(r)[1], '2. beta — open (0 of 1 done) · waits for alpha')
  assert.match(lines(r)[2], /^DEPENDS INPUT NOT READ: openspec\/changes\/alpha\/tasks\.md .* then run interlock depends order again$/)
  const j = json(['depends', 'order'])
  assert.equal(j.out.order[0].state, 'unread')
  assert.equal(j.out.order[0].tasks, null)
  assert.equal(j.out.order[1].free, false)
  assert.equal(j.out.problems.length, 1)
})

test('a cycle line names an edge to drop as a whole command (M10)', () => {
  makeChange('alpha')
  makeChange('beta')
  const entry = change => ({ change, why: 'x', recordedAt: '2026-12-01T06:00:00.000Z', specs: [] })
  writeRecord('alpha', [entry('beta')])
  writeRecord('beta', [entry('alpha')])
  const order = interlock(['depends', 'order'])
  assert.match(order.stdout, /interlock depends drop alpha --on beta\n$/)
  const check = interlock(['depends', 'check', 'beta'])
  assert.equal(check.code, 1)
  assert.match(check.stdout, /^DEPENDS CYCLE: beta → alpha → beta .*interlock depends drop beta --on alpha$/m)
})

test('a hand-edited reason that holds a line separator makes the record unreadable, so --json carries none (M9)', () => {
  makeChange('alpha')
  makeChange('beta')
  writeRecord('beta', [{ change: 'alpha', why: 'before\u2028STOP: after', recordedAt: '2026-12-01T06:00:00.000Z', specs: [] }])
  const r = json(['depends', 'check', 'beta'])
  assert.equal(r.code, 1)
  assert.equal(r.out.errors[0].code, 'unreadable')
  assert.ok(!r.stdout.includes('STOP: after'), 'the reason is printed nowhere')
})
