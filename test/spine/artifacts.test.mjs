import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  RED_SECTION_MARKER,
  detectRedSection,
  isCoverableSource,
  listChanges,
  resolveChange,
  inspectChange,
  journeyGaps,
  readJourneySources,
  formatInspection,
  parseTasks,
  tickTasks,
  normalizeTaskMarkers,
  planCoverage,
  taskMatchesId
} from '../../lib/artifacts.mjs'
import { LIMITS } from '../../lib/limits.mjs'

let root

before(() => {
  root = mkdtempSync(join(tmpdir(), 'interlock-artifacts-'))
  const change = join(root, 'openspec', 'changes', 'add-auth')
  mkdirSync(join(change, 'specs', 'auth'), { recursive: true })
  writeFileSync(join(change, 'proposal.md'), '# Proposal\n')
  writeFileSync(join(change, 'design.md'), '# Design\n')
  writeFileSync(join(change, 'tasks.md'), '# Tasks\n\n- [x] 1.1 scaffold\n- [ ] 1.2 wire\n')
  writeFileSync(join(change, 'specs', 'auth', 'spec.md'), '# Auth\n')

  const partial = join(root, 'openspec', 'changes', 'half-done')
  mkdirSync(partial, { recursive: true })
  writeFileSync(join(partial, 'proposal.md'), '# Proposal\n')

  // archive/ must never be treated as an active change
  mkdirSync(join(root, 'openspec', 'changes', 'archive', 'old'), { recursive: true })
})

after(() => rmSync(root, { recursive: true, force: true }))

// --- change discovery -----------------------------------------------------

test('lists active changes and excludes archive/', () => {
  assert.deepEqual(listChanges(root), ['add-auth', 'half-done'])
})

test('listChanges is empty rather than throwing when openspec/ is absent', () => {
  assert.deepEqual(listChanges(join(root, 'nope')), [])
})

test('resolveChange reports ambiguity instead of guessing', () => {
  const r = resolveChange(root)
  assert.ok(r.error)
  assert.deepEqual(r.candidates, ['add-auth', 'half-done'])
})

test('resolveChange accepts an explicit name and rejects an unknown one', () => {
  assert.deepEqual(resolveChange(root, 'add-auth'), { name: 'add-auth' })
  const bad = resolveChange(root, 'ghost')
  assert.match(bad.error, /not found/)
})

test('a lone change resolves without being named', () => {
  const solo = mkdtempSync(join(tmpdir(), 'interlock-solo-'))
  mkdirSync(join(solo, 'openspec', 'changes', 'only-one'), { recursive: true })
  assert.deepEqual(resolveChange(solo), { name: 'only-one' })
  rmSync(solo, { recursive: true, force: true })
})

test('dot-named directories are not changes (cli/change-resolution)', () => {
  const dotted = mkdtempSync(join(tmpdir(), 'interlock-dot-'))
  const base = join(dotted, 'openspec', 'changes')
  mkdirSync(join(base, '.claude'), { recursive: true })
  mkdirSync(join(base, 'add-auth'), { recursive: true })
  assert.deepEqual(listChanges(dotted), ['add-auth'])
  assert.deepEqual(resolveChange(dotted), { name: 'add-auth' })
  rmSync(dotted, { recursive: true, force: true })
})

test('only archive/ and a dot-named directory lists nothing', () => {
  const bare = mkdtempSync(join(tmpdir(), 'interlock-bare-'))
  const base = join(bare, 'openspec', 'changes')
  mkdirSync(join(base, 'archive'), { recursive: true })
  mkdirSync(join(base, '.cache'), { recursive: true })
  assert.deepEqual(listChanges(bare), [])
  rmSync(bare, { recursive: true, force: true })
})

// --- inspection -----------------------------------------------------------

test('a complete change is ready, with task progress counted', () => {
  const r = inspectChange(root, 'add-auth')
  assert.equal(r.ready, true)
  assert.deepEqual(r.missing, [])
  assert.equal(r.tasks.total, 2)
  assert.equal(r.tasks.done, 1)
  assert.equal(r.tasks.remaining, 1)
  assert.deepEqual(r.specFiles, ['auth/spec.md'])
})

test('an incomplete change is not ready and names what is missing', () => {
  const r = inspectChange(root, 'half-done')
  assert.equal(r.ready, false)
  assert.deepEqual(r.missing, ['design.md', 'tasks.md'])
  assert.ok(r.problems.some(p => p.includes('design.md')))
})

test('a missing change reports exists:false rather than throwing', () => {
  const r = inspectChange(root, 'ghost')
  assert.equal(r.exists, false)
  assert.equal(r.ready, false)
})

// --- task parsing ---------------------------------------------------------

test('parses checked and unchecked task lines with line numbers', () => {
  const tasks = parseTasks('# Tasks\n\n- [ ] 1.1 alpha\n- [x] 1.2 beta\n* [X] 1.3 gamma\n')
  assert.equal(tasks.length, 3)
  assert.deepEqual(tasks.map(t => t.done), [false, true, true])
  assert.equal(tasks[0].text, '1.1 alpha')
  assert.equal(tasks[0].line, 3)
})

test('each task line carries the id a caller would tick', () => {
  // Resolved once, here, so a host reporting what is still unchecked never has
  // to split the text itself. The id is whatever `taskMatchesId` would match,
  // including a bare section number; a line that opens with prose has none.
  const tasks = parseTasks('- [ ] 1.1 alpha\n- [x] 2.10.3 beta\n- [ ] rename the module\n- [ ] 3 files need renaming\n')
  assert.deepEqual(tasks.map(t => t.id), ['1.1', '2.10.3', null, '3'])
  for (const t of tasks) {
    if (t.id) assert.ok(taskMatchesId(t.text, t.id), `${t.id} must be tickable on its own line`)
  }
})

test('prose and headings are not mistaken for tasks', () => {
  assert.equal(parseTasks('# Tasks\n\nSome prose.\n\n## Section\n').length, 0)
  assert.equal(parseTasks('').length, 0)
  assert.equal(parseTasks(null).length, 0)
})

test('taskMatchesId covers an id that is the whole text or a leading token', () => {
  assert.equal(taskMatchesId('1.1 wire', '1.1'), true)
  assert.equal(taskMatchesId('1.1', '1.1'), true)
  assert.equal(taskMatchesId('1.10 extra', '1.1'), false)
  assert.equal(taskMatchesId('2.1 wire', '1.1'), false)
})

test('tickTasks flips matching unchecked boxes and leaves others', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'interlock-tick-'))
  const change = join(tmp, 'openspec', 'changes', 'add-auth')
  mkdirSync(change, { recursive: true })
  writeFileSync(join(change, 'tasks.md'), '# Tasks\n\n- [ ] 1.1 scaffold\n- [ ] 1.2 wire\n- [x] 1.3 done\n')
  const r = tickTasks(tmp, 'add-auth', ['1.1', '1.3', '9.9'])
  assert.deepEqual(r.ticked, ['1.1'])
  assert.deepEqual(r.already, ['1.3'])
  assert.deepEqual(r.missing, ['9.9'])
  const md = readFileSync(join(change, 'tasks.md'), 'utf8')
  assert.match(md, /- \[x\] 1\.1 scaffold/)
  assert.match(md, /- \[ \] 1\.2 wire/)
  rmSync(tmp, { recursive: true, force: true })
})

// --- task-line parity with the pinned OpenSpec release ---------------------------------

