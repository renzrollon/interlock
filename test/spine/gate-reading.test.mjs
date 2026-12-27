// `readArtifactGate(root, change)`: the one reading of a change's newest
// artifact-gate findings file, shared by the checkpoint card and the batch
// (spec/batch-run, design section 8, D24).
//
// The reading is `{ file, reading, reason, counts, malformed, blockerFiles }`:
//   file         repo-relative path of the newest findings file, or null
//   reading      'none' | 'not read' | 'no findings list' | 'passed' | 'blocked'
//   reason       why a reading is 'not read' (the error's message, or its code for
//                a metrics directory that cannot be listed); null otherwise
//   counts       { blocker, warning, suggestion } for a verdict, else null
//   malformed    how many findings the gate refused to interpret (a number)
//   blockerFiles the canonical `file` of every blocker and malformed finding
//                (`canonicalizePath`), null for one with no file or no usable one
//
// Every test builds its fixture repository in a temporary directory outside this
// repository.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { readArtifactGate } from '../../lib/gate-reading.mjs'
import { LIMITS } from '../../lib/limits.mjs'

const IS_ROOT = typeof process.getuid === 'function' && process.getuid() === 0

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'interlock-gate-reading-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

let n = 0
/** A repository root with an empty `.claude/metrics/`. */
function root() {
  const dir = mkdtempSync(join(tmp, `root${n++}-`))
  mkdirSync(join(dir, '.claude', 'metrics'), { recursive: true })
  return dir
}

const metrics = (dir, name, stamp) => join(dir, '.claude', 'metrics', `review-artifacts-${name}-${stamp}.json`)
const rel = (name, stamp) => `.claude/metrics/review-artifacts-${name}-${stamp}.json`

const finding = o => ({ description: 'd', ...o })
/** A cited artifact blocker: `line` is what keeps it from being malformed. */
const blocker = (file, title) => finding({ severity: 'blocker', file, line: 3, title })
const record = findings => JSON.stringify({ dimension: 'artifacts', findings })

/** Compare a list that has nulls in it without caring about order. */
const sorted = list => [...list].sort((a, b) => String(a).localeCompare(String(b)))

test('no findings file reads none, with nothing in any other field', () => {
  const dir = root()
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.reading, 'none')
  assert.equal(r.file, null)
  assert.equal(r.counts, null)
  assert.equal(r.malformed, 0)
  assert.deepEqual(r.blockerFiles, [])
})

test('no .claude/metrics directory at all is still none, not an unread reading', () => {
  const dir = mkdtempSync(join(tmp, `bare${n++}-`))
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.reading, 'none')
  assert.equal(r.file, null)
})

test('a findings file that is not JSON reads "not read", names the file and carries a reason', () => {
  const dir = root()
  writeFileSync(metrics(dir, 'alpha', '20261201-100000'), 'this is {not json')
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.reading, 'not read')
  assert.equal(r.file, rel('alpha', '20261201-100000'))
  assert.equal(typeof r.reason, 'string')
  assert.ok(r.reason.length > 0)
  assert.equal(r.counts, null)
  assert.deepEqual(r.blockerFiles, [])
})

test('a JSON file with no findings list reads "no findings list", never zero findings', () => {
  const dir = root()
  writeFileSync(metrics(dir, 'alpha', '20261201-100000'), JSON.stringify({ note: 'nothing here' }))
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.reading, 'no findings list')
  assert.equal(r.file, rel('alpha', '20261201-100000'))
  assert.equal(r.counts, null)
})

test('an empty findings list is a statement that nothing was found: passed, with zero counts', () => {
  const dir = root()
  writeFileSync(metrics(dir, 'alpha', '20261201-100000'), record([]))
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.reading, 'passed')
  assert.deepEqual(r.counts, { blocker: 0, warning: 0, suggestion: 0 })
  assert.equal(r.malformed, 0)
  assert.deepEqual(r.blockerFiles, [])
})

test('a passing file reads passed with its counts and no blocker file', () => {
  const dir = root()
  writeFileSync(
    metrics(dir, 'alpha', '20261201-100000'),
    record([
      finding({ severity: 'warning', file: 'openspec/changes/alpha/design.md', title: 'w1' }),
      finding({ severity: 'warning', file: 'openspec/changes/alpha/tasks.md', title: 'w2' }),
      finding({ severity: 'suggestion', file: 'openspec/changes/alpha/tasks.md', title: 's1' })
    ])
  )
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.reading, 'passed')
  assert.deepEqual(r.counts, { blocker: 0, warning: 2, suggestion: 1 })
  assert.equal(r.malformed, 0)
  assert.deepEqual(r.blockerFiles, [])
})

