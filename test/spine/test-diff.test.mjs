// The pure test-diff reader behind the `diff.tests` signal.
//
// Change `flag-weakened-tests-at-merge`, design §3 (the module: header paths, binary
// files, the marker tables, fixture paths). The tests are RED until `lib/test-diff.mjs`
// exists. The module is read with a dynamic import so a missing module fails each test
// by name rather than the whole file at link time.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const MODULE = join(ROOT, 'lib', 'test-diff.mjs')

const loaded = await import('../../lib/test-diff.mjs').catch(error => ({ missing: error }))

function mod() {
  assert.ok(!loaded.missing, `lib/test-diff.mjs must exist: ${loaded.missing && loaded.missing.message}`)
  return loaded
}

const OPTS = { maxListed: 50, lineChars: 160 }
const parse = (text, opts = OPTS) => mod().parseTestDiff(text, opts)
const markers = (line, table) => mod().markersIn(line, table)

function only(text, opts) {
  const out = parse(text, opts)
  assert.equal(out.files.length, 1, `one file expected: ${JSON.stringify(out.files.map(f => f.path))}`)
  return out.files[0]
}

const modified = (path, removed, added) =>
  [
    `diff --git a/${path} b/${path}`,
    'index 1111111..2222222 100644',
    `--- a/${path}`,
    `+++ b/${path}`,
    '@@ -1,2 +1,2 @@',
    ...removed.map(l => `-${l}`),
    ...added.map(l => `+${l}`)
  ].join('\n') + '\n'

test('a modified file reads its added and removed counts and lists the removed lines', () => {
  const f = only(modified('test/a.test.ts', ['expect(a).toBe(1)', 'expect(b).toBe(2)'], ['expect(a).toBe(3)']))
  assert.equal(f.path, 'test/a.test.ts')
  assert.equal(f.state, 'modified')
  assert.equal(f.from ?? null, null)
  assert.equal(f.added, 1)
  assert.equal(f.removed, 2)
  assert.equal(f.binary, false)
  assert.equal(f.unread ?? null, null)
  assert.deepEqual(f.removedLines, ['expect(a).toBe(1)', 'expect(b).toBe(2)'])
  assert.equal(f.ext, 'js')
})

test('a new file mode reads added and its markers are not read', () => {
  const text = [
    'diff --git a/test/new.test.ts b/test/new.test.ts',
    'new file mode 100644',
    'index 0000000..3333333',
    '--- /dev/null',
    '+++ b/test/new.test.ts',
    '@@ -0,0 +1,2 @@',
    "+it.skip('later', () => {})",
    '+expect(1).toBe(1)'
  ].join('\n') + '\n'
  const f = only(text)
  assert.equal(f.state, 'added')
  assert.equal(f.path, 'test/new.test.ts')
  assert.equal(f.added, 2)
  assert.equal(f.removed, 0)
  assert.deepEqual(f.markers, [])
})

test('a deleted file mode reads deleted, with /dev/null as no side', () => {
  const text = [
    'diff --git a/test/gone.test.ts b/test/gone.test.ts',
    'deleted file mode 100644',
    'index 4444444..0000000',
    '--- a/test/gone.test.ts',
    '+++ /dev/null',
    '@@ -1,2 +0,0 @@',
    '-one',
    '-two'
  ].join('\n') + '\n'
  const f = only(text)
  assert.equal(f.state, 'deleted')
  assert.equal(f.path, 'test/gone.test.ts')
  assert.equal(f.removed, 2)
  assert.equal(f.added, 0)
})

test('a pure rename reads renamed with from and no counts', () => {
  const text = [
    'diff --git a/test/old.test.ts b/test/new.test.ts',
    'similarity index 100%',
    'rename from test/old.test.ts',
    'rename to test/new.test.ts'
  ].join('\n') + '\n'
  const f = only(text)
  assert.equal(f.state, 'renamed')
  assert.equal(f.from, 'test/old.test.ts')
  assert.equal(f.path, 'test/new.test.ts')
  assert.equal(f.added, 0)
  assert.equal(f.removed, 0)
})

