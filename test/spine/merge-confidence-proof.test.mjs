// The informational signal `verify.proof` (change settle-tester-proof, task 1.12).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { assessMergeConfidence, combineSignals, formatMergeConfidenceMarkdown } from '../../lib/merge-confidence.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = join(ROOT, 'cli', 'interlock')
const DIR = mkdtempSync(join(tmpdir(), 'interlock-proof-signal-'))
after(() => rmSync(DIR, { recursive: true, force: true }))

const HEAD = '1234567' + 'a'.repeat(33)
const OTHER = '7654321' + 'b'.repeat(33)
const URL = 'https://gitlab.example.com/o/app/-/merge_requests/7#note_991'
const CONFLICT = 'MERGE RESULT HAS CONFLICTS: 1 path(s): f.txt'

/** The all-green input moved to HEAD. Its pipeline moves too, or `ci.pipeline` reads it as another commit's. */
const green = () => {
  const input = JSON.parse(readFileSync(join(ROOT, 'test', 'fixtures', 'merge-confidence', 'all-observable-green.json'), 'utf8'))
  return { ...input, headSha: HEAD, pipeline: { ...input.pipeline, sha: HEAD } }
}

function manifest(over = {}) {
  return {
    schema: 'interlock.proof/1',
    pr: { url: URL.split('#')[0] },
    head: HEAD,
    gateState: 'green',
    tcs: [{ id: 'TC-01', state: 'captured' }, { id: 'TC-02', state: 'captured' }],
    findings: [],
    owed: [{ before: 'merging', what: 'open the deck', source: 'session' }],
    comment: { url: URL, id: 991, bodyMatches: true },
    ...over
  }
}

const halt = (over = {}) => ({
  schema: 'interlock.proof-halt/1',
  at: '2026-12-30T00:00:00.000Z',
  head: HEAD,
  by: 'merge-tree',
  line: CONFLICT,
  ...over
})

const signalOf = result => {
  const found = result.signals.find(s => s.id === 'verify.proof')
  assert.ok(found, 'the output carries no verify.proof entry')
  return found
}
const assess = proof => assessMergeConfidence(proof === undefined ? green() : { ...green(), proof })
const said = entry => [entry.reason, ...(entry.evidence || [])].join('\n')

/** The signal's reading, after checking it has no band and moved neither verdict nor score. */
function reading(proof) {
  const result = assess(proof)
  const entry = signalOf(result)
  assert.equal(entry.band, null)
  const bare = assess()
  assert.equal(result.verdict, bare.verdict)
  assert.equal(result.score, bare.score)
  return entry
}

test('proof signal: Edge case — a clean input with no proof still reads MERGE', () => {
  const result = assess()
  const entry = signalOf(result)
  assert.equal(result.signals.at(-1).id, 'verify.proof')
  assert.equal(result.signals.at(-2).id, 'run.evidence')
  assert.equal(entry.band, null)
  assert.ok(entry.evidence.length > 0)
  const before = combineSignals(result.signals.filter(s => s.id !== 'verify.proof'))
  assert.equal(result.verdict, 'MERGE')
  assert.equal(result.verdict, before.verdict)
  assert.equal(result.score, before.score)
})

test('proof signal: Edge case — no proof was made', () => {
  assert.match(reading(undefined).reason, /no proof was made/i)
})

test('proof signal: Happy path — a posted proof for this head', () => {
  const { reason } = reading(manifest())
  assert.match(reason, /\b2 of 2\b|\btwo of two\b/i)
  assert.match(reason, /green/)
  assert.match(reason, /\b(1|one) check|owed[^;,.\d]*\b1\b/i)
  assert.match(reason, /person/)
  assert.ok(reason.includes(URL), reason)
})

test('proof signal: a proof that was not posted says so', () => {
  assert.match(reading(manifest({ comment: null })).reason, /not posted/i)
})

test('proof signal: Failure — a proof with a blocker and a red gate', () => {
  const { reason } = reading(manifest({ gateState: 'red', findings: [{ id: 'B1', severity: 'blocker', where: 'x', what: 'y', evidence: 'z' }] }))
  assert.match(reason, /blocker/i)
  assert.match(reason, /\bred\b/)
})

test('proof signal: Edge case — a posted body that differs', () => {
  const { reason } = reading(manifest({ comment: { url: URL, id: 991, bodyMatches: false } }))
  assert.ok(reason.includes(URL), reason)
  assert.match(reason, /not the rendered|differs/i)
})

test('proof signal: Failure — a head that does not merge cleanly', () => {
  const { reason } = reading(halt())
  assert.match(reason, /halted/i)
  assert.ok(reason.includes('merge-tree') && reason.includes(CONFLICT), reason)
  assert.doesNotMatch(reason, /no proof was made/i)
})

test('proof signal: Failure — a manifest for another commit', () => {
  const entry = reading(manifest({ head: OTHER }))
  assert.match(entry.reason, /another commit/i)
  assert.ok(entry.reason.includes(HEAD.slice(0, 7)) && entry.reason.includes(OTHER.slice(0, 7)), entry.reason)
  assert.doesNotMatch(said(entry), /captured|green|owed|note_991/i)
})

