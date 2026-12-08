// `lib/journeys.mjs` (change `check-journeys-against-living-requirements`, spec
// `spec/journey-citations`, design §2, §3, §4, §5 and §6): the pure reader of
// journeys and the check of their cites.
//
// The contract these tests pin (design §6):
//
//   isJourneyCapability(capability)   true for `journeys` and `journeys/<area>`
//   parseJourneys(text)               -> { journeys, renamed, malformed }
//   citedCapabilities(texts)          -> sorted unique capabilities the cites name
//   checkJourneys(input)              -> { block, problems }
//
// Every text below is built in the test; nothing reads a spec file. The one
// file read is the module's own source, to pin that it imports `./spec-text.mjs`
// and nothing else.

import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

import { isJourneyCapability, parseJourneys, citedCapabilities, checkJourneys } from '../../lib/journeys.mjs'

// ---------------------------------------------------------------- builders

const JOURNEYS_FILE = 'openspec/specs/journeys/spec.md'
const DELTA_JOURNEYS_FILE = 'openspec/changes/chg/specs/journeys/spec.md'

/** One scenario-level path: steps are `{ text, cites: [string] }`. */
function pathText(title, steps) {
  const out = [`#### Scenario: ${title}`, '- **GIVEN** a person at the start', '- **WHEN** the person takes these steps in order']
  steps.forEach((s, i) => {
    out.push(`  ${i + 1}. ${s.text}`)
    for (const c of s.cites ?? []) out.push(`     - **Cites:** ${c}`)
  })
  out.push('- **THEN** the person is at the end', '')
  return out.join('\n')
}

/** One journey requirement block. `paths` are `{ title, steps }`. */
function journeyBlock(heading, paths) {
  return [`### Requirement: ${heading}`, 'A person SHALL be able to walk this flow.', '', ...paths.map(p => pathText(p.title, p.steps))].join('\n')
}

/** A living spec: one requirement per heading. */
function livingSpec(headings) {
  return headings
    .map(h => `### Requirement: ${h}\nThe system SHALL hold it.\n\n#### Scenario: One\n- **WHEN** x\n- **THEN** y\n`)
    .join('\n')
}

/** A delta spec: sections of headings, RENAMED as `[from, to]` pairs. */
function delta({ added = [], modified = [], removed = [], renamed = [] }) {
  const req = h => `### Requirement: ${h}\nThe system SHALL hold it.\n\n#### Scenario: One\n- **WHEN** x\n- **THEN** y\n`
  const out = []
  if (added.length) out.push('## ADDED Requirements', ...added.map(h => (typeof h === 'string' ? req(h) : h.block)))
  if (modified.length) out.push('## MODIFIED Requirements', ...modified.map(h => (typeof h === 'string' ? req(h) : h.block)))
  if (removed.length) out.push('## REMOVED Requirements', ...removed.map(h => `### Requirement: ${h}\n**Reason**: gone\n`))
  if (renamed.length) {
    out.push('## RENAMED Requirements')
    for (const [from, to] of renamed) out.push(`- FROM: \`### Requirement: ${from}\``, `- TO: \`### Requirement: ${to}\``)
  }
  return out.join('\n') + '\n'
}

const lineOf = (text, needle) => text.split('\n').findIndex(l => l.includes(needle)) + 1

const simpleJourney = (heading, cites, extra = []) =>
  journeyBlock(heading, [{ title: 'Main flow', steps: [{ text: 'Does the thing.', cites }, ...extra] }])

/** Check input with defaults. */
function input({ journeys, specs = {}, others = [], unread = [], change = null }) {
  return { journeys, specs, others, unread, change }
}

const living = (text, file = JOURNEYS_FILE, capability = 'journeys') => ({ capability, file, text })
const delta_ = (capability, text, file) => ({
  capability,
  file: file ?? `openspec/changes/chg/specs/${capability}/spec.md`,
  text
})
const chg = (...deltas) => ({ name: 'chg', deltas })

const CONTROL = /[\u0000-\u001f\u007f]/

// ------------------------------------------------------------ module source

test('journeys.mjs imports ./spec-text.mjs and nothing else', () => {
  const src = readFileSync(fileURLToPath(new URL('../../lib/journeys.mjs', import.meta.url)), 'utf8')
  const specifiers = [...src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)['"]([^'"]+)['"]/g)].map(m => m[1])
  assert.deepEqual([...new Set(specifiers)], ['./spec-text.mjs'])
})

// -------------------------------------------------------- isJourneyCapability

test('isJourneyCapability: journeys and journeys/<area> are journeys capabilities', () => {
  assert.equal(isJourneyCapability('journeys'), true)
  assert.equal(isJourneyCapability('journeys/onboarding'), true)
  assert.equal(isJourneyCapability('journeys/a/b'), true)
})

test('isJourneyCapability: anything else is not', () => {
  for (const name of ['orders', 'journeysx', 'journey', 'orders/journeys', 'x/journeys/y', '', null, undefined, 7]) {
    assert.equal(isJourneyCapability(name), false, String(name))
  }
})

// ------------------------------------------------------------- parseJourneys