test('a rename with edits reads its counts', () => {
  const text = [
    'diff --git a/test/old.test.ts b/test/new.test.ts',
    'similarity index 80%',
    'rename from test/old.test.ts',
    'rename to test/new.test.ts',
    'index 5555555..6666666 100644',
    '--- a/test/old.test.ts',
    '+++ b/test/new.test.ts',
    '@@ -3 +3 @@',
    '-old line',
    '+new line',
    '+another'
  ].join('\n') + '\n'
  const f = only(text)
  assert.equal(f.state, 'renamed')
  assert.equal(f.from, 'test/old.test.ts')
  assert.equal(f.path, 'test/new.test.ts')
  assert.equal(f.removed, 1)
  assert.equal(f.added, 2)
})

test('a binary file reads binary with no line counts', () => {
  const text = [
    'diff --git a/test/shot.test.png b/test/shot.test.png',
    'index 7777777..8888888 100644',
    'Binary files a/test/shot.test.png and b/test/shot.test.png differ'
  ].join('\n') + '\n'
  const f = only(text)
  assert.equal(f.binary, true)
  assert.equal(f.path, 'test/shot.test.png')
  assert.equal(f.added, 0)
  assert.equal(f.removed, 0)
})

test('a C-quoted header path is unquoted', () => {
  const text = [
    'diff --git "a/test/a\\tb.test.ts" "b/test/a\\tb.test.ts"',
    'index 1111111..2222222 100644',
    '--- "a/test/a\\tb.test.ts"',
    '+++ "b/test/a\\tb.test.ts"',
    '@@ -1 +1 @@',
    '-x',
    '+y'
  ].join('\n') + '\n'
  assert.equal(only(text).path, 'test/a\tb.test.ts')
})

test('a C-quoted rename path is unquoted', () => {
  const text = [
    'diff --git "a/test/a\\"q.test.ts" b/test/b.test.ts',
    'similarity index 100%',
    'rename from "test/a\\"q.test.ts"',
    'rename to test/b.test.ts'
  ].join('\n') + '\n'
  const f = only(text)
  assert.equal(f.from, 'test/a"q.test.ts')
  assert.equal(f.path, 'test/b.test.ts')
})

test('a path with a space is read whole from --- and +++ with the trailing tab dropped', () => {
  const text = [
    'diff --git a/t/my case.test.ts b/t/my case.test.ts',
    'index 1111111..2222222 100644',
    '--- a/t/my case.test.ts\t',
    '+++ b/t/my case.test.ts\t',
    '@@ -1 +1 @@',
    '-x',
    '+y'
  ].join('\n') + '\n'
  assert.equal(only(text).path, 't/my case.test.ts')
})

test('a path with a space is read whole from rename from and rename to', () => {
  const text = [
    'diff --git a/t/my old.test.ts b/t/my new.test.ts',
    'similarity index 100%',
    'rename from t/my old.test.ts',
    'rename to t/my new.test.ts'
  ].join('\n') + '\n'
  const f = only(text)
  assert.equal(f.from, 't/my old.test.ts')
  assert.equal(f.path, 't/my new.test.ts')
})

test('a binary file with a space is read from the symmetric diff --git split', () => {
  const text = [
    'diff --git a/t/my shot.test.png b/t/my shot.test.png',
    'index 7777777..8888888 100644',
    'Binary files a/t/my shot.test.png and b/t/my shot.test.png differ'
  ].join('\n') + '\n'
  const f = only(text)
  assert.equal(f.path, 't/my shot.test.png')
  assert.equal(f.binary, true)
})

test('a section whose paths no form yields makes that file unread and is not skipped', () => {
  const text = [
    'diff --git a/t/odd one.test.ts b/t/other two.test.ts',
    'old mode 100644',
    'new mode 100755',
    modified('test/b.test.ts', ['x'], ['y']).trimEnd()
  ].join('\n') + '\n'
  const out = parse(text)
  assert.equal(out.files.length, 2)
  const unread = out.files.filter(f => f.unread)
  assert.equal(unread.length, 1)
  assert.ok(typeof unread[0].unread === 'string' && unread[0].unread.length > 0)
  assert.ok(out.files.some(f => f.path === 'test/b.test.ts'))
})

test('removed lines are listed in path order up to maxListed across files and the rest are unlisted', () => {
  const a = modified('test/a.test.ts', ['a1', 'a2', 'a3'], [])
  const b = modified('test/b.test.ts', ['b1', 'b2', 'b3'], [])
  const out = parse(a + b, { maxListed: 4, lineChars: 160 })
  const [fa, fb] = out.files
  assert.deepEqual(fa.removedLines, ['a1', 'a2', 'a3'])
  assert.deepEqual(fb.removedLines, ['b1'])
  assert.equal(fa.removed, 3)
  assert.equal(fb.removed, 3, 'counts stay whole')
  assert.equal(out.listed, 4)
  assert.equal(out.unlisted, 2)
})

