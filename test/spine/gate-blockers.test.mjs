// `gateBlockers(root, change, gate)`: the blockers of a change's artifact gate,
// listed by change name with the ledger row that answered each one
// (spec/gate-repair, design 1).
//
// Every test builds its fixture repository in a temporary directory outside this
// repository.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { buildSnapshot, readChangeFiles } from '../../lib/artifact-snapshot.mjs'
import { findingId } from '../../lib/findings.mjs'
import { gateBlockers } from '../../lib/gate-blockers.mjs'
import { readArtifactGate } from '../../lib/gate-reading.mjs'

const CHANGE = 'alpha'
const STAMP = '20270102-101500'
const NAME = `review-artifacts-${CHANGE}-${STAMP}.json`
const TASKS = `openspec/changes/${CHANGE}/tasks.md`

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'interlock-gate-blockers-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const finding = fields => ({
  dimension: 'artifacts',
  severity: 'blocker',
  file: TASKS,
  line: 14,
  title: 'The flag cannot repeat',
  description: 'The parser keeps the last one.',
  suggestion: 'Add the key to the repeatable set.',
  ...fields
})

const DESIGN = '# Design\n\n## Context\n\nD9 and D10 are recorded here.\n\n## Decisions\n\nNone yet.\n'

let n = 0
/** A root holding one change, and a findings file when `findings` is given. */
function root(findings) {
  const dir = mkdtempSync(join(tmp, `root${n++}-`))
  mkdirSync(join(dir, '.claude', 'metrics'), { recursive: true })
  const change = join(dir, 'openspec', 'changes', CHANGE)
  mkdirSync(change, { recursive: true })
  writeFileSync(join(change, 'proposal.md'), '# Proposal\n\nWhy.\n')
  writeFileSync(join(change, 'design.md'), DESIGN)
  writeFileSync(join(change, 'tasks.md'), '# Tasks\n\n- [ ] 1.1 Do it.\n')
  if (findings !== undefined) {
    const text = typeof findings === 'string' ? findings : JSON.stringify({ findings })
    writeFileSync(join(dir, '.claude', 'metrics', NAME), text)
  }
  return dir
}

const ledger = (dir, rows) =>
  writeFileSync(
    join(dir, 'openspec', 'changes', CHANGE, 'decisions.md'),
    `# Decisions — ${CHANGE}\n\n| id | question | class | resolution | evidence |\n|----|----|----|----|----|\n` +
      rows.map(([id, cls, resolution, evidence]) => `| ${id} | q | ${cls} | ${resolution} | ${evidence} |\n`).join('')
  )

const listing = dir => gateBlockers(dir, CHANGE, readArtifactGate(dir, CHANGE))
const text = fields => fields.lines.join('\n')

/** Every file under `dir`, so a listing that writes one is seen. */
const filesOf = dir => readdirSync(dir, { recursive: true }).map(String).sort()

test('Blockers, happy path — a blocked gate is listed in full', () => {
  const second = finding({ title: 'No Verify line', line: undefined, passage: 'Do it.', description: 'Nothing checks it.' })
  const warnings = ['w-one', 'w-two', 'w-three'].map(title => finding({ severity: 'warning', title }))
  const dir = root([finding(), second, ...warnings])
  const before = filesOf(dir)

  const fields = listing(dir)

  assert.equal(fields.gateReading, 'blocked')
  assert.deepEqual(fields.blockers.map(b => b.id), [findingId(finding()), findingId(second)])
  assert.equal(fields.undecided, 2)
  const out = text(fields)
  assert.match(out, /^gate: blocked · blocker 2 · warning 3 · suggestion 0 · malformed 0$/m)
  assert.ok(out.includes(`findings file: .claude/metrics/${NAME}`))
  assert.ok(out.includes(`1. ${findingId(finding())} · blocker · ${TASKS}:14 · unanswered`))
  for (const part of ['title: The flag cannot repeat', 'why: The parser keeps the last one.', 'proposed fix: Add the key', 'passage: Do it.']) {
    assert.ok(out.includes(part), `the listing lacks ${part}`)
  }
  assert.doesNotMatch(out, /w-one|w-two|w-three/)
  assert.deepEqual(filesOf(dir), before)
})

test('Blockers, edge case — a gate that passed, and a change with no gate, list none', () => {
  for (const [findings, reading] of [[[finding({ severity: 'warning' })], 'passed'], [undefined, 'none']]) {
    const fields = listing(root(findings))
    assert.equal(fields.gateReading, reading)
    assert.deepEqual(fields.blockers, [])
    assert.match(fields.lines[0], /^gate: /)
    assert.match(text(fields), /^nothing to repair: /m)
    assert.doesNotMatch(text(fields), /F-[0-9a-f]{8}/)
  }
})

test('Blockers, failure — a findings file that cannot be read is not an empty list', () => {
  const fields = listing(root('{ not json'))
  assert.equal(fields.gateReading, 'not read')
  assert.match(text(fields), /^blockers not known: .*was not read \(.+\)$/m)
  assert.doesNotMatch(text(fields), /nothing to repair/)
})

