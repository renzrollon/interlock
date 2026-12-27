// The `CHOICES MADE FOR YOU:` block of the close summary.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CHOICES_HEADLINE, choiceLines, choicesOf, closeChoiceLines } from '../../lib/close-choices.mjs'
import { parseLedger, serializeLedger } from '../../lib/ledger.mjs'
import { LIMITS, formatLimits } from '../../lib/limits.mjs'
import { formatRunSummary } from '../../lib/receipt.mjs'

const row = (id, over = {}) => ({ id, question: `Question ${id}?`, class: 'agent_resolved', resolution: `Answer ${id}`, evidence: 'src/a.ts:4', ...over })
const choices = rows => choicesOf(parseLedger(serializeLedger('demo', rows)))
const ranks = rows => choices(rows).rows.map(r => `${r.id}:${r.rank}`)

test('open questions come first, then defaults, then what the repository answered', () => {
  assert.deepEqual(
    ranks([
      row('D1'),
      row('D2', { evidence: 'default: nobody was asked' }),
      row('D3', { class: 'needs_human', resolution: '', evidence: '' }),
      row('D4', { evidence: 'explore brief §Assumptions Made' }),
      row('D5', { evidence: 'openspec/specs/auth/spec.md §Scenario: expired token' })
    ]),
    ['D3:open', 'D2:default', 'D4:default', 'D1:repository', 'D5:repository']
  )
})

test('a default stays one when it is written down in the change itself, or says so beside a path', () => {
  for (const evidence of [
    'design.md D2',
    '`design.md` §4; proposal.md',
    'openspec/changes/demo/design.md',
    '.claude/handoff/explore-demo-20260101-000000.md',
    'Default: the same as src/a.ts:4 does'
  ]) {
    assert.deepEqual(ranks([row('D1', { evidence })]), ['D1:default'], evidence)
  }
})

test('a row a person settled is counted, never listed as a choice made for them', () => {
  const settled = [
    row('D1', { evidence: 'human decision 2026-08-12' }),
    row('D2', { resolution: 'No — the owner answered 2026-11-23: test lines do not count' }),
    row('D3', { evidence: 'decided by the user in chat' })
  ]
  assert.deepEqual(choices(settled), { unknown: null, byPerson: 3, rows: [] })
  // An agent under a standing instruction decided it itself, and so did one that only names a person.
  assert.deepEqual(
    ranks([
      row('D1', { evidence: "src/a.ts:4, under the owner's standing instruction" }),
      row('D2', { question: 'Can a user confirmed by mail sign in?' })
    ]),
    ['D1:repository', 'D2:repository']
  )
})

test('product words about users do not hide a default, and a person is taken from the evidence or beside a date', () => {
  assert.deepEqual(
    ranks([
      row('D1', { resolution: "the user's choice is kept in localStorage", evidence: 'default: smallest' }),
      row('D2', { resolution: "the user's choice is kept in localStorage" }),
      row('D3', { resolution: 'the owner decided role stays', evidence: 'default: human decision pending' })
    ]),
    ['D1:default', 'D3:default', 'D2:repository']
  )
  for (const resolution of [
    'Remove; the owner chose it on 2026-11-05 over a docs-first path',
    "Taken on the owner's request of 2026-11-02",
    '2026-11-02, decided by the owner'
  ]) {
    assert.equal(choices([row('D1', { resolution })]).byPerson, 1, resolution)
  }
  assert.equal(choices([row('D1', { resolution: 'a file a user requested is kept. Seen 2026-11-02' })]).byPerson, 0)
})

test('an agent_resolved row with no resolution is an open question, not an answer', () => {
  assert.deepEqual(ranks([row('D1', { resolution: 'tbd' })]), ['D1:open'])
})