test('a listed removed line is cut at lineChars', () => {
  const long = 'x'.repeat(40)
  const f = only(modified('test/a.test.ts', [long], []), { maxListed: 5, lineChars: 10 })
  assert.equal(f.removedLines.length, 1)
  assert.ok(f.removedLines[0].length <= 10 + 3, `cut: ${f.removedLines[0]}`)
  assert.ok(f.removedLines[0].length < long.length)
  assert.equal(f.removed, 1)
})

test('an added line that holds a marker is recorded on a modified file', () => {
  const f = only(modified('test/a.test.ts', ["it('x', () => {})"], ["it.skip('x', () => {})"]))
  assert.equal(f.markers.length, 1)
  assert.ok(f.markers[0].marker)
  assert.ok(f.markers[0].text.includes('it.skip'))
  assert.equal(f.markerTable, 'js')
})

test('a python file reads the py marker table and a ruby file reads none', () => {
  const py = only(modified('tests/test_a.py', ['    assert a'], ['@pytest.mark.skip', '    assert a']))
  assert.equal(py.markerTable, 'py')
  assert.equal(py.ext, 'py')
  assert.equal(py.markers.length, 1)
  const rb = only(modified('spec/a_spec.rb', ['  expect(a)'], ["  skip 'later'"]))
  assert.equal(rb.markerTable, null)
  assert.deepEqual(rb.markers, [])
})

test('markersIn reads the js table positives', () => {
  const cases = [
    "it.skip('a', () => {})",
    "describe.only('a', () => {})",
    "test.describe.skip('a', () => {})",
    "test.fixme('a', () => {})",
    "it.todo('a')",
    "xit('a', () => {})",
    "xdescribe('a', () => {})",
    "t.skip('a')",
    "test('reads', { skip: notRoot }, () => {",
    "it('x', { todo: true })"
  ]
  for (const line of cases) assert.ok(markers(line, 'js').length > 0, `should mark: ${line}`)
})

test('markersIn reads the js table negatives', () => {
  for (const line of ['const closed = spendClose({ skip: [2] })', 'const skip = 1', "expect(a).toBe('skip')"]) {
    assert.deepEqual(markers(line, 'js'), [], `should not mark: ${line}`)
  }
})

test('markersIn reads the py table forms', () => {
  const cases = [
    '@pytest.mark.skip',
    "@pytest.mark.skipif(sys.platform == 'win32')",
    '@pytest.mark.xfail',
    "pytest.skip('later')",
    "pytest.xfail('later')",
    "@unittest.skip('later')",
    '@unittest.skipIf(cond, "x")',
    '@unittest.skipUnless(cond, "x")',
    '@unittest.expectedFailure',
    "self.skipTest('later')"
  ]
  for (const line of cases) assert.ok(markers(line, 'py').length > 0, `should mark: ${line}`)
  assert.deepEqual(markers('skip = True', 'py'), [])
})

test('an extension with no table reads no marker', () => {
  assert.deepEqual(markers("it.skip('a')", null), [])
  assert.equal(mod().MARKER_TABLE.rb, undefined)
  assert.ok(mod().MARKER_TABLE.js)
  assert.ok(mod().MARKER_TABLE.py)
})

test('isFixturePath reads fixture, mock and snapshot paths', () => {
  const is = p => mod().isFixturePath(p)
  assert.equal(is('test/fixtures/a.json'), true)
  assert.equal(is('src/__mocks__/x.ts'), true)
  assert.equal(is('src/__tests__/__snapshots__/a.test.ts.snap'), true)
  assert.equal(is('test/a.test.mjs.snapshot'), true)
  assert.equal(is('test/a.snap'), true)
  assert.equal(is('test/a.test.ts'), false)
  assert.equal(is('test/fixturesque/a.test.ts'), false)
})

test('the module’s source holds no import and no require', () => {
  assert.ok(existsSync(MODULE), 'lib/test-diff.mjs must exist')
  const source = readFileSync(MODULE, 'utf8')
  assert.doesNotMatch(source, /^\s*import\s/m)
  assert.doesNotMatch(source, /\bimport\s*\(/)
  assert.doesNotMatch(source, /\brequire\s*\(/)
})