test('parseJourneys: steps and cites are read with path title, step position from 1 and line', () => {
  const text = journeyBlock('Journey — order and pay', [
    {
      title: 'Main flow',
      steps: [
        { text: 'Places an order.', cites: ['orders › An order SHALL be placed'] },
        { text: 'Pays.', cites: ['loyalty › A paid order SHALL earn one stamp', 'payments › A payment SHALL be taken'] }
      ]
    }
  ])
  const { journeys, malformed } = parseJourneys(text)
  assert.equal(malformed.length, 0)
  assert.equal(journeys.length, 1)
  const j = journeys[0]
  assert.equal(j.heading, 'Journey — order and pay')
  assert.equal(j.key, 'Journey — order and pay')
  assert.equal(j.section, null)
  assert.equal(j.line, 1)
  assert.equal(j.paths.length, 1)
  const p = j.paths[0]
  assert.equal(p.title, 'Main flow')
  assert.equal(p.line, lineOf(text, '#### Scenario: Main flow'))
  assert.equal(p.steps.length, 2)
  assert.deepEqual(
    p.steps.map(s => s.step),
    [1, 2]
  )
  assert.equal(p.steps[0].line, lineOf(text, 'Places an order.'))
  assert.equal(p.steps[0].cites.length, 1)
  assert.equal(p.steps[1].cites.length, 2)
  const c = p.steps[0].cites[0]
  assert.equal(c.capability, 'orders')
  assert.equal(c.heading, 'An order SHALL be placed')
  assert.equal(c.key, 'An order SHALL be placed')
  assert.equal(c.line, lineOf(text, 'orders › An order'))
  assert.equal(p.steps[1].cites[1].capability, 'payments')
})

test('parseJourneys: lazy numbering reads the same positions', () => {
  const text = [
    '### Requirement: J',
    'x',
    '',
    '#### Scenario: Main flow',
    '- **WHEN** steps',
    '  1. First',
    '  1. Second',
    '  1. Third',
    '- **THEN** done',
    ''
  ].join('\n')
  const steps = parseJourneys(text).journeys[0].paths[0].steps
  assert.deepEqual(
    steps.map(s => s.step),
    [1, 2, 3]
  )
})

test('parseJourneys: a step marker may end in ) and sit at any indentation', () => {
  const text = ['### Requirement: J', 'x', '', '#### Scenario: P', '- **WHEN** steps', '1) First', '      2) Second', '- **THEN** done', ''].join('\n')
  const steps = parseJourneys(text).journeys[0].paths[0].steps
  assert.equal(steps.length, 2)
})

test('parseJourneys: a cite belongs to the nearest step above, whatever its indentation', () => {
  const text = [
    '### Requirement: J',
    'x',
    '',
    '#### Scenario: P',
    '- **WHEN** steps',
    '  1. First',
    '- **Cites:** orders › A',
    '  2. Second',
    '  - **Cites:** orders › B',
    '- **THEN** done',
    ''
  ].join('\n')
  const steps = parseJourneys(text).journeys[0].paths[0].steps
  assert.deepEqual(
    steps.map(s => s.cites.map(c => c.heading)),
    [['A'], ['B']]
  )
})

test('parseJourneys: the ASCII separator reads as the same separator', () => {
  const text = simpleJourney('J', ['orders > An order SHALL be placed'])
  const cite = parseJourneys(text).journeys[0].paths[0].steps[0].cites[0]
  assert.equal(cite.capability, 'orders')
  assert.equal(cite.heading, 'An order SHALL be placed')
})

test('parseJourneys: a cite splits at its first separator, either spelling', () => {
  const a = parseJourneys(simpleJourney('J', ['orders › A > B'])).journeys[0].paths[0].steps[0].cites[0]
  assert.deepEqual([a.capability, a.heading], ['orders', 'A > B'])
  const b = parseJourneys(simpleJourney('J', ['orders > A › B'])).journeys[0].paths[0].steps[0].cites[0]
  assert.deepEqual([b.capability, b.heading], ['orders', 'A › B'])
})

test('parseJourneys: a heading holding a backtick span is kept whole', () => {
  const heading = 'The `--flag` option SHALL work'
  const text = simpleJourney('J', [`cli › ${heading}`])
  const { journeys, malformed } = parseJourneys(text)
  assert.equal(malformed.length, 0)
  assert.equal(journeys[0].paths[0].steps[0].cites[0].heading, heading)
})

test('parseJourneys: the key folds whitespace and keeps case', () => {
  const cite = parseJourneys(simpleJourney('J', ['orders › An  order   SHALL be'])).journeys[0].paths[0].steps[0].cites[0]
  assert.equal(cite.key, 'An order SHALL be')
})

test('parseJourneys: a fenced block holds no step and no cite', () => {
  const text = [
    '### Requirement: J',
    'x',
    '',
    '#### Scenario: P',
    '- **WHEN** steps',
    '  1. Real step',
    '```',
    '  2. Fenced step',
    '  - **Cites:** orders › Fenced',
    '```',
    '- **THEN** done',
    ''
  ].join('\n')
  const { journeys, malformed } = parseJourneys(text)
  assert.equal(journeys[0].paths[0].steps.length, 1)
  assert.equal(journeys[0].paths[0].steps[0].cites.length, 0)
  assert.equal(malformed.length, 0)
})