test('a location counts when the tree holds it, and prose with a dot in it never does', () => {
  const held = new Set(['src/a.ts', 'app/(shop)/[id]/page.tsx', 'CHANGELOG.md', 'docs/a.md', 'lib/host'])
  const ledger = evidence => parseLedger(serializeLedger('demo', [row('D1', { evidence })]))
  const rank = (evidence, how) => choicesOf(ledger(evidence), how).rows[0].rank
  const exists = p => held.has(p)
  for (const evidence of [
    'src/a.ts:4', '`src/a.ts:4-9`, and more', '(src/a.ts)', 'see ./src/a.ts.', 'src/a.ts#L4', '[a](docs/a.md)',
    'app/(shop)/[id]/page.tsx:12', 'CHANGELOG.md', 'lib/host/'
  ]) {
    assert.equal(rank(evidence, { exists }), 'repository', evidence)
  }
  for (const evidence of ['i.e. the smaller one', 'Node.js does it', 'and/or', 'src/gone.ts:4', '../src/a.ts', '...', 'docs', '']) {
    assert.equal(rank(evidence, { exists }), 'default', evidence)
  }
  // With no tree to ask, only a path with a file at its end or a file with a line counts.
  for (const evidence of ['src/a.ts', 'run.mjs:120']) assert.equal(rank(evidence), 'repository', evidence)
  for (const evidence of ['i.e. the smaller one', 'Node.js does it', 'and/or']) assert.equal(rank(evidence), 'default', evidence)
})

test('one unbroken word of any length is classified, and is no location', () => {
  for (const word of ['a'.repeat(50_000), 'a/'.repeat(25_000), ')'.repeat(50_000) + 'x', 'a.'.repeat(25_000)]) {
    const ledger = { exists: true, parseable: true, rows: [row('D1', { evidence: word })] }
    assert.equal(choicesOf(ledger, { exists: () => true }).rows[0].rank, 'default')
    assert.equal(choicesOf(ledger).rows[0].rank, 'default')
  }
})

test('the block names each choice, its answer and how it was reached', () => {
  const lines = choiceLines(
    choices([
      row('D1', { evidence: 'human decision 2026-08-12' }),
      row('D2', { question: 'May an expired invitation be sent again?', resolution: 'Yes, as a new one', evidence: 'default: not in the request' }),
      row('D3', { class: 'needs_human', resolution: '', evidence: '', question: 'Who may delete a team?' })
    ]),
    'openspec/changes/demo/decisions.md'
  )
  assert.deepEqual(lines, [
    'CHOICES MADE FOR YOU: 2 in openspec/changes/demo/decisions.md (1 more settled by a person) — each can still be changed',
    '  D3 still open, nobody answered: Who may delete a team?',
    '  D2 by default: May an expired invitation be sent again? — Yes, as a new one'
  ])
})

test('the list and each cell are held to the published bounds, and a cut is said', () => {
  const many = Array.from({ length: LIMITS.closeChoiceRows + 3 }, (_, i) => row(`D${i + 1}`))
  const lines = choiceLines(choices(many))
  assert.equal(lines.length, LIMITS.closeChoiceRows + 2)
  assert.equal(lines.at(-1), '  and 3 more in that file')

  const long = choiceLines(choices([row('D1', { resolution: 'x'.repeat(LIMITS.closeChoiceCellChars + 1) })]))[1]
  assert.ok(long.endsWith(`${'x'.repeat(LIMITS.closeChoiceCellChars - 1)}…`), long)

  for (const name of ['closeChoiceRows', 'closeChoiceCellChars']) {
    assert.ok(Number.isInteger(LIMITS[name]) && LIMITS[name] > 0, name)
  }
  assert.match(formatLimits(), /choices named at the close \(max\)/)
  assert.match(formatLimits(), /choice cell chars at the close \(max\)/)
})

test('a cell cannot print a line of its own', () => {
  const [, line] = choiceLines({ unknown: null, byPerson: 0, rows: [{ id: 'D1', question: 'a\nSHIP HALTED — no', resolution: '\u001b[2Jb\r\nc', rank: 'default' }] })
  assert.doesNotMatch(line, /[\n\r\u001b]/)
})