test('a blocked file reads blocked with its counts, and blockerFiles holds the canonical file of each blocker', () => {
  const dir = root()
  writeFileSync(
    metrics(dir, 'alpha', '20261201-100000'),
    record([
      // `./` and a doubled separator canonicalise away.
      blocker('./openspec/changes/alpha/tasks.md', 'b1'),
      blocker('openspec/changes//alpha/design.md', 'b2'),
      finding({ severity: 'warning', file: 'openspec/changes/alpha/design.md', title: 'w1' })
    ])
  )
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.reading, 'blocked')
  assert.deepEqual(r.counts, { blocker: 2, warning: 1, suggestion: 0 })
  assert.equal(r.malformed, 0)
  assert.deepEqual(sorted(r.blockerFiles), ['openspec/changes/alpha/design.md', 'openspec/changes/alpha/tasks.md'])
})

test('blockerFiles holds null for a blocker with no file, and a malformed finding counts as a blocker', () => {
  const dir = root()
  writeFileSync(
    metrics(dir, 'alpha', '20261201-100000'),
    record([
      blocker('openspec/changes/alpha/tasks.md', 'b1'),
      // No `file` at all.
      finding({ severity: 'blocker', line: 3, title: 'b2' }),
      // A severity the gate cannot read is malformed, and it blocks.
      finding({ severity: 'banana', file: 'openspec/changes/alpha/proposal.md', title: 'm1' }),
      // An artifact blocker with no line and no passage is malformed too.
      finding({ severity: 'blocker', file: 'openspec/changes/alpha/specs/x/spec.md', title: 'm2' })
    ])
  )
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.reading, 'blocked')
  assert.deepEqual(r.counts, { blocker: 2, warning: 0, suggestion: 0 })
  assert.equal(r.malformed, 2)
  assert.deepEqual(
    sorted(r.blockerFiles),
    sorted([
      'openspec/changes/alpha/tasks.md',
      null,
      'openspec/changes/alpha/proposal.md',
      'openspec/changes/alpha/specs/x/spec.md'
    ])
  )
})

test('a gate blocked only by a malformed finding still reads blocked', () => {
  const dir = root()
  writeFileSync(
    metrics(dir, 'alpha', '20261201-100000'),
    record([finding({ severity: 'banana', file: 'openspec/changes/alpha/design.md', title: 'm1' })])
  )
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.reading, 'blocked')
  assert.equal(r.counts.blocker, 0)
  assert.equal(r.malformed, 1)
  assert.deepEqual(r.blockerFiles, ['openspec/changes/alpha/design.md'])
})

test('the newest findings file is the one read, and its path is repo-relative', () => {
  const dir = root()
  writeFileSync(metrics(dir, 'alpha', '20261105-090000'), record([blocker('openspec/changes/alpha/design.md', 'old')]))
  writeFileSync(metrics(dir, 'alpha', '20261106-101500'), record([]))
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.file, rel('alpha', '20261106-101500'))
  assert.equal(r.reading, 'passed')
})

test('a longer change name that merely starts with this one is not matched', () => {
  const dir = root()
  writeFileSync(metrics(dir, 'alpha-more', '20261107-120000'), record([blocker('openspec/changes/alpha-more/design.md', 'x')]))
  assert.equal(readArtifactGate(dir, 'alpha').reading, 'none')
  assert.equal(readArtifactGate(dir, 'alpha').file, null)

  writeFileSync(metrics(dir, 'alpha', '20261101-080000'), record([]))
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.file, rel('alpha', '20261101-080000'))
  assert.equal(r.reading, 'passed')
  // The other direction: the longer name reads its own file.
  assert.equal(readArtifactGate(dir, 'alpha-more').file, rel('alpha-more', '20261107-120000'))
})

test('a file whose name merely contains the change name, or has no stamp, is not matched', () => {
  const dir = root()
  writeFileSync(join(dir, '.claude', 'metrics', 'review-artifacts-alpha.json'), record([]))
  writeFileSync(join(dir, '.claude', 'metrics', 'review-code-alpha-20261101-080000.json'), record([]))
  writeFileSync(join(dir, '.claude', 'metrics', 'x-review-artifacts-alpha-20261101-080000.json'), record([]))
  assert.equal(readArtifactGate(dir, 'alpha').reading, 'none')
})