test('every list marker and box shape OpenSpec counts is a task, each open', () => {
  const md = [
    '- [ ] 1.1 dash',
    '* [ ] 1.2 star',
    '+ [ ] 1.3 plus',
    '1. [ ] 1.4 ordered dot',
    '2) [ ] 1.5 ordered paren',
    '  - [ ] 1.6 nested',
    '- [ ]',
    ''
  ].join('\n')
  const tasks = parseTasks(md)
  assert.equal(tasks.length, 7, 'one task per line')
  assert.deepEqual(tasks.map(t => t.line), [1, 2, 3, 4, 5, 6, 7])
  assert.deepEqual(tasks.map(t => t.done), Array(7).fill(false))
  assert.deepEqual(tasks.map(t => t.id), ['1.1', '1.2', '1.3', '1.4', '1.5', '1.6', null])
  assert.equal(tasks[6].text, '', 'an empty task has empty text and no id the tick can address')
})

test('an unrecognised marker is open work and only x or X inside the box is done', () => {
  const tasks = parseTasks('- [~] 2.1 tilde\n- [] 2.2 empty box\n- [ x ] 2.3 padded x\n- [X] 2.4 capital\n')
  assert.deepEqual(tasks.map(t => t.done), [false, false, true, true])
  assert.deepEqual(tasks.map(t => t.id), ['2.1', '2.2', '2.3', '2.4'])
})

test('a link bullet is not a task', () => {
  assert.equal(parseTasks('- [A](./notes.md)\n- [ref][1]\n').length, 0)
})