test('parseJourneys: each scenario is one path, with its own step positions', () => {
  const text = journeyBlock('J', [
    { title: 'Main flow', steps: [{ text: 'a', cites: [] }, { text: 'b', cites: [] }] },
    { title: 'Alternate flow', steps: [{ text: 'c', cites: [] }] }
  ])
  const paths = parseJourneys(text).journeys[0].paths
  assert.deepEqual(
    paths.map(p => [p.title, p.steps.map(s => s.step)]),
    [
      ['Main flow', [1, 2]],
      ['Alternate flow', [1]]
    ]
  )
})

test('parseJourneys: a delta text carries the section and the RENAMED pairs', () => {
  const text = [
    delta({
      added: [{ block: simpleJourney('Added J', []) }],
      modified: [{ block: simpleJourney('Modified J', []) }],
      removed: ['Removed J'],
      renamed: [['Old J', 'New J']]
    })
  ].join('')
  const { journeys, renamed } = parseJourneys(text)
  assert.deepEqual(
    journeys.map(j => [j.heading, j.section]),
    [
      ['Added J', 'ADDED'],
      ['Modified J', 'MODIFIED'],
      ['Removed J', 'REMOVED']
    ]
  )
  assert.deepEqual(renamed, [{ from: 'Old J', to: 'New J' }])
})

test('parseJourneys: a malformed cite has no separator', () => {
  const text = simpleJourney('J', ['orders An order SHALL be placed with one item'])
  const { journeys, malformed } = parseJourneys(text)
  assert.equal(malformed.length, 1)
  assert.equal(malformed[0].reason, 'no separator')
  assert.equal(malformed[0].line, lineOf(text, '**Cites:**'))
  assert.equal(journeys[0].paths[0].steps[0].cites.length, 0)
  assert.equal(journeys[0].paths[0].steps.length, 1)
})

test('parseJourneys: an empty side is malformed', () => {
  for (const cite of ['orders ›', '› A heading', 'orders >']) {
    const { malformed, journeys } = parseJourneys(simpleJourney('J', [cite]))
    assert.deepEqual(
      malformed.map(m => m.reason),
      ['empty side'],
      cite
    )
    assert.equal(journeys[0].paths[0].steps[0].cites.length, 0)
  }
})

test('parseJourneys: a cite above the first step, and a cite above the first path', () => {
  const text = [
    '### Requirement: J',
    'Intro text.',
    '- **Cites:** orders › Outside',
    '',
    '#### Scenario: P',
    '- **WHEN** steps',
    '- **Cites:** orders › Above',
    '  1. A step',
    '- **THEN** done',
    ''
  ].join('\n')
  const { malformed } = parseJourneys(text)
  const byReason = Object.fromEntries(malformed.map(m => [m.reason, m.line]))
  assert.equal(byReason['outside every path'], lineOf(text, 'orders › Outside'))
  assert.equal(byReason['no step above it'], lineOf(text, 'orders › Above'))
  assert.equal(malformed.length, 2)
})

test('parseJourneys: a text with no requirement yields nothing', () => {
  const out = parseJourneys('## Purpose\nJust words.\n')
  assert.deepEqual(out.journeys, [])
  assert.deepEqual(out.malformed, [])
  assert.deepEqual(out.renamed, [])
})

// ---------------------------------------------------------- citedCapabilities

test('citedCapabilities: the sorted, unique capabilities the cites name', () => {
  const a = simpleJourney('A', ['orders › X', 'loyalty › Y'])
  const b = simpleJourney('B', ['orders › Z', 'billing › W'])
  assert.deepEqual(citedCapabilities([a, b]), ['billing', 'loyalty', 'orders'])
})

test('citedCapabilities: no texts, or texts with no cite, name nothing; a malformed cite names nothing', () => {
  assert.deepEqual(citedCapabilities([]), [])
  assert.deepEqual(citedCapabilities([simpleJourney('A', [])]), [])
  assert.deepEqual(citedCapabilities([simpleJourney('A', ['orders no separator here'])]), [])
})

// ------------------------------------------------ checkJourneys: living check

const ordersLiving = livingSpec(['An order SHALL be placed with one item', 'B', 'A'])

test('checkJourneys (living): counts, a journey touching nothing, and empty lists', () => {
  const heads = Array.from({ length: 13 }, (_, i) => `R${i + 1}`)
  const j1 = journeyBlock('J1', [
    { title: 'Main flow', steps: heads.slice(0, 7).map(h => ({ text: 'step', cites: [`orders › ${h}`] })) }
  ])
  const j2 = journeyBlock('J2', [
    {
      title: 'Main flow',
      steps: [...heads.slice(7).map(h => ({ text: 'step', cites: [`orders › ${h}`] })), { text: 'no cite', cites: [] }]
    }
  ])
  const { block, problems } = checkJourneys(
    input({ journeys: [living(j1 + '\n' + j2)], specs: { orders: livingSpec(heads) } })
  )
  assert.equal(block.checked, true)
  assert.equal(block.reason, null)
  assert.equal(block.present, true)
  assert.equal(block.count, 2)
  assert.equal(block.cites, 13)
  assert.equal(block.uncited, 1)
  for (const k of ['rows', 'touched', 'malformed', 'unread', 'lines']) assert.deepEqual(block[k], [], k)
  assert.deepEqual(problems, [])
})