test('Blockers, edge case — a blocker with no proposed fix says so', () => {
  const fields = listing(root([finding({ suggestion: undefined })]))
  assert.equal(fields.blockers[0].suggestion, null)
  assert.match(text(fields), /proposed fix: none given/)
})

test('Blockers, edge case — a finding the gate rejected is listed as rejected', () => {
  const uncited = finding({ title: 'Cites nothing', line: undefined })
  const fields = listing(root([uncited, finding()]))
  assert.deepEqual(fields.blockers.map(b => [b.kind, b.title]), [['blocker', 'The flag cannot repeat'], ['rejected', 'Cites nothing']])
  assert.ok(text(fields).includes(`2. ${findingId(uncited)} · rejected by the gate · `))
})

test('Answered, happy path — a row that names the id and the file answers the blocker', () => {
  const dir = root([finding(), finding({ title: 'Another' })])
  ledger(dir, [['D9', 'agent_resolved', 'accept', `${findingId(finding())}; ${NAME}`]])
  const fields = listing(dir)
  assert.deepEqual(fields.blockers.map(b => b.decided), ['D9', null])
  assert.equal(fields.undecided, 1)
  assert.match(text(fields), /answered by D9/)
})

test('Answered, failure — a row written for an earlier findings file answers nothing', () => {
  const dir = root([finding()])
  ledger(dir, [['D9', 'agent_resolved', 'accept', `${findingId(finding())}; review-artifacts-${CHANGE}-20270101-090000.json`]])
  const fields = listing(dir)
  assert.equal(fields.blockers[0].decided, null)
  assert.equal(fields.undecided, 1)
})

test('Answered, failure — a row the ledger audit refuses answers nothing', () => {
  const second = finding({ title: 'Another' })
  const dir = root([finding(), second])
  ledger(dir, [
    ['D9', 'needs_human', 'accept', `${findingId(finding())}; ${NAME}`],
    // D77 stands nowhere in design.md.
    ['D77', 'agent_resolved', 'accept', `${findingId(second)}; ${NAME}`]
  ])
  assert.deepEqual(listing(dir).blockers.map(b => b.decided), [null, null])
})

test('Answered, edge case — two findings with one file and one title are one entry', () => {
  const fields = listing(root([finding(), finding({ line: 20 })]))
  assert.equal(fields.blockers.length, 1)
  assert.equal(fields.blockers[0].copies, 2)
  assert.match(text(fields), /· in the file 2 times$/m)
})

test("Answered, edge case — a person's reject is marked as one", () => {
  const second = finding({ title: 'Another' })
  const dir = root([finding(), second])
  ledger(dir, [
    ['D9', 'agent_resolved', 'reject: admin only', `human decision; ${findingId(finding())}; ${NAME}`],
    ['D10', 'agent_resolved', 'accept', `human decision; ${findingId(second)}; ${NAME}`]
  ])
  assert.deepEqual(listing(dir).blockers.map(b => b.rejectedBy), ['D9', null])
})

/** A blocked root whose snapshot is the change as it stands. */
function snapshotted() {
  const dir = root([finding()])
  const snapshots = join(dir, '.claude', 'metrics', 'snapshots')
  mkdirSync(snapshots)
  const files = readChangeFiles(join(dir, 'openspec', 'changes', CHANGE))
  writeFileSync(join(snapshots, NAME), JSON.stringify(buildSnapshot({ change: CHANGE, findings: NAME, files })))
  return dir
}

test('Changed, happy path — an untouched change reads as unchanged', () => {
  const fields = listing(snapshotted())
  assert.deepEqual(fields.changed, { compared: true, share: 0, files: [], reason: null })
  assert.match(text(fields), /^changed since that gate: nothing$/m)
})

test('Changed, edge case — an edit after the gate is stated as a share', () => {
  const dir = snapshotted()
  writeFileSync(join(dir, 'openspec', 'changes', CHANGE, 'design.md'), DESIGN.replace('None yet.', 'One flag, repeatable.'))
  const fields = listing(dir)
  assert.equal(fields.changed.compared, true)
  assert.ok(fields.changed.share > 0)
  assert.deepEqual(fields.changed.files, ['design.md'])
  assert.ok(text(fields).includes(`changed since that gate: ${fields.changed.share}% (design.md)`))
})

test('Changed, failure — a findings file with no snapshot is not compared', () => {
  const fields = listing(root([finding()]))
  assert.equal(fields.changed.compared, false)
  assert.equal(fields.changed.share, null)
  assert.match(text(fields), /^changed since that gate: not compared \(no snapshot beside it\)$/m)
  assert.doesNotMatch(text(fields), /%/)
})

test("carried holds the title of a warning that begins Rejected by the owner: and no other title", () => {
  const title = 'Rejected by the owner: The flag cannot repeat'
  const fields = listing(
    root([
      finding({ severity: 'warning', title }),
      finding({ severity: 'warning', title: 'A warning that was rejected by the owner' }),
      finding({ severity: 'suggestion', title: 'Rejected by the owner: a suggestion' })
    ])
  )
  assert.deepEqual(fields.carried, [title])
})
