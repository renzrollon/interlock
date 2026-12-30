// The suite must not write into the corpora the suite measures.
//
// The guard itself is in scripts/root-isolation.mjs and runs around every
// `npm test` and `npm run test:full` (scripts/test.mjs). These cases drive it
// against a temp tree, with a planted test that writes where it must not.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CORPORA, difference, guardedRoots, snapshot } from '../../scripts/root-isolation.mjs'
import { runTier } from '../../scripts/test.mjs'

/** A tree with the given files, removed when the test ends. */
function tree(t, files) {
  const root = mkdtempSync(join(tmpdir(), 'interlock-root-isolation-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), text)
  }
  return root
}

const passing = body => `import { test } from 'node:test'\nimport * as fs from 'node:fs'\ntest('passes', () => { ${body} })\n`

/** One run of the real runner over a temp tree, with what it printed. */
function run(root, options = {}) {
  const lines = []
  const code = runTier({ root, tier: 'full', stdio: 'ignore', log: line => lines.push(line), ...options })
  return { code, out: lines.join('\n') }
}

test('a passing suite that creates, changes or removes a corpus file fails the run and is named', t => {
  for (const [what, body] of [
    ['created', "fs.writeFileSync('.claude/metrics/new.jsonl', 'x')"],
    ['changed', "fs.appendFileSync('.claude/ship/old.json', 'x')"],
    ['removed', "fs.rmSync('.claude/ship/old.json')"]
  ]) {
    const root = tree(t, { 'test/a.test.mjs': passing(body), '.claude/ship/old.json': '{}', '.claude/metrics/keep.jsonl': '' })
    const { code, out } = run(root)
    assert.equal(code, 1, `${what}: ${out}`)
    const file = join(root, '.claude', what === 'created' ? 'metrics' : 'ship', what === 'created' ? 'new.jsonl' : 'old.json')
    assert.match(out, /^ROOT ISOLATION: /m)
    assert.ok(out.includes(`${what} ${file}`), out)
    assert.ok(out.includes('`cwd`') && out.includes('`--root`'), 'the message must say how to fix the spawn site')
  }
})

test('both tiers are guarded, and a suite that writes elsewhere passes', t => {
  const stray = tree(t, { 'test/a.test.mjs': passing("fs.mkdirSync('.claude/handoff', { recursive: true }); fs.writeFileSync('.claude/handoff/x.md', '')") })
  assert.equal(run(stray, { tier: 'lean' }).code, 1)

  const clean = tree(t, { 'test/a.test.mjs': passing("fs.writeFileSync('elsewhere.txt', '')"), '.claude/ship/old.json': '{}' })
  const { code, out } = run(clean)
  assert.equal(code, 0, out)
  assert.doesNotMatch(out, /ROOT ISOLATION/)
})

test("corpora that cannot be listed are said, and the exit code stays the tests' own", t => {
  // The state home resolver never throws, so the unreadable part is the listing:
  // a corpus that is a file where a directory is expected.
  const root = tree(t, { 'test/a.test.mjs': passing(''), '.claude/ship': 'not a directory' })
  const { code, out } = run(root)
  assert.equal(code, 0, out)
  assert.match(out, /^ROOT ISOLATION NOT CHECKED: .*ENOTDIR/m)
})

test('the guard covers the four corpora of this checkout', () => {
  assert.deepEqual([...CORPORA].sort(), ['.claude/handoff', '.claude/learning', '.claude/metrics', '.claude/ship'])
  const repo = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')
  assert.equal(guardedRoots(repo)[0], repo)
})

test('a listing sees size and modification time, and two of the same tree do not differ', t => {
  const root = tree(t, { '.claude/ship/runs/a.jsonl': 'one\n' })
  const before = snapshot([root])
  assert.equal(before.size, 1)
  assert.deepEqual(difference(before, snapshot([root])), [])
  writeFileSync(join(root, '.claude/ship/runs/a.jsonl'), 'one\ntwo\n')
  assert.deepEqual(difference(before, snapshot([root])), [`changed ${join(root, '.claude/ship/runs/a.jsonl')}`])
})