test('checkJourneys (living): a spacing difference resolves, a case difference and a missing capability are broken', () => {
  const text = simpleJourney('J', [
    'orders › An order SHALL be  placed with one item',
    'orders › an order SHALL be placed with one item',
    'ordres › An order SHALL be placed with one item'
  ])
  const { block, problems } = checkJourneys(input({ journeys: [living(text)], specs: { orders: ordersLiving } }))
  assert.deepEqual(
    block.rows.map(r => [r.cites.capability, r.status]),
    [
      ['orders', 'broken'],
      ['ordres', 'broken']
    ]
  )
  assert.equal(block.cites, 3)
  assert.deepEqual(problems, [])
})

test('checkJourneys (living): a heading only an active change adds is pending, naming the change', () => {
  const text = simpleJourney('J', ['loyalty › A paid order SHALL earn one stamp'])
  const other = { change: 'add-stamps', capability: 'loyalty', text: delta({ added: ['A paid order SHALL earn one stamp'] }) }
  const { block } = checkJourneys(
    input({ journeys: [living(text)], specs: { loyalty: livingSpec(['Something else']) }, others: [other] })
  )
  assert.equal(block.rows.length, 1)
  assert.equal(block.rows[0].status, 'pending')
  assert.deepEqual(block.rows[0].changes, ['add-stamps'])
  assert.equal(block.rows[0].problem, false)
  assert.equal(block.rows[0].to, null)
})

test('checkJourneys (living): a heading another change renames to is pending', () => {
  const text = simpleJourney('J', ['orders › B'])
  const other = { change: 'rename-a', capability: 'orders', text: delta({ renamed: [['A', 'B']] }) }
  const { block } = checkJourneys(input({ journeys: [living(text)], specs: { orders: livingSpec(['A']) }, others: [other] }))
  assert.equal(block.rows[0].status, 'pending')
  assert.deepEqual(block.rows[0].changes, ['rename-a'])
})

test('checkJourneys (living): a heading another change only modifies or removes is not pending', () => {
  const text = simpleJourney('J', ['orders › Z'])
  const others = [
    { change: 'm', capability: 'orders', text: delta({ modified: ['Z'] }) },
    { change: 'r', capability: 'orders', text: delta({ removed: ['Z'] }) }
  ]
  const { block } = checkJourneys(input({ journeys: [living(text)], specs: { orders: livingSpec(['A']) }, others }))
  assert.equal(block.rows[0].status, 'broken')
  assert.deepEqual(block.rows[0].changes, [])
})

test('checkJourneys (living): the row carries every field, with the journey in force as its file', () => {
  const text = simpleJourney('J', ['orders › Missing'])
  const { block } = checkJourneys(input({ journeys: [living(text)], specs: { orders: livingSpec(['A']) } }))
  assert.deepEqual(block.rows[0], {
    capability: 'journeys',
    journey: 'J',
    path: 'Main flow',
    step: 1,
    file: JOURNEYS_FILE,
    line: lineOf(text, '**Cites:**'),
    cites: { capability: 'orders', heading: 'Missing' },
    status: 'broken',
    to: null,
    changes: [],
    problem: false
  })
})

test('checkJourneys (living): rows are ordered by file, then line', () => {
  const a = simpleJourney('A', ['orders › M1', 'orders › M2'])
  const b = simpleJourney('B', ['orders › M3'])
  const { block } = checkJourneys(
    input({
      journeys: [
        living(b, 'openspec/specs/journeys/b/spec.md', 'journeys/b'),
        living(a, 'openspec/specs/journeys/a/spec.md', 'journeys/a')
      ],
      specs: { orders: livingSpec(['X']) }
    })
  )
  assert.deepEqual(
    block.rows.map(r => [r.file, r.cites.heading]),
    [
      ['openspec/specs/journeys/a/spec.md', 'M1'],
      ['openspec/specs/journeys/a/spec.md', 'M2'],
      ['openspec/specs/journeys/b/spec.md', 'M3']
    ]
  )
})

test('checkJourneys (living): a cite line in a spec outside the journeys capabilities is read as nothing', () => {
  const onboarding = simpleJourney('Onboard', ['orders › A'])
  const orders = livingSpec(['A']) + '\n- **Cites:** orders no separator\n'
  const { block } = checkJourneys(
    input({
      journeys: [living(onboarding, 'openspec/specs/journeys/onboarding/spec.md', 'journeys/onboarding')],
      specs: { orders }
    })
  )
  assert.equal(block.count, 1)
  assert.equal(block.cites, 1)
  assert.deepEqual(block.malformed, [])
  assert.deepEqual(block.rows, [])
})

test('checkJourneys (living): a malformed cite is reported with file and line and is not counted', () => {
  const text = simpleJourney('J', ['orders no separator', 'orders › A'])
  const { block, problems } = checkJourneys(input({ journeys: [living(text)], specs: { orders: livingSpec(['A']) } }))
  assert.equal(block.cites, 1)
  assert.equal(block.uncited, 0)
  assert.deepEqual(block.malformed, [{ file: JOURNEYS_FILE, line: lineOf(text, 'orders no separator'), reason: 'no separator' }])
  assert.deepEqual(problems, [])
})

