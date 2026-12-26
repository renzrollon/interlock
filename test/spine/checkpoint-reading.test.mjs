// The reading of a change at its checkpoint: `checkpointReading` and `pushWords`
// of lib/checkpoint-reading.mjs (spec/checkpoint-reading, design 1 to 4). Fields
// are built in memory; the module is pure.
//
// The module is loaded with `await import` in each case, so a missing file fails
// every case by name instead of the whole file at link time.

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { LIMITS } from '../../lib/limits.mjs'

const load = () => import('../../lib/checkpoint-reading.mjs')

const NAME = 'add-the-thing'
const FILE = `.claude/metrics/review-artifacts-${NAME}-20261106-101500.json`
const SHIP = `/interlock:ship ${NAME}`
const LAST =
  "Only a person can say that this is the right change. An assistant passing this on shows it whole and sends back the person's words, not its own answer."

const proposalOf = (why, what) => ({ text: `# Proposal\n\n## Why\n\n${why}\n\n## What Changes\n\n${what}\n`, reason: null })

function fields(over = {}) {
  return {
    change: NAME,
    artifacts: [],
    ledger: 'ledger: 2 row(s)',
    ledgerRows: [],
    validate: `validate: READY — ${NAME}: 2 of 2 task(s) remaining`,
    buildsOn: [],
    gate: 'gate: passed · blocker 0 · warning 0 · suggestion 0 · malformed 0',
    findings: FILE,
    proposal: proposalOf('Because.', '- One thing.'),
    choices: [`CHOICES MADE FOR YOU: none in openspec/changes/${NAME}/decisions.md`],
    review: review(),
    ...over
  }
}

function review(over = {}) {
  return { reading: 'passed', counts: { blocker: 0, warning: 0, suggestion: 0 }, malformed: 0, listed: [], ...over }
}

/** The lines between a block's bold title and the next one, without the empty edges. */
function block(text, title, next) {
  const from = text.indexOf(`**${title}**\n`)
  const to = text.indexOf(`\n**${next}**\n`)
  assert.ok(from !== -1 && to > from, `the blocks ${title} and ${next} are printed in order:\n${text}`)
  return text.slice(from + title.length + 5, to).trim()
}

/** A section of the reading split into its body and its `(cut: …)` line. */
function cutOf(section) {
  const lines = section.split('\n')
  const at = lines.findIndex(l => l.startsWith('(cut: '))
  assert.ok(at > 0, `a cut: line follows the section:\n${section}`)
  return { body: lines.slice(0, at).filter(l => l !== ''), line: lines[at] }
}