test('no ledger, an unreadable one and an empty one are three answers, and none of them is silence', () => {
  const root = mkdtempSync(join(tmpdir(), 'interlock-choices-'))
  const dir = join(root, 'openspec/changes/demo')
  try {
    mkdirSync(dir, { recursive: true })
    assert.deepEqual(closeChoiceLines(root, 'demo'), ['CHOICES MADE FOR YOU: not known — this change has no decisions.md'])
    writeFileSync(join(dir, 'decisions.md'), 'some prose\n')
    assert.match(closeChoiceLines(root, 'demo')[0], /not known — decisions\.md holds no table that can be read/)
    writeFileSync(join(dir, 'decisions.md'), serializeLedger('demo', []))
    assert.deepEqual(closeChoiceLines(root, 'demo'), ['CHOICES MADE FOR YOU: none in openspec/changes/demo/decisions.md'])
    writeFileSync(join(dir, 'decisions.md'), serializeLedger('demo', [row('D1')]))
    assert.match(closeChoiceLines(root, 'demo')[1], /D1 by default/, 'the file it cites is not in the tree')
    mkdirSync(join(root, 'src'))
    writeFileSync(join(root, 'src/a.ts'), '')
    assert.match(closeChoiceLines(root, 'demo')[1], /D1 from the repository/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('the summary prints the block on a completed run, above the archive reminder, and never on a halt', () => {
  const block = ['CHOICES MADE FOR YOU: 1 in decisions.md — each can still be changed', '  D1 by default: Q? — A']
  const input = over => ({
    change: 'demo', choiceLines: block, unarchived: { thisChange: true, others: 0 }, summary: { commit: { ok: true, sha: 'abc1234' } }, ...over
  })
  const lines = formatRunSummary(input()).split('\n')
  const at = lines.indexOf(block[0])
  assert.ok(at > lines.findIndex(l => l.startsWith('  run:')))
  assert.equal(lines[at + 1], block[1])
  assert.ok(at < lines.findIndex(l => l.startsWith('ARCHIVE PENDING')))
  assert.equal(lines[0], 'SHIP COMPLETE — demo')
  assert.doesNotMatch(formatRunSummary(input({ summary: { halted: 'red' } })), /CHOICES MADE FOR YOU/)
})

test('the ledger contract tells an agent to mark a default the way the close reads it', () => {
  const contract = readFileSync(join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'shared', 'DECISION-LEDGER.md'), 'utf8')
  assert.match(contract, /begin `evidence` with\s+`default:`/)
  assert.ok(contract.includes(CHOICES_HEADLINE))
  assert.equal(choices([row('D1', { evidence: 'default: x, as src/a.ts:4' })]).rows[0].rank, 'default')
})

test('a run nobody watched lists every open row and every default, whatever the cap', () => {
  const byDefault = { evidence: 'default: headless run, nobody was asked' }
  const many = Array.from({ length: LIMITS.closeChoiceRows + 5 }, (_, i) => row(`D${i + 1}`, byDefault))
  const cited = [row('D90', { evidence: 'src/a.ts:4' }), row('D91', { evidence: 'src/a.ts:5' })]
  const read = choices([...cited, ...many, row('D99', { class: 'needs_human', resolution: '—' })])
  const watched = choiceLines(read)
  assert.equal(watched.length, 1 + LIMITS.closeChoiceRows + 1)
  assert.match(watched.at(-1), /^ {2}and \d+ more in that file$/)

  const alone = choiceLines(read, 'decisions.md', { everyDefault: true })
  assert.match(alone[1], /^ {2}D99 still open/)
  assert.equal(alone.filter(l => / by default/.test(l)).length, many.length)
  // What the repository answered is still held to the cap, and the cut is said.
  assert.equal(alone.filter(l => / from the repository/.test(l)).length, 0)
  assert.equal(alone.at(-1), '  and 2 more in that file')
  // Under the cap the two read alike.
  const few = choices([row('D1', byDefault), ...cited])
  assert.deepEqual(choiceLines(few, 'decisions.md', { everyDefault: true }), choiceLines(few))
})

test('a row the audit refuses is marked, one a person answered as well', () => {
  const ledger = parseLedger(serializeLedger('demo', [
    row('D1', { evidence: 'default: nobody was asked' }),
    row('D2', { resolution: 'B', evidence: 'human decision 2026-12-27' }),
    row('D3', { evidence: 'src/a.ts:4' })
  ]))
  // What `readLedger` finds when design.md names D1 alone.
  for (const r of ledger.rows) r.valid = r.id === 'D1'
  const lines = choiceLines(choicesOf(ledger, { exists: () => true }))
  assert.match(lines[0], /\(1 more settled by a person, D2 \(row not valid\)\)/)
  assert.match(lines.find(l => l.startsWith('  D3')), /^ {2}D3 from the repository \(row not valid\): /)
  assert.match(lines.find(l => l.startsWith('  D1')), /^ {2}D1 by default: /)
})