test('checkJourneys (living): a step whose only cite is malformed counts as uncited', () => {
  const text = simpleJourney('J', ['orders no separator'])
  const { block } = checkJourneys(input({ journeys: [living(text)], specs: {} }))
  assert.equal(block.cites, 0)
  assert.equal(block.uncited, 1)
})

test('checkJourneys (living): no change means no problems and no touched, whatever the rows', () => {
  const text = simpleJourney('J', ['orders › Missing', 'ordres › A'])
  const { block, problems } = checkJourneys(input({ journeys: [living(text)], specs: { orders: livingSpec(['A']) } }))
  assert.deepEqual(problems, [])
  assert.deepEqual(block.touched, [])
  assert.equal(block.rows.length, 2)
})

test('checkJourneys (living): lines on the drift line are one per broken cite and one per malformed cite', () => {
  const text = journeyBlock('J', [
    {
      title: 'Main flow',
      steps: [
        { text: 'a', cites: ['orders › A'] },
        { text: 'b', cites: ['orders › Gone'] },
        { text: 'c', cites: ['orders bad cite'] }
      ]
    }
  ])
  const { block } = checkJourneys(input({ journeys: [living(text)], specs: { orders: livingSpec(['A']) } }))
  const broken = block.lines.filter(l => l.startsWith('JOURNEY BROKEN:'))
  const malformed = block.lines.filter(l => l.startsWith('JOURNEY MALFORMED:'))
  assert.equal(broken.length, 1)
  for (const part of ['J', 'Main flow', 'Gone', `${JOURNEYS_FILE}:${lineOf(text, 'orders › Gone')}`]) {
    assert.ok(broken[0].includes(part), part)
  }
  assert.match(broken[0], /\b2\b/)
  assert.equal(malformed.length, 1)
  assert.ok(malformed[0].includes('no separator'))
  assert.ok(malformed[0].includes(`${JOURNEYS_FILE}:${lineOf(text, 'orders bad cite')}`))
  assert.equal(block.lines.length, 2)
})

test('checkJourneys (living): a pending cite prints one JOURNEY PENDING line naming the change', () => {
  const text = simpleJourney('J', ['loyalty › New'])
  const other = { change: 'add-stamps', capability: 'loyalty', text: delta({ added: ['New'] }) }
  const { block } = checkJourneys(input({ journeys: [living(text)], specs: { loyalty: livingSpec(['Old']) }, others: [other] }))
  assert.equal(block.lines.length, 1)
  assert.ok(block.lines[0].startsWith('JOURNEY PENDING:'))
  assert.ok(block.lines[0].includes('add-stamps'))
  assert.ok(block.lines[0].includes('New'))
})

// ------------------------------------------- checkJourneys: against a change

const aJourney = simpleJourney('Journey A', ['orders › A'])

/** One living journey citing `orders › A` and an `orders` spec holding A and B. */
function against(deltas, extra = {}) {
  return checkJourneys(
    input({
      journeys: [living(extra.journeyText ?? aJourney)],
      specs: { orders: livingSpec(['A', 'B']), ...(extra.specs ?? {}) },
      others: extra.others ?? [],
      unread: extra.unread ?? [],
      change: chg(...deltas)
    })
  )
}

test('checkJourneys (change): a requirement the change does not touch reads ok and adds no row', () => {
  const { block, problems } = against([delta_('loyalty', delta({ modified: ['Z'] }))])
  assert.deepEqual(block.rows, [])
  assert.deepEqual(block.touched, [])
  assert.deepEqual(block.lines, [])
  assert.deepEqual(problems, [])
})

test('checkJourneys (change): a modified requirement reads modified, never a problem, and touches the journey once', () => {
  const { block, problems } = against([delta_('orders', delta({ modified: ['A'] }))])
  assert.equal(block.rows.length, 1)
  assert.equal(block.rows[0].status, 'modified')
  assert.equal(block.rows[0].problem, false)
  assert.deepEqual(problems, [])
  assert.deepEqual(block.touched, [{ capability: 'journeys', journey: 'Journey A', edited: null, steps: [{ path: 'Main flow', step: 1 }] }])
  const touched = block.lines.filter(l => l.startsWith('JOURNEY TOUCHED:'))
  assert.equal(touched.length, 1)
  assert.ok(touched[0].includes('Journey A'))
  assert.ok(touched[0].includes('Main flow'))
})

test('checkJourneys (change): two modified cites in one journey give one touched entry and one line', () => {
  const text = journeyBlock('J', [
    {
      title: 'Main flow',
      steps: [
        { text: 'one', cites: ['orders › A'] },
        { text: 'two', cites: [] },
        { text: 'three', cites: ['orders › B'] }
      ]
    }
  ])
  const { block } = against([delta_('orders', delta({ modified: ['A', 'B'] }))], { journeyText: text })
  assert.equal(block.touched.length, 1)
  assert.deepEqual(block.touched[0].steps, [
    { path: 'Main flow', step: 1 },
    { path: 'Main flow', step: 3 }
  ])
  assert.equal(block.touched[0].edited, null)
  const lines = block.lines.filter(l => l.startsWith('JOURNEY TOUCHED:'))
  assert.equal(lines.length, 1)
  assert.match(lines[0], /\b1\b/)
  assert.match(lines[0], /\b3\b/)
})