test('a metrics directory that exists and cannot be listed reads "not read" with the error code, never as no file', {
  skip: IS_ROOT ? 'root ignores mode bits' : false
}, () => {
  const dir = root()
  const metricsDir = join(dir, '.claude', 'metrics')
  writeFileSync(metrics(dir, 'alpha', '20261101-080000'), record([]))
  chmodSync(metricsDir, 0o000)
  try {
    const r = readArtifactGate(dir, 'alpha')
    assert.equal(r.reading, 'not read')
    assert.equal(r.reason, 'EACCES')
    assert.equal(r.counts, null)
    assert.deepEqual(r.blockerFiles, [])
  } finally {
    chmodSync(metricsDir, 0o755)
  }
})

test('readArtifactGate writes nothing and never throws on a root that does not exist', () => {
  const missing = join(tmp, `nothing-${n++}`)
  const r = readArtifactGate(missing, 'alpha')
  assert.equal(r.reading, 'none')
})

// --- PR #50 review (M1) and blast radius (B2) ----------------------------------

test('M1: a .claude that cannot be searched reads "not read", never as no findings file', {
  skip: IS_ROOT ? 'root ignores mode bits' : false
}, () => {
  const dir = root()
  writeFileSync(metrics(dir, 'alpha', '20261101-080000'), record([]))
  assert.equal(readArtifactGate(dir, 'alpha').reading, 'passed')
  const claude = join(dir, '.claude')
  chmodSync(claude, 0o000)
  try {
    const r = readArtifactGate(dir, 'alpha')
    assert.equal(r.reading, 'not read')
    assert.equal(r.reason, 'EACCES')
    assert.equal(r.file, null)
  } finally {
    chmodSync(claude, 0o755)
  }
})

test('M1: a metrics path that is not a directory reads "not read", and only an absent one reads none', () => {
  const dir = mkdtempSync(join(tmp, `root${n++}-`))
  mkdirSync(join(dir, '.claude'))
  writeFileSync(join(dir, '.claude', 'metrics'), 'a file where the directory should be\n')
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.reading, 'not read')
  assert.equal(r.reason, 'ENOTDIR')
})

test('B2: a findings file that links out of the repository is not followed: it reads "not read" with a fixed reason', () => {
  const dir = root()
  const outside = join(tmp, `outside-${n++}.json`)
  writeFileSync(outside, record([]))
  symlinkSync(outside, metrics(dir, 'alpha', '20261101-080000'))
  const r = readArtifactGate(dir, 'alpha')
  assert.equal(r.file, rel('alpha', '20261101-080000'))
  assert.equal(r.reading, 'not read')
  assert.match(r.reason, /outside the repository root/)
  // A link that stays inside the repository is read.
  const inside = root()
  writeFileSync(join(inside, 'kept.json'), record([blocker('openspec/changes/alpha/design.md', 'b')]))
  symlinkSync(join(inside, 'kept.json'), metrics(inside, 'alpha', '20261101-080000'))
  assert.equal(readArtifactGate(inside, 'alpha').reading, 'blocked')
})

// --- `listed` (change `read-the-checkpoint-from-a-phone`, spec `checkpoint-reading`) ---

test('listed holds the blockers, then the rejected findings, then the warnings, and no suggestion', () => {
  const dir = root()
  const long = 'word '.repeat(60).trim()
  writeFileSync(
    metrics(dir, 'alpha', '20261101-080000'),
    record([
      finding({ severity: 'warning', file: 'a.md', title: 'first\n  warning' }),
      finding({ severity: 'suggestion', file: 'a.md', title: 'a suggestion' }),
      finding({ severity: 'blocker', file: 'b.md', title: 'uncited, so rejected' }),
      blocker('z.md', 'a blocker'),
      finding({ severity: 'warning', title: long }),
      finding({ severity: 'warning', file: 'c.md' })
    ])
  )
  const r = readArtifactGate(dir, 'alpha')
  assert.deepEqual(
    r.listed.map(f => f.severity),
    ['blocker', 'malformed', 'warning', 'warning', 'warning']
  )
  assert.deepEqual(
    r.listed.slice(0, 4).map(f => f.title),
    ['a blocker', 'uncited, so rejected', 'first warning', null]
  )
  const cut = r.listed[4].title
  assert.ok(cut.endsWith('…') && cut.length <= LIMITS.closeChoiceCellChars, cut)
})

test('listed is an empty list in every state that has no counts', () => {
  const dir = root()
  assert.deepEqual(readArtifactGate(dir, 'alpha').listed, [])
  writeFileSync(metrics(dir, 'alpha', '20261101-080000'), '{ not json')
  assert.deepEqual(readArtifactGate(dir, 'alpha').listed, [])
  writeFileSync(metrics(dir, 'alpha', '20261101-090000'), '{}')
  assert.deepEqual(readArtifactGate(dir, 'alpha').listed, [])
})