test('inspectChange counts a [~] line as remaining work', () => {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-tilde-'))
  try {
    const change = join(dir, 'openspec', 'changes', 'half')
    mkdirSync(change, { recursive: true })
    for (const f of ['proposal.md', 'design.md']) writeFileSync(join(change, f), '# x\n')
    writeFileSync(join(change, 'tasks.md'), '# Tasks\n\n- [x] 1.1 done\n- [~] 2.1 wire the guard\n')
    const r = inspectChange(dir, 'half')
    assert.equal(r.tasks.total, 2)
    assert.equal(r.tasks.remaining, 1)
    assert.equal(r.tasks.done, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('tickTasks rewrites the box it matched, whatever list marker or box shape', () => {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-tick-shape-'))
  try {
    const change = join(dir, 'openspec', 'changes', 'shapes')
    mkdirSync(change, { recursive: true })
    writeFileSync(join(change, 'tasks.md'), '+ [ ] 1.1 alpha\n1. [~] 1.2 beta\n- [ x ] 1.3 gamma\n')
    const r = tickTasks(dir, 'shapes', ['1.1', '1.2', '1.3'])
    assert.deepEqual(r.ticked, ['1.1', '1.2'])
    assert.deepEqual(r.already, ['1.3'])
    assert.deepEqual(r.missing, [])
    assert.equal(readFileSync(join(change, 'tasks.md'), 'utf8'), '+ [x] 1.1 alpha\n1. [x] 1.2 beta\n- [ x ] 1.3 gamma\n')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('normalizeTaskMarkers rewrites every matched box to [ ] and keeps the rest of the line', () => {
  const md = [
    '# Tasks',
    '+ [x] 1.1 alpha',
    '1. [~] 1.2 beta',
    '- [ x ] 1.3 gamma [x] tail',
    '- [] 1.4 delta',
    '* [X] 1.5 epsilon',
    '- [ ] 1.6 already open',
    'prose [x] stays',
    '- [A](./notes.md)',
    ''
  ].join('\n')
  const want = [
    '# Tasks',
    '+ [ ] 1.1 alpha',
    '1. [ ] 1.2 beta',
    '- [ ] 1.3 gamma [x] tail',
    '- [ ] 1.4 delta',
    '* [ ] 1.5 epsilon',
    '- [ ] 1.6 already open',
    'prose [x] stays',
    '- [A](./notes.md)',
    ''
  ].join('\n')
  assert.equal(normalizeTaskMarkers(md), want)
})

test('planCoverage fails when classified tasks omit an unchecked checkbox', () => {
  const remaining = parseTasks('- [ ] 1.1 a\n- [ ] 1.2 b\n- [x] 1.3 c\n')
  const miss = planCoverage(remaining, [{ id: '1.1' }])
  assert.equal(miss.ok, false)
  assert.deepEqual(miss.omitted, ['1.2 b'])
  const full = planCoverage(remaining, [{ id: '1.1' }, { id: '1.2' }])
  assert.equal(full.ok, true)
  assert.deepEqual(full.omitted, [])
})

test('a tasks.md with no checkboxes is flagged as a problem', () => {
  const empty = mkdtempSync(join(tmpdir(), 'interlock-empty-'))
  const c = join(empty, 'openspec', 'changes', 'x')
  mkdirSync(c, { recursive: true })
  for (const f of ['proposal.md', 'design.md']) writeFileSync(join(c, f), '# x\n')
  writeFileSync(join(c, 'tasks.md'), '# Tasks\n\nTBD\n')
  const r = inspectChange(empty, 'x')
  assert.equal(r.ready, false)
  assert.ok(r.problems.some(p => p.includes('no checkbox')))
  rmSync(empty, { recursive: true, force: true })
})

// --- coverage filtering ---------------------------------------------------

test('real source files are coverable', () => {
  for (const p of ['src/a.ts', 'lib/b.tsx', 'pkg/c.go', 'app/d.py', 'x/e.rs', 'f.vue']) {
    assert.equal(isCoverableSource(p), true, p)
  }
})

test('tests, config, docs, dotfiles and generated output are not coverable', () => {
  for (const p of [
    'src/a.test.ts',
    'src/a.spec.tsx',
    '__tests__/a.ts',
    'e2e/a.ts',
    'tests/a.py',
    'node_modules/x/a.js',
    'dist/a.js',
    'coverage/a.js',
    'vendor/a.go',
    '.github/a.ts',
    'jest.config.js',
    'types/a.d.ts',
    'README.md',
    'package.json',
    'script.sh'
  ]) {
    assert.equal(isCoverableSource(p), false, p)
  }
})

test('degenerate paths are not coverable', () => {
  for (const p of ['', null, undefined, 42, 'noext']) {
    assert.equal(isCoverableSource(p), false, String(p))
  }
})

// ---------------------------------------------------------------------------
// The TDD task shape, read off tasks.md.
//
// This is the input to `resolveRedWave` in lib/run.mjs, which is the only thing
// that turns a red-first tasks.md into a red-first RUN. It is deliberately a
// pure text reader rather than a model judgement: the shape is a fact the author
// wrote down, and re-deciding it on every run would let two runs of the same
// unedited change execute in different orders.
// ---------------------------------------------------------------------------

test('the red section is detected from the numbered heading that carries the marker', () => {
  const markdown = [
    '# Tasks',
    '',
    `## 1. ${RED_SECTION_MARKER}`,
    '',
    '- [ ] 1.1 write the failing suite',
    '',
    '## 2. Make it green',
    '',
    '- [ ] 2.1 implement'
  ].join('\n')
  assert.equal(detectRedSection(markdown), 1)
})

test('a change with no marker has no red section, which is every ordinary change', () => {
  const markdown = '# Tasks\n\n## 1. Scaffold\n\n- [ ] 1.1 do it\n\n## 2. Tests\n\n- [ ] 2.1 cover it\n'
  assert.equal(detectRedSection(markdown), null)
})

test('the marker is matched case-insensitively and inside a longer heading', () => {
  // The skill writes a plain heading, but an author retitling the section is
  // not trying to turn the shape off. Substring + case-insensitive keeps the
  // common edits working; anything further from the words is genuinely a
  // different heading and reads as no signal, which `run` then says out loud.
  assert.equal(detectRedSection('## 1. FAILING TESTS FIRST\n'), 1)
  assert.equal(detectRedSection(`## 1. ${RED_SECTION_MARKER} (parser boundary)\n`), 1)
  assert.equal(detectRedSection('## 1. Failing  tests  first\n'), null, 'respaced is a different heading')
})

test('only the LOWEST marked section counts', () => {
  // A marked section further down describes tests that run AFTER
  // implementation, which is not a red wave. Honouring the later one would move
  // tests earlier than the author put them.
  const markdown = [
    '## 1. Scaffold',
    '- [ ] 1.1 x',
    `## 2. ${RED_SECTION_MARKER}`,
    '- [ ] 2.1 y',
    `## 3. ${RED_SECTION_MARKER}`,
    '- [ ] 3.1 z'
  ].join('\n')
  // Reported as 2; the PLANNER then refuses it, because 2 is not the first
  // section. Detection reports what it read, adjudication happens once.
  assert.equal(detectRedSection(markdown), 2)
})

test('detection survives degenerate input rather than throwing', () => {
  for (const value of ['', null, undefined, '# Tasks\n', '- [ ] 1.1 no headings at all\n']) {
    assert.equal(detectRedSection(value), null, String(value))
  }
})

test('a marker that is not a numbered section heading is not a section', () => {
  // Prose mentioning the phrase, a bullet, and a deeper heading level are all
  // text — only `## N.` names a wave.
  assert.equal(detectRedSection(`We will do ${RED_SECTION_MARKER}.\n`), null)
  assert.equal(detectRedSection(`- [ ] 1.1 ${RED_SECTION_MARKER}\n`), null)
  assert.equal(detectRedSection(`### 1. ${RED_SECTION_MARKER}\n`), null)
  assert.equal(detectRedSection(`## ${RED_SECTION_MARKER}\n`), null, 'an unnumbered section names no wave')
})

test('inspectChange reports the red section beside the tasks it was read from', () => {
  // Same bytes, one read: the shape of a change and its task list must not be
  // able to disagree about which file they came from.
  const dir = join(root, 'openspec', 'changes', 'tdd-shaped')
  mkdirSync(join(dir, 'specs'), { recursive: true })
  writeFileSync(join(dir, 'proposal.md'), '# Proposal\n')
  writeFileSync(join(dir, 'design.md'), '# Design\n')
  writeFileSync(
    join(dir, 'tasks.md'),
    `# Tasks\n\n## 1. ${RED_SECTION_MARKER}\n\n- [ ] 1.1 red\n\n## 2. Green\n\n- [ ] 2.1 impl\n`
  )

  const info = inspectChange(root, 'tdd-shaped')
  assert.equal(info.tasks.redSection, 1)
  assert.equal(info.tasks.total, 2)

  // And an ordinary change reports null rather than omitting the field, so a
  // reader can tell "no red section" from "this build does not know about them".
  assert.equal(inspectChange(root, 'add-auth').tasks.redSection, null)
  assert.equal(inspectChange(root, 'does-not-exist').tasks.redSection, null)
})

// --- change width (spec: spec/change-width) ---------------------------------
//
// The caps are read from LIMITS by name and never written as literals here, so
// the cap-authority sweep keeps its one reader and a changed cap moves these
// tests with it.

/**
 * A ready change with `specs` nested delta specs (specs/<domain>/<capability>/
 * spec.md) and `tasks` checkbox tasks. `specs: null` writes no specs/ directory
 * and `tasks: null` writes no tasks.md.
 */
function widthChange(name, { specs, tasks, artifacts = true, extra = () => {} }) {
  const dir = join(root, 'openspec', 'changes', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'proposal.md'), '# Proposal\n')
  if (artifacts) writeFileSync(join(dir, 'design.md'), '# Design\n')
  if (tasks !== null) {
    const lines = Array.from({ length: tasks }, (_, i) => `- [ ] 1.${i + 1} task ${i + 1}`)
    writeFileSync(join(dir, 'tasks.md'), `# Tasks\n\n${lines.join('\n')}\n`)
  }
  if (specs !== null) {
    for (let i = 0; i < specs; i++) {
      const cap = join(dir, 'specs', `domain-${i % 3}`, `capability-${i}`)
      mkdirSync(cap, { recursive: true })
      writeFileSync(join(cap, 'spec.md'), '# Spec Delta\n')
    }
    mkdirSync(join(dir, 'specs'), { recursive: true })
  }
  extra(dir)
  return dir
}

test('width: a change within both caps reports its counts, the published caps, and is not wide', () => {
  widthChange('width-within', { specs: 2, tasks: 8 })
  const r = inspectChange(root, 'width-within')
  assert.deepEqual(r.width, {
    capabilities: 2,
    tasks: 8,
    caps: { maxChangeCapabilities: LIMITS.maxChangeCapabilities, maxChangeTasks: LIMITS.maxChangeTasks },
    wide: false,
    over: []
  })
  assert.equal(r.ready, true)
  assert.doesNotMatch(formatInspection(r), /CHANGE WIDE:/)
})

test('width: nested delta specs over the capability cap make a ready change wide, and the text names each capability directory', () => {
  const n = LIMITS.maxChangeCapabilities + 1
  widthChange('width-caps', { specs: n, tasks: 3 })
  const r = inspectChange(root, 'width-caps')
  assert.equal(r.ready, true, 'width never flips ready')
  assert.equal(r.width.capabilities, n)
  assert.equal(r.width.tasks, 3)
  assert.equal(r.width.wide, true)
  assert.deepEqual(r.width.over, ['capabilities'])

  const text = formatInspection(r)
  assert.match(text, new RegExp(`CHANGE WIDE: ${n} capabilities \\(max ${LIMITS.maxChangeCapabilities}\\)`))
  assert.doesNotMatch(text, /tasks \(max/, 'a change within the task cap does not name the task cap')
  for (let i = 0; i < n; i++) {
    assert.ok(text.includes(`domain-${i % 3}/capability-${i}`), `capability directory ${i} is not listed`)
  }
})

test('width: a change over the task cap alone is wide for tasks only', () => {
  const n = LIMITS.maxChangeTasks + 1
  widthChange('width-tasks', { specs: 1, tasks: n })
  const r = inspectChange(root, 'width-tasks')
  assert.equal(r.ready, true)
  assert.equal(r.width.tasks, n)
  assert.equal(r.width.capabilities, 1)
  assert.equal(r.width.wide, true)
  assert.deepEqual(r.width.over, ['tasks'])

  const text = formatInspection(r)
  assert.match(text, new RegExp(`CHANGE WIDE: [^\\n]*${n} tasks \\(max ${LIMITS.maxChangeTasks}\\)`))
  assert.doesNotMatch(text, /capabilities \(max/)
})

test('width: a change over both caps names both, in the order capabilities then tasks', () => {
  const c = LIMITS.maxChangeCapabilities + 1
  const t = LIMITS.maxChangeTasks + 1
  widthChange('width-both', { specs: c, tasks: t })
  const r = inspectChange(root, 'width-both')
  assert.equal(r.ready, true)
  assert.equal(r.width.wide, true)
  assert.deepEqual(r.width.over, ['capabilities', 'tasks'])

  const text = formatInspection(r)
  assert.match(text, new RegExp(`${c} capabilities \\(max ${LIMITS.maxChangeCapabilities}\\)`))
  assert.match(text, new RegExp(`${t} tasks \\(max ${LIMITS.maxChangeTasks}\\)`))
})

test('width: a change with no specs and no tasks measures zero, is not wide, and is not ready for its own reasons', () => {
  widthChange('width-empty', { specs: null, tasks: null, artifacts: false })
  const r = inspectChange(root, 'width-empty')
  assert.equal(r.width.capabilities, 0)
  assert.equal(r.width.tasks, 0)
  assert.equal(r.width.wide, false)
  assert.deepEqual(r.width.over, [])
  assert.equal(r.ready, false)
  assert.ok(r.problems.some(p => p.includes('design.md')), 'ready is false for the missing artifacts, not width')
  assert.doesNotMatch(formatInspection(r), /CHANGE WIDE:/)
})

test('width: only spec.md files are capabilities, so a stray note under specs/ is not counted', () => {
  widthChange('width-stray', {
    specs: 2,
    tasks: 4,
    extra: dir => {
      writeFileSync(join(dir, 'specs', 'notes.md'), '# stray\n')
      writeFileSync(join(dir, 'specs', 'domain-0', 'README.md'), '# stray\n')
    }
  })
  const r = inspectChange(root, 'width-stray')
  assert.equal(r.width.capabilities, 2)
  assert.equal(r.width.wide, false)
  assert.deepEqual(r.width.over, [])
})

// --- an archived change resolves read-only, by opt-in (design §6, D4) ---------

function archivedRepo() {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-archived-'))
  const put = (rel, text) => {
    mkdirSync(join(dir, rel, '..'), { recursive: true })
    writeFileSync(join(dir, rel), text)
  }
  for (const date of ['2026-10-27', '2026-10-28']) {
    const at = `openspec/changes/archive/${date}-x`
    put(`${at}/proposal.md`, '# Proposal\n')
    put(`${at}/design.md`, '# Design\n')
    put(`${at}/tasks.md`, `# Tasks\n\n- [x] 1.1 ${date}\n`)
    put(`${at}/specs/alpha/spec.md`, '# Alpha\n')
  }
  put('openspec/changes/archive/2026-10-29-x-other/proposal.md', '# Not x\n')
  return dir
}

test('archived: a named change only in the archive resolves read-only from the latest dated directory', async () => {
  const dir = archivedRepo()
  try {
    const r = resolveChange(dir, 'x', { archived: true })
    assert.deepEqual(r, { name: 'x', dir: join('openspec', 'changes', 'archive', '2026-10-28-x'), archived: true })
    const inspected = inspectChange(dir, 'x', { dir: r.dir, archived: r.archived })
    assert.equal(inspected.exists, true)
    assert.equal(inspected.archived, true)
    assert.equal(inspected.path, join(dir, r.dir))
    assert.equal(inspected.tasks.items[0].text, '1.1 2026-10-28', 'the latest date wins')
    assert.deepEqual(inspected.specFiles, ['alpha/spec.md'])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('archived: an active change wins over an archived one of the same name and says archived: false', () => {
  const dir = archivedRepo()
  try {
    mkdirSync(join(dir, 'openspec', 'changes', 'x'), { recursive: true })
    assert.deepEqual(resolveChange(dir, 'x', { archived: true }), {
      name: 'x',
      dir: join('openspec', 'changes', 'x'),
      archived: false
    })
    assert.equal('archived' in inspectChange(dir, 'x'), false, 'an active inspection carries no archived key')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('archived: without the option, listings and the no-name default exclude the archive', async () => {
  const dir = archivedRepo()
  try {
    assert.deepEqual(listChanges(dir), [])
    assert.match(resolveChange(dir, 'x').error, /not found/)
    assert.match(resolveChange(dir).error, /no changes found/)
    assert.match(resolveChange(dir, undefined, { archived: true }).error, /no changes found/, 'the no-name default never reads the archive')
    const { detectUnarchived } = await import('../../lib/drift.mjs')
    assert.deepEqual(detectUnarchived(dir), [], 'drift lists no archived change as unarchived')
    const { assessReadiness } = await import('../../lib/ready.mjs')
    assert.throws(() => assessReadiness(dir, 'x'), /not found/, 'ready does not select an archived change')
    assert.throws(() => assessReadiness(dir), /no changes found/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- the living specs the domain selection scans (review fixes on PR #29, M3 and M10) ---

/** A git repository with two committed living specs, then a working tree that moved on from that commit. */
async function livingRepo() {
  const { execFileSync } = await import('node:child_process')
  const dir = mkdtempSync(join(tmpdir(), 'interlock-living-specs-'))
  const env = { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.invalid' }
  const git = args => execFileSync('git', args, { cwd: dir, env, encoding: 'utf8' })
  const spec = (cap, text) => {
    mkdirSync(join(dir, 'openspec', 'specs', cap), { recursive: true })
    writeFileSync(join(dir, 'openspec', 'specs', cap, 'spec.md'), text)
  }
  git(['init', '-q', '-b', 'main'])
  spec('alpha', 'alpha at the base — café ✓\n')
  spec('review/beta', 'beta at the base\n')
  git(['add', '-A'])
  git(['commit', '-q', '-m', 'base'])
  const sha = git(['rev-parse', 'HEAD']).trim()
  spec('alpha', 'alpha edited after the base\n')
  rmSync(join(dir, 'openspec', 'specs', 'review'), { recursive: true })
  spec('gamma', 'gamma added after the base\n')
  // cli/interlock's gitText, counted.
  const calls = []
  const gitText = (root, args, { input, encoding = 'utf8' } = {}) => {
    calls.push(args[0])
    return execFileSync('git', args, { cwd: root, encoding, input, stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'] })
  }
  return { dir, sha, gitText, calls }
}

test('readLivingSpecs at a ref lists and reads that ref\'s specs in two git calls, not the working tree\'s', async () => {
  const { readLivingSpecs } = await import('../../lib/artifacts.mjs')
  const { dir, sha, gitText, calls } = await livingRepo()
  try {
    const at = readLivingSpecs(dir, sha, { gitText })
    assert.deepEqual(at.capabilities, ['alpha', 'review/beta'], 'a capability added since the ref is not in force at it')
    assert.deepEqual(at.texts, { alpha: 'alpha at the base — café ✓\n', 'review/beta': 'beta at the base\n' })
    assert.deepEqual(at.problems, [])
    assert.deepEqual(calls, ['ls-tree', 'cat-file'], 'one list and one batched read, however many specs')

    const wt = readLivingSpecs(dir, null)
    assert.deepEqual(wt.capabilities, ['alpha', 'gamma'])
    assert.equal(wt.texts.alpha, 'alpha edited after the base\n')
    assert.deepEqual(wt.problems, [])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readLivingSpecs says why it read nothing: a ref git cannot list, no git reader, a batch that fails', async () => {
  const { readLivingSpecs } = await import('../../lib/artifacts.mjs')
  const { dir, sha, gitText } = await livingRepo()
  try {
    const bad = readLivingSpecs(dir, 'no-such-ref', { gitText })
    assert.deepEqual([bad.capabilities, bad.texts], [[], {}])
    assert.match(bad.problems[0], /^the living specs at no-such-ref could not be listed \(/)
    assert.match(readLivingSpecs(dir, sha).problems[0], /this host supplies no git reader/)
    assert.match(readLivingSpecs(dir, '--output=x', { gitText }).problems[0], /not a ref/)
    const failing = (root, args, opts) => {
      if (args[0] === 'cat-file') throw new Error('fatal: batch broke')
      return gitText(root, args, opts)
    }
    const half = readLivingSpecs(dir, sha, { gitText: failing })
    assert.deepEqual(half.capabilities, ['alpha', 'review/beta'])
    assert.deepEqual(half.texts, {})
    assert.match(half.problems[0], /could not be read \(fatal: batch broke\)/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('readLivingCapabilities names an openspec/specs it could not read; a tree with none is no problem', async (t) => {
  const { readLivingCapabilities, listLivingCapabilities } = await import('../../lib/artifacts.mjs')
  const { chmodSync } = await import('node:fs')
  const dir = mkdtempSync(join(tmpdir(), 'interlock-living-caps-'))
  try {
    assert.deepEqual(readLivingCapabilities(dir), { capabilities: [], problems: [] })
    const top = join(dir, 'openspec', 'specs')
    mkdirSync(join(top, 'alpha'), { recursive: true })
    writeFileSync(join(top, 'alpha', 'spec.md'), 'a\n')
    assert.deepEqual(readLivingCapabilities(dir), { capabilities: ['alpha'], problems: [] })
    chmodSync(top, 0o000)
    try {
      let enforced = true
      try {
        readFileSync(join(top, 'alpha', 'spec.md'))
        enforced = false
      } catch {
        // denied, as it should be
      }
      if (!enforced) return t.skip('this user can read a mode-000 directory')
      const r = readLivingCapabilities(dir)
      assert.deepEqual(r.capabilities, [])
      assert.match(r.problems[0], /^openspec\/specs could not be read \(EACCES\)$/)
      assert.deepEqual(listLivingCapabilities(dir), [], 'the list-only form is unchanged')
    } finally {
      chmodSync(top, 0o755)
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- PR #47 review: the wording lint is opt-in, and an unread spec is said (M8, M11) ---

test('inspectChange carries wording only when asked: every caller but validate skips the spec scan', () => {
  assert.equal('wording' in inspectChange(root, 'add-auth'), false)
  assert.ok(Array.isArray(inspectChange(root, 'add-auth', { wording: true }).wording))
  assert.equal('wording' in inspectChange(root, 'no-such-change'), false)
  assert.deepEqual(inspectChange(root, 'no-such-change', { wording: true }).wording, [])
})

test('a delta spec that cannot be read is one wording entry saying its wording was not checked', () => {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-artifacts-unread-'))
  try {
    const change = join(dir, 'openspec', 'changes', 'c')
    mkdirSync(join(change, 'specs', 'a'), { recursive: true })
    writeFileSync(join(change, 'proposal.md'), '# P\n')
    writeFileSync(join(change, 'design.md'), '# D\n')
    writeFileSync(join(change, 'tasks.md'), '- [ ] 1.1 x\n')
    symlinkSync(join(dir, 'nowhere.md'), join(change, 'specs', 'a', 'spec.md'))
    const r = inspectChange(dir, 'c', { wording: true })
    assert.deepEqual(r.specFiles, ['a/spec.md'])
    assert.equal(r.wording.length, 1)
    assert.match(r.wording[0].message, /^WORDING: specs\/a\/spec\.md could not be read \(ENOENT\); its wording was not checked$/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- journeys on the validate line (change `check-journeys-against-living-requirements`) ---
//
// Every fixture is built in a temporary directory outside the repository.

const jfixtures = []
after(() => {
  for (const d of jfixtures) rmSync(d, { recursive: true, force: true })
})

const REQ = h => `### Requirement: ${h}\nThe system SHALL hold it.\n\n#### Scenario: One\n- **WHEN** x\n- **THEN** y\n`
const livingOf = headings => headings.map(REQ).join('\n')
const deltaOf = ({ added = [], modified = [], removed = [], renamed = [] }) => {
  const out = []
  if (added.length) out.push('## ADDED Requirements', ...added.map(h => (h.block ? h.block : REQ(h))))
  if (modified.length) out.push('## MODIFIED Requirements', ...modified.map(h => (h.block ? h.block : REQ(h))))
  if (removed.length) out.push('## REMOVED Requirements', ...removed.map(h => `### Requirement: ${h}\n**Reason**: gone\n`))
  if (renamed.length) {
    out.push('## RENAMED Requirements')
    for (const [from, to] of renamed) out.push(`- FROM: \`### Requirement: ${from}\``, `- TO: \`### Requirement: ${to}\``)
  }
  return out.join('\n') + '\n'
}
/** One journey block; `steps` are `{ text, cites: ['cap › heading'] }`, all in one path `Main flow`. */
const journey = (heading, steps, { title = 'Main flow' } = {}) => {
  const out = [`### Requirement: ${heading}`, 'A person SHALL walk this flow.', '', `#### Scenario: ${title}`, '- **GIVEN** a person at the start', '- **WHEN** the person takes these steps in order']
  steps.forEach((st, i) => {
    out.push(`  ${i + 1}. ${st.text}`)
    for (const c of st.cites ?? []) out.push(`     - **Cites:** ${c}`)
  })
  out.push('- **THEN** the person is at the end', '')
  return out.join('\n')
}

/**
 * A project: `living` maps capability -> text, `changes` maps a change name to
 * `{ specs: { capability: text } }`. Each change gets its three artifacts.
 */
function jproject({ living = {}, changes = {}, archive = {} } = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-journeys-artifacts-'))
  jfixtures.push(dir)
  const put = (path, text) => {
    mkdirSync(join(path, '..'), { recursive: true })
    writeFileSync(path, text)
  }
  for (const [cap, text] of Object.entries(living)) put(join(dir, 'openspec', 'specs', cap, 'spec.md'), text)
  const writeChange = (base, spec) => {
    put(join(base, 'proposal.md'), '# Proposal\n')
    put(join(base, 'design.md'), '# Design\n')
    put(join(base, 'tasks.md'), '- [ ] 1.1 do it\n')
    for (const [cap, text] of Object.entries(spec.specs ?? {})) put(join(base, 'specs', cap, 'spec.md'), text)
  }
  for (const [name, spec] of Object.entries(changes)) writeChange(join(dir, 'openspec', 'changes', name), spec)
  for (const [name, spec] of Object.entries(archive)) writeChange(join(dir, 'openspec', 'changes', 'archive', name), spec)
  return dir
}

const ORDERS = livingOf(['An order SHALL be placed with one item', 'A cart SHALL expire'])
const LOYALTY = livingOf(['A paid order SHALL earn one stamp'])
const FLOW = journey('Journey — order and earn', [
  { text: 'Places an order.', cites: ['orders › An order SHALL be placed with one item'] },
  { text: 'Pays and earns a stamp.', cites: ['loyalty › A paid order SHALL earn one stamp'] },
  { text: 'Leaves.' }
])
const living2 = { orders: ORDERS, loyalty: LOYALTY, journeys: FLOW }
const problemsOf = r => r.problems.filter(p => p.startsWith('journey cite'))

test('journeys: removing a cited requirement stops the change at the validate line, naming journey, path, step, cite, file and line', () => {
  const dir = jproject({ living: living2, changes: { c: { specs: { orders: deltaOf({ removed: ['An order SHALL be placed with one item'] }) } } } })
  const r = inspectChange(dir, 'c')
  assert.equal(r.ready, false)
  const entries = problemsOf(r)
  assert.equal(entries.length, 1)
  assert.match(entries[0], /^journey cite orphaned:/)
  for (const token of ['Journey — order and earn', 'Main flow', 'step 1', 'orders', 'An order SHALL be placed with one item', 'openspec/specs/journeys/spec.md:']) {
    assert.ok(entries[0].includes(token), `${token} in ${entries[0]}`)
  }
  assert.equal(r.journeys.rows.length, 1)
  assert.equal(r.journeys.rows[0].status, 'orphaned')
  assert.equal(r.journeys.rows[0].problem, true)
  assert.match(formatInspection(r), /problem: journey cite orphaned:/)
})

test('journeys: the same change with the journey edited is ready', () => {
  const edited = journey('Journey — order and earn', [
    { text: 'Pays and earns a stamp.', cites: ['loyalty › A paid order SHALL earn one stamp'] },
    { text: 'Leaves.' }
  ])
  const dir = jproject({
    living: living2,
    changes: {
      c: {
        specs: {
          orders: deltaOf({ removed: ['An order SHALL be placed with one item'] }),
          journeys: deltaOf({ modified: [{ block: edited }] })
        }
      }
    }
  })
  const r = inspectChange(dir, 'c')
  assert.deepEqual(problemsOf(r), [])
  assert.equal(r.ready, true)
  assert.equal(r.journeys.rows.length, 0)
  assert.equal(r.journeys.touched.length, 1)
  assert.equal(r.journeys.touched[0].edited, 'modified')
})

test('journeys: a rename of a cited requirement reads renamed and names the new heading', () => {
  const dir = jproject({ living: living2, changes: { c: { specs: { orders: deltaOf({ renamed: [['An order SHALL be placed with one item', 'An order SHALL carry an item']] }) } } } })
  const r = inspectChange(dir, 'c')
  assert.equal(r.ready, false)
  assert.match(problemsOf(r)[0], /^journey cite renamed:.*now An order SHALL carry an item/)
  assert.equal(r.journeys.rows[0].to, 'An order SHALL carry an item')
})

test('journeys: a journey the change writes that cites a heading nothing holds is broken and blocks', () => {
  const own = journey('Journey — new flow', [{ text: 'Does a thing.', cites: ['orders › A requirement nobody wrote'] }])
  const dir = jproject({ living: living2, changes: { c: { specs: { journeys: deltaOf({ added: [{ block: own }] }) } } } })
  const r = inspectChange(dir, 'c')
  assert.equal(r.ready, false)
  assert.equal(problemsOf(r).length, 1)
  assert.match(problemsOf(r)[0], /^journey cite broken:/)
})

test('journeys: a cite that was already broken does not block an unrelated change, and is counted in one line', () => {
  const stale = journey('Journey — stale', [{ text: 'Does a thing.', cites: ['orders › A heading long gone'] }])
  const dir = jproject({ living: { ...living2, journeys: FLOW + '\n' + stale }, changes: { c: { specs: { loyalty: deltaOf({ added: ['A stamp SHALL expire'] }) } } } })
  const r = inspectChange(dir, 'c')
  assert.equal(r.ready, true)
  assert.deepEqual(problemsOf(r), [])
  assert.equal(r.journeys.lines.length, 1)
  assert.match(r.journeys.lines[0], /^JOURNEY BROKEN: 1 .*interlock drift/)
})

test('journeys: modified and pending cites do not block', () => {
  const own = journey('Journey — new flow', [{ text: 'Waits.', cites: ['loyalty › A stamp SHALL be shown'] }])
  const dir = jproject({
    living: living2,
    changes: {
      c: {
        specs: {
          orders: deltaOf({ modified: ['An order SHALL be placed with one item'] }),
          journeys: deltaOf({ added: [{ block: own }] })
        }
      },
      base: { specs: { loyalty: deltaOf({ added: ['A stamp SHALL be shown'] }) } }
    }
  })
  const r = inspectChange(dir, 'c')
  assert.equal(r.ready, true)
  assert.deepEqual(r.journeys.rows.map(x => x.status).sort(), ['modified', 'pending'])
  assert.ok(r.journeys.rows.every(x => x.problem === false))
  assert.ok(r.journeys.lines.some(l => l.startsWith('JOURNEY PENDING:') && l.includes('base')))
  assert.ok(r.journeys.lines.some(l => l.startsWith('JOURNEY TOUCHED:')))
})

test('journeys: a pending cite reads another active change\'s delta, and names it', () => {
  const dir = jproject({
    living: { ...living2, journeys: journey('Journey — later', [{ text: 'Waits.', cites: ['loyalty › A stamp SHALL be shown'] }]) },
    changes: { c: { specs: { orders: deltaOf({ added: ['An order SHALL be refunded'] }) } }, base: { specs: { loyalty: deltaOf({ renamed: [['A paid order SHALL earn one stamp', 'A stamp SHALL be shown']] }) } } }
  })
  const r = inspectChange(dir, 'c')
  assert.equal(r.journeys.rows.length, 1)
  assert.equal(r.journeys.rows[0].status, 'pending')
  assert.deepEqual(r.journeys.rows[0].changes, ['base'])
  assert.equal(r.ready, true)
})

test('journeys: a nested journeys/<area> capability is read as journeys', () => {
  const nested = journey('Journey — onboarding', [{ text: 'Signs up.', cites: ['orders › A requirement nobody wrote'] }])
  const dir = jproject({ living: { orders: ORDERS, 'journeys/onboarding': nested }, changes: { c: { specs: { orders: deltaOf({ added: ['An order SHALL be refunded'] }) } } } })
  const r = inspectChange(dir, 'c')
  assert.equal(r.journeys.present, true)
  assert.equal(r.journeys.count, 1)
  assert.equal(r.journeys.cites, 1)
  assert.equal(r.journeys.rows[0].capability, 'journeys/onboarding')
  assert.equal(r.journeys.rows[0].file, 'openspec/specs/journeys/onboarding/spec.md')
  assert.equal(r.ready, true)
})

test('journeys: file names the delta spec for a journey the change writes and the living spec otherwise', () => {
  const own = journey('Journey — new flow', [{ text: 'Does a thing.', cites: ['orders › A requirement nobody wrote'] }])
  const dir = jproject({
    living: { ...living2, journeys: FLOW },
    changes: {
      c: {
        specs: {
          orders: deltaOf({ removed: ['An order SHALL be placed with one item'] }),
          journeys: deltaOf({ added: [{ block: own }] })
        }
      }
    }
  })
  const r = inspectChange(dir, 'c')
  const byJourney = Object.fromEntries(r.journeys.rows.map(x => [x.journey, x.file]))
  assert.equal(byJourney['Journey — new flow'], 'openspec/changes/c/specs/journeys/spec.md')
  assert.equal(byJourney['Journey — order and earn'], 'openspec/specs/journeys/spec.md')
  assert.ok(r.journeys.rows.every(x => !x.file.includes('\\') && !x.file.startsWith('/')))
})

test('journeys: a change that touches no journey carries the counts and no lines', () => {
  const two = FLOW + '\n' + journey('Journey — second', [{ text: 'One.', cites: ['orders › A cart SHALL expire'] }, { text: 'Two.' }])
  const dir = jproject({ living: { ...living2, journeys: two }, changes: { c: { specs: { loyalty: deltaOf({ added: ['A stamp SHALL expire'] }) } } } })
  const r = inspectChange(dir, 'c')
  assert.equal(r.journeys.checked, true)
  assert.equal(r.journeys.reason, null)
  assert.equal(r.journeys.present, true)
  assert.equal(r.journeys.count, 2)
  assert.equal(r.journeys.cites, 3)
  assert.equal(r.journeys.uncited, 2)
  for (const k of ['rows', 'touched', 'malformed', 'unread', 'lines']) assert.deepEqual(r.journeys[k], [], k)
  assert.ok(!formatInspection(r).split('\n').some(l => l.startsWith('JOURNEY')))
})

test('journeys: a repository with no journeys leaves ready, problems and the first text line as they were', () => {
  const dir = jproject({ living: { orders: ORDERS }, changes: { c: { specs: { orders: deltaOf({ added: ['An order SHALL be refunded'] }) } } } })
  const r = inspectChange(dir, 'c')
  assert.equal(r.ready, true)
  assert.deepEqual(r.problems, [])
  assert.deepEqual(r.journeys, {
    checked: true, reason: null, present: false, count: 0, cites: 0, uncited: 0,
    rows: [], touched: [], malformed: [], unread: [], lines: []
  })
  assert.equal(formatInspection(r).split('\n')[0], 'READY — c: 1 of 1 task(s) remaining')
  assert.ok(!formatInspection(r).includes('JOURNEY'))
})

test('journeys: an archived change is not checked, whether flagged or read from its archive directory', () => {
  const spec = { specs: { orders: deltaOf({ removed: ['An order SHALL be placed with one item'] }) } }
  const dir = jproject({ living: living2, archive: { '2026-01-01-c': spec }, changes: { c: spec } })
  const flagged = inspectChange(dir, 'c', { archived: true })
  assert.equal(flagged.journeys.checked, false)
  assert.match(flagged.journeys.reason, /archived/)
  assert.deepEqual(flagged.journeys.lines, [])
  assert.deepEqual(problemsOf(flagged), [])
  const bare = inspectChange(dir, 'c', { dir: 'openspec/changes/archive/2026-01-01-c' })
  assert.equal(bare.exists, true)
  assert.equal(bare.journeys.checked, false)
  assert.match(bare.journeys.reason, /archived/)
  assert.deepEqual(bare.journeys.lines, [])
  assert.deepEqual(problemsOf(bare), [])
  assert.equal(bare.ready, true)
})

test('journeys: a missing change directory is not checked and says why', () => {
  const dir = jproject({ living: living2 })
  const r = inspectChange(dir, 'ghost')
  assert.equal(r.journeys.checked, false)
  assert.match(r.journeys.reason, /does not exist/)
  assert.ok(r.journeys.lines[0].startsWith('JOURNEYS NOT CHECKED:'))
})

test('journeys: a row names where the cite is and what it cites', () => {
  const dir = jproject({ living: living2, changes: { c: { specs: { orders: deltaOf({ removed: ['An order SHALL be placed with one item'] }) } } } })
  const row = inspectChange(dir, 'c').journeys.rows[0]
  assert.deepEqual(Object.keys(row).sort(), ['capability', 'changes', 'cites', 'file', 'journey', 'line', 'path', 'problem', 'status', 'step', 'to'])
  assert.equal(row.capability, 'journeys')
  assert.equal(row.path, 'Main flow')
  assert.equal(row.step, 1)
  assert.deepEqual(row.cites, { capability: 'orders', heading: 'An order SHALL be placed with one item' })
  assert.equal(row.to, null)
  assert.ok(Number.isInteger(row.line) && row.line > 0)
})

test('journeys: a journeys spec that cannot be read is named, said, and never blocks', () => {
  const dir = jproject({ living: { orders: ORDERS }, changes: { c: { specs: { orders: deltaOf({ added: ['An order SHALL be refunded'] }) } } } })
  mkdirSync(join(dir, 'openspec', 'specs', 'journeys', 'spec.md'), { recursive: true })
  const r = inspectChange(dir, 'c')
  assert.equal(r.journeys.present, true)
  assert.equal(r.journeys.unread.length, 1)
  assert.equal(r.journeys.unread[0].file, 'openspec/specs/journeys/spec.md')
  assert.ok(r.journeys.unread[0].reason)
  assert.ok(r.journeys.lines.some(l => l.startsWith('JOURNEY UNREAD:') && l.includes('journeys/spec.md')))
  assert.equal(r.ready, true)
  assert.deepEqual(problemsOf(r), [])
})

test('journeys: a cited capability whose spec.md is a directory is named, gets no row and no problem', () => {
  const dir = jproject({ living: { journeys: FLOW, loyalty: LOYALTY }, changes: { c: { specs: { loyalty: deltaOf({ added: ['A stamp SHALL expire'] }) } } } })
  mkdirSync(join(dir, 'openspec', 'specs', 'orders', 'spec.md'), { recursive: true })
  const r = inspectChange(dir, 'c')
  assert.ok(r.journeys.unread.some(u => u.file === 'openspec/specs/orders/spec.md'))
  assert.equal(r.journeys.rows.length, 0)
  assert.deepEqual(problemsOf(r), [])
  assert.equal(r.ready, true)
})

test('journeys: an unreadable delta of another change withholds only the rows it decides', () => {
  const journeys = journey('Journey — mixed', [
    { text: 'Has A.', cites: ['orders › An order SHALL be placed with one item'] },
    { text: 'Has Z.', cites: ['orders › Z SHALL be nowhere'] }
  ])
  const dir = jproject({
    living: { orders: ORDERS, journeys },
    changes: { c: { specs: { orders: deltaOf({ removed: ['An order SHALL be placed with one item'] }) } }, other: {} }
  })
  mkdirSync(join(dir, 'openspec', 'changes', 'other', 'specs', 'orders', 'spec.md'), { recursive: true })
  const r = inspectChange(dir, 'c')
  assert.equal(r.journeys.rows.length, 1)
  assert.equal(r.journeys.rows[0].status, 'orphaned')
  assert.ok(r.journeys.unread.some(u => u.file === 'openspec/changes/other/specs/orders/spec.md'))
  assert.equal(problemsOf(r).length, 1)
})

test('journeys: a capability name that climbs out of openspec/specs is never read', () => {
  const sneaky = journey('Journey — sneaky', [{ text: 'Reads.', cites: ['../../../etc › passwd'] }])
  const dir = jproject({ living: { journeys: sneaky }, changes: { c: { specs: {} } } })
  const src = readJourneySources(dir, { name: 'c', dir: join(dir, 'openspec', 'changes', 'c'), specFiles: [] })
  assert.deepEqual(src.specs, {})
  assert.deepEqual(src.unread, [])
})

test('journeys: a reader that throws is said, never thrown, and leaves ready alone', () => {
  const dir = jproject({ living: living2, changes: { c: { specs: { orders: deltaOf({ added: ['An order SHALL be refunded'] }) } } } })
  const r = inspectChange(dir, 'c', { readJourneys: () => { throw new Error('boom\nsecond line') } })
  assert.equal(r.journeys.checked, false)
  assert.equal(r.journeys.present, false)
  assert.match(r.journeys.reason, /^the journeys check failed: boom/)
  assert.ok(!r.journeys.reason.includes('\n'))
  assert.equal(r.journeys.lines.length, 1)
  assert.ok(r.journeys.lines[0].startsWith('JOURNEYS NOT CHECKED:'))
  assert.equal(r.ready, true)
  assert.deepEqual(problemsOf(r), [])
  assert.ok(formatInspection(r).split('\n').some(l => l.startsWith('JOURNEYS NOT CHECKED:')))
})

test('journeys: journeyGaps carries the not-checked and unread lines of a block, and no other line', () => {
  const dir = jproject({ living: living2, changes: { c: { specs: { orders: deltaOf({ modified: ['An order SHALL be placed with one item'] }) } } } })
  const whole = inspectChange(dir, 'c')
  assert.ok(whole.journeys.lines.some(l => l.startsWith('JOURNEY TOUCHED:')), whole.journeys.lines.join('\n'))
  assert.deepEqual(journeyGaps(whole), [])

  const thrown = inspectChange(dir, 'c', { readJourneys: () => { throw new Error('boom') } })
  assert.deepEqual(journeyGaps(thrown), thrown.journeys.lines)
  assert.equal(journeyGaps(thrown).length, 1)
  assert.ok(journeyGaps(thrown)[0].startsWith('JOURNEYS NOT CHECKED:'))

  // A cited capability whose spec is a directory: the touched line stays out,
  // the unread line is carried.
  rmSync(join(dir, 'openspec', 'specs', 'loyalty', 'spec.md'))
  mkdirSync(join(dir, 'openspec', 'specs', 'loyalty', 'spec.md'))
  const partial = inspectChange(dir, 'c')
  assert.ok(partial.journeys.lines.some(l => l.startsWith('JOURNEY TOUCHED:')), partial.journeys.lines.join('\n'))
  assert.equal(journeyGaps(partial).length, 1)
  assert.ok(journeyGaps(partial)[0].startsWith('JOURNEY UNREAD:'))
  assert.ok(journeyGaps(partial)[0].includes('openspec/specs/loyalty/spec.md'))

  for (const nothing of [null, undefined, {}, { journeys: {} }, { journeys: { lines: 'JOURNEY UNREAD: x' } }]) assert.deepEqual(journeyGaps(nothing), [])
})

test('journeys: a ready change turns not ready, with no edit of its own, once a journey citing what it removes is living', () => {
  // `c` removes a requirement no living journey cites; `other` adds the journey
  // that cites it. While both are active that journey is not in force (D32), so
  // `c` is ready. Archiving `other` puts its journey in the living specs, and
  // `c` now leaves that cite dangling (PR #52 blast radius, B1).
  const late = journey('Journey — a late flow', [{ text: 'Watches a cart expire.', cites: ['orders › A cart SHALL expire'] }])
  const dir = jproject({
    living: { orders: ORDERS, loyalty: LOYALTY },
    changes: {
      c: { specs: { orders: deltaOf({ removed: ['A cart SHALL expire'] }) } },
      other: { specs: { journeys: deltaOf({ added: [{ block: late }] }) } }
    }
  })
  const before = inspectChange(dir, 'c')
  assert.equal(before.ready, true)
  assert.deepEqual(problemsOf(before), [])
  assert.deepEqual(before.journeys.lines, [])

  // What `openspec archive other` leaves on disk for the check to read.
  mkdirSync(join(dir, 'openspec', 'specs', 'journeys'), { recursive: true })
  writeFileSync(join(dir, 'openspec', 'specs', 'journeys', 'spec.md'), late)
  rmSync(join(dir, 'openspec', 'changes', 'other'), { recursive: true })

  const after = inspectChange(dir, 'c')
  assert.equal(after.ready, false)
  assert.equal(problemsOf(after).length, 1)
  assert.match(problemsOf(after)[0], /^journey cite orphaned:/)
  for (const token of ['Journey — a late flow', 'A cart SHALL expire', 'openspec/specs/journeys/spec.md:']) {
    assert.ok(problemsOf(after)[0].includes(token), `${token} in ${problemsOf(after)[0]}`)
  }
})

test('journeys: a change whose own journey cites a requirement turns not ready once another change\'s removal of it is living', () => {
  // The mirror of the test above: `c` writes the journey and `other` removes
  // the requirement. `other`'s removal is not read while it is active; once
  // archived, the heading is gone and the cite in the journey `c` writes is broken.
  const mine = journey('Journey — mine', [{ text: 'Watches a cart expire.', cites: ['orders › A cart SHALL expire'] }])
  const dir = jproject({
    living: { orders: ORDERS },
    changes: {
      c: { specs: { journeys: deltaOf({ added: [{ block: mine }] }) } },
      other: { specs: { orders: deltaOf({ removed: ['A cart SHALL expire'] }) } }
    }
  })
  const before = inspectChange(dir, 'c')
  assert.equal(before.ready, true)
  assert.deepEqual(problemsOf(before), [])

  writeFileSync(join(dir, 'openspec', 'specs', 'orders', 'spec.md'), livingOf(['An order SHALL be placed with one item']))
  rmSync(join(dir, 'openspec', 'changes', 'other'), { recursive: true })

  const after = inspectChange(dir, 'c')
  assert.equal(after.ready, false)
  assert.equal(problemsOf(after).length, 1)
  assert.match(problemsOf(after)[0], /^journey cite broken:/)
  assert.ok(problemsOf(after)[0].includes('openspec/changes/c/specs/journeys/spec.md:'), problemsOf(after)[0])
})

test('journeys: an archived change read by its archive/<name> path, with no option, is not checked', () => {
  // `readLedger(root, 'archive/<dated>-x')` reaches `inspectChange` this way,
  // through `lib/merge-evidence.mjs`: the directory decides, not a flag (D27).
  const spec = { specs: { orders: deltaOf({ removed: ['An order SHALL be placed with one item'] }) } }
  const dir = jproject({ living: living2, archive: { '2026-01-01-c': spec } })
  const r = inspectChange(dir, 'archive/2026-01-01-c')
  assert.equal(r.exists, true)
  assert.equal(r.journeys.checked, false)
  assert.match(r.journeys.reason, /archived/)
  assert.deepEqual(r.journeys.lines, [])
  assert.deepEqual(problemsOf(r), [])
  assert.equal(r.ready, true)
  assert.deepEqual(journeyGaps(r), [])
})

test('journeys: readJourneySources reads nothing for a repository with no journeys and writes nothing', () => {
  const dir = jproject({ living: { orders: ORDERS }, changes: { c: { specs: { orders: deltaOf({ added: ['X SHALL y'] }) } } } })
  const src = readJourneySources(dir, { name: 'c', dir: join(dir, 'openspec', 'changes', 'c'), specFiles: ['orders/spec.md'] })
  assert.deepEqual(src, { journeys: [], specs: {}, others: [], unread: [], change: { name: 'c', deltas: [] } })
  assert.equal(readJourneySources(dir, null).change, null)
})

test('journeys: a symlinked directory that loops back to an ancestor is walked once, and a symlinked area is still read', () => {
  const dir = jproject({ living: living2, changes: { c: { specs: {} } } })
  const jdir = join(dir, 'openspec', 'specs', 'journeys')
  symlinkSync(jdir, join(jdir, 'loop'), 'dir')
  const shared = join(dir, 'shared-journeys')
  mkdirSync(shared, { recursive: true })
  writeFileSync(join(shared, 'spec.md'), journey('Journey — shared', [{ text: 'Earns.', cites: ['loyalty › A paid order SHALL earn one stamp'] }]))
  symlinkSync(shared, join(jdir, 'shared'), 'dir')
  const src = readJourneySources(dir, null)
  assert.deepEqual(src.unread, [])
  assert.deepEqual(src.journeys.map(j => j.capability), ['journeys', 'journeys/shared'])
  const r = inspectChange(dir, 'c')
  assert.equal(r.journeys.count, 2)
  assert.deepEqual(r.journeys.unread, [])
})