test('checkJourneys (change): a removed requirement reads orphaned and is a problem with the full line', () => {
  const { block, problems } = against([delta_('orders', delta({ removed: ['A'] }))])
  assert.equal(block.rows.length, 1)
  assert.equal(block.rows[0].status, 'orphaned')
  assert.equal(block.rows[0].problem, true)
  assert.equal(block.rows[0].to, null)
  assert.deepEqual(problems, [
    `journey cite orphaned: journeys › Journey A (Main flow, step 1) cites orders › A — ${JOURNEYS_FILE}:${lineOf(aJourney, '**Cites:**')}`
  ])
  assert.equal(block.touched.length, 1)
})

test('checkJourneys (change): a renamed requirement reads renamed, names the new heading and is a problem', () => {
  const { block, problems } = against([delta_('orders', delta({ renamed: [['A', 'B2']] }))])
  assert.equal(block.rows[0].status, 'renamed')
  assert.equal(block.rows[0].to, 'B2')
  assert.equal(block.rows[0].problem, true)
  assert.deepEqual(problems, [
    `journey cite renamed: journeys › Journey A (Main flow, step 1) cites orders › A, now B2 — ${JOURNEYS_FILE}:${lineOf(aJourney, '**Cites:**')}`
  ])
})

test('checkJourneys (change): problems are not repeated in lines', () => {
  const { block, problems } = against([delta_('orders', delta({ removed: ['A'] }))])
  assert.equal(problems.length, 1)
  for (const l of block.lines) {
    assert.ok(!l.startsWith('journey cite'))
    assert.ok(!l.includes(problems[0]))
  }
  assert.ok(block.lines.every(l => /^JOURNEY[S]? [A-Z]+:/.test(l)))
})

test('checkJourneys (change): the change adds the requirement and the journey that cites it', () => {
  const added = simpleJourney('Journey C', ['orders › C'])
  const { block, problems } = against(
    [delta_('orders', delta({ added: ['C'] })), delta_('journeys', delta({ added: [{ block: added }] }), DELTA_JOURNEYS_FILE)],
    {}
  )
  assert.deepEqual(block.rows, [])
  assert.deepEqual(problems, [])
  assert.equal(block.count, 2)
  const touched = block.touched.find(t => t.journey === 'Journey C')
  assert.deepEqual(touched, { capability: 'journeys', journey: 'Journey C', edited: 'added', steps: [] })
  assert.ok(block.lines.some(l => l.startsWith('JOURNEY TOUCHED:') && l.includes('Journey C')))
})

test('checkJourneys (change): a modified journey that follows a rename reads ok and no row names the old heading', () => {
  const edited = simpleJourney('Journey A', ['orders › B2'])
  const { block, problems } = against(
    [delta_('orders', delta({ renamed: [['A', 'B2']] })), delta_('journeys', delta({ modified: [{ block: edited }] }), DELTA_JOURNEYS_FILE)],
    {}
  )
  assert.deepEqual(block.rows, [])
  assert.deepEqual(problems, [])
  assert.deepEqual(
    block.touched.map(t => [t.journey, t.edited]),
    [['Journey A', 'modified']]
  )
})

test('checkJourneys (change): a modified journey without the removed cite is ready; its cites read from the delta', () => {
  const edited = simpleJourney('Journey A', [])
  const { block, problems } = against(
    [delta_('orders', delta({ removed: ['A'] })), delta_('journeys', delta({ modified: [{ block: edited }] }), DELTA_JOURNEYS_FILE)],
    {}
  )
  assert.deepEqual(problems, [])
  assert.deepEqual(block.rows, [])
  assert.equal(block.cites, 0)
  assert.equal(block.uncited, 1)
})

test('checkJourneys (change): a removed journey gives no row, whatever its cites', () => {
  const { block, problems } = against(
    [delta_('orders', delta({ removed: ['A'] })), delta_('journeys', delta({ removed: ['Journey A'] }), DELTA_JOURNEYS_FILE)],
    {}
  )
  assert.deepEqual(block.rows, [])
  assert.deepEqual(problems, [])
  assert.equal(block.count, 0)
  assert.deepEqual(block.touched, [{ capability: 'journeys', journey: 'Journey A', edited: 'removed', steps: [] }])
  assert.ok(block.lines.some(l => l.startsWith('JOURNEY TOUCHED:') && l.includes('Journey A')))
})

test('checkJourneys (change): a renamed journey keeps its cites and reads renamed', () => {
  const { block } = against(
    [delta_('orders', delta({ modified: ['A'] })), delta_('journeys', delta({ renamed: [['Journey A', 'Journey A2']] }), DELTA_JOURNEYS_FILE)],
    {}
  )
  assert.equal(block.count, 1)
  assert.equal(block.rows.length, 1)
  assert.equal(block.rows[0].status, 'modified')
  assert.equal(block.rows[0].journey, 'Journey A2')
  assert.equal(block.touched[0].edited, 'renamed')
})