test('proof signal: a halt record for another commit carries nothing', () => {
  const entry = reading(halt({ head: OTHER }))
  assert.match(entry.reason, /another commit/i)
  assert.ok(entry.reason.includes(HEAD.slice(0, 7)) && entry.reason.includes(OTHER.slice(0, 7)), entry.reason)
  assert.doesNotMatch(said(entry), /CONFLICTS|f\.txt/)
})

test('proof signal: Failure — a file with another schema', () => {
  const entry = reading(manifest({ schema: 'interlock.something/9' }))
  assert.match(entry.reason, /not read/i)
  assert.ok(entry.reason.includes('interlock.something/9'), entry.reason)
  assert.doesNotMatch(said(entry), /captured|green|owed|note_991/i)
})

function git(root, ...args) {
  const r = spawnSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' }
  })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

function repo(name) {
  const root = join(DIR, name)
  mkdirSync(root, { recursive: true })
  git(root, 'init', '-q', '-b', 'target')
  writeFileSync(join(root, 'a.txt'), 'one\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'base')
  git(root, 'checkout', '-q', '-b', 'feature')
  writeFileSync(join(root, 'b.txt'), 'two\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'head')
  return { root, head: git(root, 'rev-parse', 'HEAD') }
}

const run = (root, file) =>
  spawnSync(process.execPath, [BIN, 'merge-confidence', '--root', root, '--base', 'target', '--proof', file, '--json'], { cwd: root, encoding: 'utf8' })

test('proof signal: the binary reads --proof into the signal', () => {
  const { root, head } = repo('binary')
  const file = join(DIR, 'binary-proof.json')
  writeFileSync(file, JSON.stringify(manifest({ head })))
  const r = run(root, file)
  assert.doesNotMatch(r.stderr, /unknown flag/)
  const { reason } = signalOf(JSON.parse(r.stdout))
  assert.match(reason, /\b2 of 2\b|\btwo of two\b/i)
  assert.ok(reason.includes(URL), reason)
})

test('proof signal: Edge case — a file that is not JSON ends the command', () => {
  const { root } = repo('not-json')
  const file = join(DIR, 'broken.json')
  writeFileSync(file, 'not json {')
  const r = run(root, file)
  assert.equal(r.status, 1)
  assert.doesNotMatch(r.stderr, /unknown flag/)
  assert.ok(r.stderr.trim())
  assert.equal(r.stdout, '')
})

test('proof signal: the schema ids it reads are the ones the proof modules write', async () => {
  const { PROOF_SCHEMA, HALT_SCHEMA } = await import('../../lib/proof-manifest.mjs')
  assert.match(reading(manifest({ schema: PROOF_SCHEMA })).reason, /captured/i)
  assert.match(reading(halt({ schema: HALT_SCHEMA })).reason, /halted/i)
})

test('proof signal: Edge case — a linked pull request that was not tested', () => {
  const entry = reading(manifest({ linked: [{ state: 'tested' }, { state: 'not tested', reason: 'no clone' }] }))
  assert.match(entry.reason, /gate on the merge result: green; 1 linked pull request\(s\) not tested; /)
  assert.doesNotMatch(reading(manifest({ linked: [{ state: 'tested', gated: true }] })).reason, /linked/)
  assert.match(reading(manifest({ linked: [{ state: 'tested', gated: false }] })).reason, /1 linked pull request\(s\) not tested; /, 'merged, and nothing ran in it')
})

test('proof signal: the block gives the whole address and a body that differs, whatever it cuts', () => {
  const url = 'https://gitlab.example.com/platform/design-system/-/merge_requests/342#note_2734567890'
  const linked = [{ state: 'not tested' }]
  const row = comment => formatMergeConfidenceMarkdown(assess(manifest({ pr: { url: url.split('#')[0] }, linked, comment })), { head: HEAD, base: { ref: 'origin/main', sha: null }, excluded: [] }).split('\n').find(l => l.includes('verify.proof'))
  const differs = row({ url, id: 2734567890, bodyMatches: false })
  assert.ok(differs.includes('…'), 'the reason is not cut, so this shows nothing')
  assert.ok(differs.includes(url) && differs.includes('the posted proof comment is not the rendered one'), differs)
  assert.ok(!row({ url, id: 2734567890, bodyMatches: true }).includes('is not the rendered one'))
  assert.match(row(null), /no proof comment was posted/)
})

test('proof signal: an address that is not on the pull request is not given as the comment', () => {
  for (const url of ['https://gitlab.example.com/o/other/-/merge_requests/7#note_991', `${URL}#more`, URL.split('#')[0], 'https://example.com/x']) {
    const { reason, evidence } = reading(manifest({ comment: { url, id: 991, bodyMatches: true } }))
    assert.match(reason, /was posted, and its recorded address is not on this pull request/, url)
    assert.ok(![reason, ...evidence].join('\n').includes(url), url)
  }
})