const lost = line => Number(/^\(cut: (\d+) more characters in proposal\.md/.exec(line)?.[1])

const words = length => 'word '.repeat(Math.ceil(length / 5)).slice(0, length - 1) + 'x'

const toAnswer = text => text.slice(text.indexOf('**To answer**'))

function beforeShip(text) {
  const answer = toAnswer(text)
  const at = answer.indexOf(SHIP)
  assert.ok(at !== -1, `the ship command is offered:\n${answer}`)
  return answer.slice(0, at)
}

test('Cut, happy path — a long section says how much is missing', async () => {
  const { checkpointReading } = await load()
  const paragraph = words(LIMITS.checkpointReadChars + 900)
  const text = checkpointReading(fields({ proposal: proposalOf(paragraph, '- One thing.') }))
  const { body, line } = cutOf(block(text, 'Why', 'What changes'))
  assert.equal(body.length, 1)
  assert.ok(body[0].endsWith('…'), body[0])
  const kept = body[0].slice(0, -1)
  assert.ok(paragraph.startsWith(kept))
  assert.ok(kept.length <= LIMITS.checkpointReadChars, String(kept.length))
  assert.match(paragraph.slice(kept.length), /^\s|^$/, 'cut at the end of a word')
  assert.equal(kept.length + lost(line), paragraph.length)
  assert.equal(line, `(cut: ${lost(line)} more characters in proposal.md)`)
})

test('Cut, edge case — a cut inside a code block closes it', async () => {
  const { checkpointReading } = await load()
  const code = ['```js', ...Array.from({ length: Math.ceil(LIMITS.checkpointReadChars / 20) + 20 }, (_, i) => `const value${i} = ${i} // row`), '```'].join('\n')
  const text = checkpointReading(fields({ proposal: proposalOf('Because.', code) }))
  const section = block(text, 'What changes', 'Choices')
  const { body, line } = cutOf(section)
  assert.equal(body.at(-1), '```', 'the block is closed before the cut: line')
  assert.equal(body.filter(l => l.startsWith('```')).length, 2)
  assert.ok(lost(line) > 0, line)
  assert.equal(text.split('\n').filter(l => l.startsWith('```')).length % 2, 0, 'nothing after it is drawn as code')
  const kept = body.slice(0, -1).join('\n').replace(/…$/, '')
  assert.ok(kept.length <= LIMITS.checkpointReadChars, 'the closing line is not counted against the cap')
})

test('Items, happy path — every item of a long list keeps its opening', async () => {
  const { checkpointReading } = await load()
  const items = Array.from({ length: 12 }, (_, i) => {
    if (i === 0) return `- item00 ${words(LIMITS.checkpointReadChars + 500)}`
    if (i === 11) return '- item11 short.'
    return `- item${String(i).padStart(2, '0')} a line of middling length that says one thing.`
  })
  const text = checkpointReading(fields({ proposal: proposalOf('Because.', items.join('\n')) }))
  const { body, line } = cutOf(block(text, 'What changes', 'Choices'))
  assert.deepEqual(body.map(l => l.slice(0, 8)), items.map(l => l.slice(0, 8)))
  assert.equal(body[11], items[11])
  assert.ok(body[0].endsWith('…') && body[0].length < items[0].length, body[0])
  assert.ok(lost(line) > 0, line)
  assert.doesNotMatch(line, /not shown/)
})

test('Items, edge case — text with no space is cut at the length itself', async () => {
  const { checkpointReading } = await load()
  const paragraph = '𝔸'.repeat(LIMITS.checkpointReadChars)
  const text = checkpointReading(fields({ proposal: proposalOf(paragraph, '- One thing.') }))
  const { body } = cutOf(block(text, 'Why', 'What changes'))
  const kept = body.join('').replace(/…$/, '')
  assert.ok(kept.length > 0 && kept.length <= LIMITS.checkpointReadChars, String(kept.length))
  assert.ok(kept.length >= LIMITS.checkpointReadChars - 1, 'cut at the length itself, one unit earlier at most')
  assert.doesNotMatch(text, /\p{Surrogate}/u, 'no half of a character is printed')
})

test('Items, edge case — more items than the cap can hold', async () => {
  const { checkpointReading } = await load()
  const least = LIMITS.checkpointReadItemChars
  const count = Math.ceil(LIMITS.checkpointReadChars / least) + 8
  const items = Array.from({ length: count }, (_, i) => `- item${String(i).padStart(3, '0')} ${words(least * 3)}`)
  const text = checkpointReading(fields({ proposal: proposalOf('Because.', items.join('\n')) }))
  const { body, line } = cutOf(block(text, 'What changes', 'Choices'))
  assert.ok(body.length > 0 && body.length < count, String(body.length))
  body.forEach((row, i) => {
    assert.ok(row.endsWith('…'), row)
    const kept = row.slice(0, -1)
    assert.ok(items[i].startsWith(kept), `item ${i} stands in its order`)
    assert.ok(kept.length <= least, row)
    assert.match(items[i].slice(kept.length), /^\s/, 'cut at the end of a word')
  })
  assert.ok(line.includes(`, and ${count - body.length} items not shown)`), line)
})

test('a `## ` line inside a fenced block does not end a section', async () => {
  const { checkpointReading } = await load()
  const what = '- One thing.\n\n```md\n## Not a heading\n```\n\nAfter the block.\n\n## Impact\n\nOutside the section.'
  const text = checkpointReading(fields({ proposal: proposalOf('Because.', what) }))
  const section = block(text, 'What changes', 'Choices')
  assert.ok(section.includes('## Not a heading') && section.includes('After the block.'), section)
  assert.ok(!text.includes('Outside the section.'), text)
})

test('Findings, happy path — blockers come before warnings', async () => {
  const { checkpointReading } = await load()
  const text = checkpointReading(
    fields({
      gate: 'gate: blocked · blocker 1 · warning 1 · suggestion 1 · malformed 0',
      review: review({
        reading: 'blocked',
        counts: { blocker: 1, warning: 1, suggestion: 1 },
        listed: [{ severity: 'blocker', title: 'A decision with no owner' }, { severity: 'warning', title: 'A test has no owner' }]
      })
    })
  )
  const section = block(text, 'Review before code', 'Work')
  const blocker = section.indexOf('- blocker: A decision with no owner')
  const warning = section.indexOf('- warning: A test has no owner')
  assert.ok(blocker !== -1 && blocker < warning, section)
  assert.match(section, /suggestion 1/)
  assert.doesNotMatch(section, /^- suggestion/m)
  assert.ok(section.includes(`findings file: ${FILE} (the newest review on record; an edit made after it was not reviewed)`), section)
})

test('Findings, edge case — more findings than rows', async () => {
  const { checkpointReading } = await load()
  const count = LIMITS.checkpointReadRows + 3
  const listed = Array.from({ length: count }, (_, i) => ({ severity: 'warning', title: `Finding ${i}.` }))
  const text = checkpointReading(fields({ review: review({ counts: { blocker: 0, warning: count, suggestion: 0 }, listed }) }))
  const section = block(text, 'Review before code', 'Work')
  assert.equal(section.split('\n').filter(l => l.startsWith('- warning: ')).length, LIMITS.checkpointReadRows)
  assert.ok(section.includes('- and 3 more in that file'), section)
  assert.ok(section.includes(FILE), section)
})

test('a finding with no title is listed as having none', async () => {
  const { checkpointReading } = await load()
  const text = checkpointReading(
    fields({ review: review({ counts: { blocker: 0, warning: 1, suggestion: 0 }, listed: [{ severity: 'warning', title: null }] }) })
  )
  const row = text.split('\n').find(l => l.startsWith('- warning'))
  assert.match(row ?? '', /\b(no title|none|untitled)\b/i)
  assert.doesNotMatch(row, /null|undefined/)
})

test('a title over the cell cap is cut with a mark', async () => {
  const { checkpointReading } = await load()
  const title = words(LIMITS.closeChoiceCellChars + 60)
  const text = checkpointReading(
    fields({ review: review({ counts: { blocker: 0, warning: 1, suggestion: 0 }, listed: [{ severity: 'warning', title }] }) })
  )
  const row = text.split('\n').find(l => l.startsWith('- warning: '))
  const printed = row.slice('- warning: '.length)
  assert.ok(printed.endsWith('…') && printed.length <= LIMITS.closeChoiceCellChars, printed)
  assert.ok(title.startsWith(printed.slice(0, -1)))
})

test('more builds-on rows than the row cap are counted', async () => {
  const { checkpointReading } = await load()
  const buildsOn = Array.from({ length: LIMITS.checkpointReadRows + 3 }, (_, i) => `builds on: base-${String(i).padStart(2, '0')} · open`)
  const text = checkpointReading(fields({ buildsOn }))
  const section = block(text, 'Work', 'To answer')
  for (const row of buildsOn.slice(0, LIMITS.checkpointReadRows)) assert.ok(section.includes(row), row)
  for (const row of buildsOn.slice(LIMITS.checkpointReadRows)) assert.ok(!text.includes(row), row)
  assert.match(section, /\b3 more\b/)
})

test('Answer, happy path — a passed review offers the ship command', async () => {
  const { checkpointReading } = await load()
  const text = checkpointReading(fields())
  const answer = toAnswer(text)
  assert.ok(answer.startsWith(`**To answer**\n\n- It is right: \`${SHIP}\`\n`), answer)
  assert.equal(text.trimEnd().split('\n').at(-1), LAST)
})

test('Answer, failure — a blocked or missing review is said before the ship command', async () => {
  const { checkpointReading } = await load()
  const blocked = checkpointReading(
    fields({ review: review({ reading: 'blocked', counts: { blocker: 2, warning: 0, suggestion: 0 } }) })
  )
  const first = beforeShip(blocked)
  assert.ok(first.includes('The review found 2 blocker(s).'), first)
  assert.ok(first.includes(`/interlock:review-artifacts ${NAME} --since ${FILE}`), first)

  const none = checkpointReading(
    fields({
      gate: 'gate: no findings file is recorded under .claude/metrics/',
      findings: null,
      review: review({ reading: 'none', counts: null })
    })
  )
  const second = beforeShip(none)
  assert.ok(second.includes('No review is recorded for this change.'), second)
  assert.ok(second.includes(`/interlock:review-artifacts ${NAME}`), second)
  assert.ok(!none.includes('findings file: '), 'no findings file line without a file')
})

test('Answer, edge case — a review blocked only by findings the gate rejected', async () => {
  const { checkpointReading } = await load()
  const text = checkpointReading(
    fields({
      gate: 'gate: blocked · blocker 0 · warning 0 · suggestion 0 · malformed 1',
      review: review({ reading: 'blocked', malformed: 1 })
    })
  )
  const before = beforeShip(text)
  assert.ok(before.includes('The review did not pass: the gate rejected 1 finding(s) it could not count.'), before)
  assert.ok(before.includes(`/interlock:review-artifacts ${NAME} --since ${FILE}`), before)
  assert.doesNotMatch(text, /found 0 blocker/)
})

test('Push words, edge case — a long name is cut to the published length', async () => {
  const { pushWords } = await load()
  assert.equal(pushWords(NAME), `Interlock: ${NAME} is waiting for you to read it`)
  const cut = pushWords('a'.repeat(220))
  assert.ok(cut.length <= LIMITS.pushMessageChars, String(cut.length))
  assert.match(cut, /^Interlock: a+… is waiting for you to read it$/)
})