test('checkJourneys (change): a journey renamed and then modified under its new heading reads renamed', () => {
  const edited = simpleJourney('Journey A2', ['orders › A'])
  const { block } = against(
    [
      delta_(
        'journeys',
        delta({ renamed: [['Journey A', 'Journey A2']], modified: [{ block: edited }] }),
        DELTA_JOURNEYS_FILE
      )
    ],
    {}
  )
  assert.equal(block.count, 1)
  assert.equal(block.touched.length, 1)
  assert.equal(block.touched[0].journey, 'Journey A2')
  assert.equal(block.touched[0].edited, 'renamed')
})

test('checkJourneys (change): a MODIFIED journey with no living block is read from the delta', () => {
  const edited = simpleJourney('Journey Ghost', ['orders › A'])
  const { block, problems } = against([delta_('journeys', delta({ modified: [{ block: edited }] }), DELTA_JOURNEYS_FILE)], {})
  assert.equal(block.count, 2)
  assert.deepEqual(problems, [])
  const t = block.touched.find(x => x.journey === 'Journey Ghost')
  assert.equal(t.edited, 'modified')
})

test('checkJourneys (change): a broken or malformed cite in a journey the change writes is a problem', () => {
  const added = journeyBlock('Journey W', [
    { title: 'Main flow', steps: [{ text: 'a', cites: ['orders › Nobody wrote this', 'orders no separator'] }] }
  ])
  // Lines are counted in the delta file, whose `## ADDED Requirements` header sits above the journey.
  const deltaText = delta({ added: [{ block: added }] })
  const { block, problems } = against([delta_('journeys', deltaText, DELTA_JOURNEYS_FILE)], {})
  const brokenLine = lineOf(deltaText, 'Nobody wrote this')
  assert.deepEqual(problems, [
    `journey cite broken: journeys › Journey W (Main flow, step 1) cites orders › Nobody wrote this — ${DELTA_JOURNEYS_FILE}:${brokenLine}`,
    `journey cite malformed: no separator — ${DELTA_JOURNEYS_FILE}:${lineOf(deltaText, 'orders no separator')}`
  ])
  assert.equal(block.rows.find(r => r.status === 'broken').problem, true)
  assert.equal(block.rows.find(r => r.status === 'broken').file, DELTA_JOURNEYS_FILE)
})

test('checkJourneys (change): a broken or malformed cite in a journey the change does not write adds no problem and one counting line', () => {
  const stale = journeyBlock('Journey S', [
    {
      title: 'Main flow',
      steps: [
        { text: 'a', cites: ['orders › Gone 1'] },
        { text: 'b', cites: ['orders › Gone 2'] },
        { text: 'c', cites: ['orders › Gone 3'] },
        { text: 'd', cites: ['orders bad'] }
      ]
    }
  ])
  const { block, problems } = against([delta_('loyalty', delta({ added: ['Z'] }))], { journeyText: stale })
  assert.deepEqual(problems, [])
  const lines = block.lines.filter(l => l.startsWith('JOURNEY BROKEN:'))
  assert.equal(lines.length, 1)
  assert.match(lines[0], /\b4\b/)
  assert.ok(lines[0].includes('interlock drift'))
  assert.ok(!block.lines.some(l => l.startsWith('JOURNEY MALFORMED:')))
  assert.equal(block.rows.filter(r => r.status === 'broken').every(r => r.problem === false), true)
  assert.equal(block.malformed.length, 1)
})

test('checkJourneys (change): modified and pending cites do not block, each row has problem false', () => {
  const added = simpleJourney('Journey W', ['loyalty › From elsewhere', 'orders › A'])
  const other = { change: 'add-stamps', capability: 'loyalty', text: delta({ added: ['From elsewhere'] }) }
  const { block, problems } = against(
    [delta_('orders', delta({ modified: ['A'] })), delta_('journeys', delta({ added: [{ block: added }] }), DELTA_JOURNEYS_FILE)],
    { others: [other], specs: { loyalty: livingSpec(['Other']) } }
  )
  assert.deepEqual(problems, [])
  const statuses = block.rows.filter(r => r.journey === 'Journey W').map(r => r.status)
  assert.deepEqual(statuses.sort(), ['modified', 'pending'])
  assert.ok(block.rows.every(r => r.problem === false))
  assert.ok(block.lines.some(l => l.startsWith('JOURNEY PENDING:') && l.includes('add-stamps')))
})

test('checkJourneys (change): touched counts an added journey with edited added and a journey cited by modified cites with edited null', () => {
  const added = simpleJourney('Journey N', ['orders › B'])
  const { block } = against(
    [delta_('orders', delta({ modified: ['A'] })), delta_('journeys', delta({ added: [{ block: added }] }), DELTA_JOURNEYS_FILE)],
    {}
  )
  assert.deepEqual(
    block.touched.map(t => [t.journey, t.edited]).sort(),
    [
      ['Journey A', null],
      ['Journey N', 'added']
    ]
  )
})

test('checkJourneys (change): an orphaned row lists a touched journey whose steps name the cite', () => {
  const { block } = against([delta_('orders', delta({ removed: ['A'] }))])
  assert.deepEqual(block.touched[0].steps, [{ path: 'Main flow', step: 1 }])
})

// ---------------------------------------------------------------- unread

test('checkJourneys: unread entries pass through and print one JOURNEY UNREAD line each', () => {
  const unread = [{ file: 'openspec/specs/orders/spec.md', reason: 'EISDIR' }]
  const text = simpleJourney('J', ['orders › A'])
  const { block, problems } = checkJourneys(input({ journeys: [living(text)], specs: { orders: null }, unread }))
  assert.ok(block.unread.some(u => u.file === unread[0].file && u.reason === 'EISDIR'))
  assert.deepEqual(block.rows, [])
  assert.deepEqual(problems, [])
  const lines = block.lines.filter(l => l.startsWith('JOURNEY UNREAD:'))
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes(unread[0].file))
  assert.ok(lines[0].includes('EISDIR'))
  assert.ok(lines[0].includes('its cites were not checked'))
})

test('checkJourneys: an unreadable journeys spec is present, named, and blocks nothing', () => {
  const unread = [{ file: JOURNEYS_FILE, reason: 'EACCES' }]
  const { block, problems } = checkJourneys(input({ journeys: [], unread, change: chg() }))
  assert.equal(block.checked, true)
  assert.equal(block.present, true)
  assert.deepEqual(block.unread, unread)
  assert.ok(block.lines.some(l => l.startsWith('JOURNEY UNREAD:') && l.includes(JOURNEYS_FILE)))
  assert.deepEqual(problems, [])
})

test('checkJourneys: an unreadable delta of another change withholds only the rows it decides', () => {
  const text = journeyBlock('J', [
    { title: 'Main flow', steps: [{ text: 'a', cites: ['orders › A'] }, { text: 'b', cites: ['orders › Z'] }] }
  ])
  const unread = [{ file: 'openspec/changes/other/specs/orders/spec.md', reason: 'EISDIR' }]
  const { block, problems } = checkJourneys(
    input({
      journeys: [living(text)],
      specs: { orders: livingSpec(['A']) },
      others: [{ change: 'other', capability: 'orders', text: null }],
      unread,
      change: chg(delta_('orders', delta({ removed: ['A'] })))
    })
  )
  assert.deepEqual(
    block.rows.map(r => [r.cites.heading, r.status]),
    [['A', 'orphaned']]
  )
  assert.equal(problems.length, 1)
  assert.ok(problems[0].startsWith('journey cite orphaned:'))
  assert.ok(block.unread.some(u => u.file === unread[0].file))
})

test('checkJourneys: with no journeys source, present is false and everything else is empty', () => {
  const { block, problems } = checkJourneys(input({ journeys: [], change: chg(delta_('orders', delta({ added: ['C'] }))) }))
  assert.equal(block.checked, true)
  assert.equal(block.reason, null)
  assert.equal(block.present, false)
  assert.deepEqual([block.count, block.cites, block.uncited], [0, 0, 0])
  for (const k of ['rows', 'touched', 'malformed', 'unread', 'lines']) assert.deepEqual(block[k], [], k)
  assert.deepEqual(problems, [])
})

test('checkJourneys: a change that adds the first journeys capability makes present true', () => {
  const added = simpleJourney('First', ['orders › C'])
  const { block } = checkJourneys(
    input({
      journeys: [],
      specs: { orders: livingSpec(['A']) },
      change: chg(delta_('orders', delta({ added: ['C'] })), delta_('journeys', delta({ added: [{ block: added }] }), DELTA_JOURNEYS_FILE))
    })
  )
  assert.equal(block.present, true)
  assert.equal(block.count, 1)
  assert.equal(block.cites, 1)
  assert.deepEqual(block.rows, [])
})

// ------------------------------------------------------------- bounded text

test('printed text: one line, no control character, no backtick, cut with … — and the row keeps the raw heading', () => {
  const tail = 'x'.repeat(300)
  const heading = `Odd \u001b[31m heading with \`code span\` ${tail}`
  const j = simpleJourney('Journey A', [`orders › ${heading}`])
  const { block, problems } = checkJourneys(
    input({
      journeys: [living(j)],
      specs: { orders: livingSpec([heading]) },
      change: chg(delta_('orders', delta({ removed: [heading] })))
    })
  )
  assert.equal(problems.length, 1)
  const entry = problems[0]
  assert.ok(entry.startsWith('journey cite orphaned:'))
  assert.ok(!entry.includes('\n'))
  assert.ok(!CONTROL.test(entry))
  assert.ok(!entry.includes('`'))
  assert.ok(entry.includes('…'))
  assert.ok(!entry.includes(tail))
  assert.equal(block.rows[0].cites.heading, heading)
  for (const l of block.lines) {
    assert.ok(!l.includes('\n'))
    assert.ok(!CONTROL.test(l))
    assert.ok(!l.includes('`'))
  }
})

test('printed text: whitespace in a cleaned value is folded, and a short value is not cut', () => {
  const j = simpleJourney('Journey A', ['orders › Spaced   `x`   heading'])
  const { problems } = checkJourneys(
    input({
      journeys: [living(j)],
      specs: { orders: livingSpec(['Spaced   `x`   heading']) },
      change: chg(delta_('orders', delta({ removed: ['Spaced   `x`   heading'] })))
    })
  )
  assert.ok(problems[0].includes('orders › Spaced x heading —'))
  assert.ok(!problems[0].includes('…'))
})
