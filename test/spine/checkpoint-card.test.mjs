// The spec checkpoint card (make-the-run-surfaces-interactive, spec
// spec/checkpoint-card requirements 1 and 2, design D5, D7, D12): one pure
// renderer whose questions and outcome titles are the checkpoint document's, and
// whose printed commands are all ones the plugin ships.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { NOT_OBSERVED, OUTCOMES, QUESTIONS, checkpointCard } from '../../lib/checkpoint-card.mjs'
import { firstUnknownFlag, leafOf } from '../../lib/cli-flags.mjs'
import { cardRows } from '../../lib/depends.mjs'
import { printedCommands } from '../../lib/run-actions.mjs'
import { walkModule } from '../helpers/module-walk.mjs'

// Imported dynamically, so a missing session-advice module fails the cases that
// read it by name instead of failing the file before any case runs.
const advice = await import('../../lib/session-advice.mjs').then(mod => ({ mod }), error => ({ error }))
const adviceModule = () => {
  assert.ok(!advice.error, `lib/session-advice.mjs does not load: ${advice.error && advice.error.message}`)
  return advice.mod
}

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const DOC = readFileSync(join(ROOT, 'docs', '02-the-checkpoint.md'), 'utf8')

const FINDINGS = '.claude/metrics/review-artifacts-add-the-thing-20261106-101500.json'
const FIELDS = {
  change: 'add-the-thing',
  artifacts: [
    { id: 'proposal', path: 'openspec/changes/add-the-thing/proposal.md', status: 'present' },
    { id: 'design', path: 'openspec/changes/add-the-thing/design.md', status: 'present' },
    { id: 'tasks', path: 'openspec/changes/add-the-thing/tasks.md', status: 'present' },
    { id: 'specs', path: 'openspec/changes/add-the-thing/specs', status: 'present' }
  ],
  ledger: 'ledger: 3 rows, 1 needs_human',
  ledgerRows: [{ id: 'D3', question: 'Is the cap ours to choose?' }],
  validate: 'validate: ok',
  gate: 'gate: 1 blocker, 0 warnings',
  findings: FINDINGS
}

const textOf = lines => lines.map(line => line.text).join('\n')

// --- the checkpoint document, read ----------------------------------------

/** The lines of the section a `## ` heading opens, up to the next `## ` heading. */
function section(heading) {
  const lines = DOC.split('\n')
  const start = lines.findIndex(line => line === `## ${heading}`)
  assert.ok(start >= 0, `docs/02-the-checkpoint.md has no "## ${heading}" heading`)
  const end = lines.findIndex((line, i) => i > start && line.startsWith('## '))
  return lines.slice(start + 1, end < 0 ? lines.length : end)
}

/** The cells of the "The one question" column of the table under `## The ten-minute pass`. */
function documentQuestions() {
  const rows = section('The ten-minute pass')
    .filter(line => line.startsWith('|'))
    .map(line => line.split('|').slice(1, -1).map(cell => cell.trim()))
  const column = rows[0].indexOf('The one question')
  assert.ok(column >= 0, `no "The one question" column in ${rows[0].join(' | ')}`)
  return rows.slice(2).map(row => row[column])
}

/** The four bold lead-ins under `## When it looks wrong`, then the heading `## When it looks right`. */
function documentTitles() {
  const leads = section('When it looks wrong')
    .map(line => line.match(/^\*\*([^*]+?)\.\*\*/))
    .filter(Boolean)
    .map(match => match[1])
  section('When it looks right')
  return [...leads, 'When it looks right']
}

/** A message naming each entry one list holds and the other does not. */
function differences(label, ours, theirs) {
  return [
    ...ours.filter(x => !theirs.includes(x)).map(x => `${label}: the module carries "${x}", the document does not print it`),
    ...theirs.filter(x => !ours.includes(x)).map(x => `${label}: the document prints "${x}", the module does not carry it`)
  ]
}

test('the questions are the checkpoint document\'s table cells, both ways and in order', () => {
  const ours = QUESTIONS.map(q => q.question)
  const theirs = documentQuestions()
  assert.deepEqual(differences('question', ours, theirs), [])
  assert.deepEqual(ours, theirs)
  assert.ok(theirs.length >= 4)
})

test('the five outcome titles are the four bold lead-ins then the looks-right heading, both ways and in order', () => {
  const ours = OUTCOMES.map(o => o.title)
  const theirs = documentTitles()
  assert.equal(theirs.length, 5, theirs.join(' | '))
  assert.deepEqual(differences('outcome', ours, theirs), [])
  assert.deepEqual(ours, theirs)
})

test('the differences helper names a title or a question either side lacks', () => {
  assert.deepEqual(differences('outcome', ['a', 'b'], ['a', 'c']), [
    'outcome: the module carries "b", the document does not print it',
    'outcome: the document prints "c", the module does not carry it'
  ])
})

// --- the card ---------------------------------------------------------------

test('the same fields render the same keyed lines, artifacts first and the five outcomes last', () => {
  const card = checkpointCard(FIELDS)
  assert.deepEqual(checkpointCard(FIELDS), card)
  assert.deepEqual(card.map(line => line.key), [
    'checkpoint-artifact-proposal',
    'checkpoint-artifact-design',
    'checkpoint-artifact-tasks',
    'checkpoint-artifact-specs',
    'checkpoint-ledger',
    'checkpoint-ledger-row-D3',
    'checkpoint-validate',
    'checkpoint-gate',
    'checkpoint-findings',
    'checkpoint-outcome-1',
    'checkpoint-outcome-2',
    'checkpoint-outcome-3',
    'checkpoint-outcome-4',
    'checkpoint-outcome-5',
    // session-advice: "The card SHALL print the published session suggestion
    // for the run after the outcome that starts it".
    'checkpoint-session'
  ])
  const byKey = new Map(card.map(line => [line.key, line.text]))
  QUESTIONS.forEach((q, i) => {
    const art = FIELDS.artifacts[i]
    const text = byKey.get(`checkpoint-artifact-${q.id}`)
    assert.ok(text.includes(art.path) && text.includes(art.status) && text.includes(q.question), text)
  })
  assert.equal(byKey.get('checkpoint-ledger'), FIELDS.ledger)
  assert.equal(byKey.get('checkpoint-validate'), FIELDS.validate)
  assert.equal(byKey.get('checkpoint-gate'), FIELDS.gate)
  assert.ok(byKey.get('checkpoint-ledger-row-D3').includes('D3') && byKey.get('checkpoint-ledger-row-D3').includes(FIELDS.ledgerRows[0].question))
  assert.ok(byKey.get('checkpoint-findings').includes(FINDINGS))
  OUTCOMES.forEach((o, i) => assert.ok(byKey.get(`checkpoint-outcome-${i + 1}`).startsWith(o.title)))
  assert.ok(!/may ship|ready to ship|safe to ship|passes|cleared/i.test(textOf(card)), 'no line states a verdict')
})

test('a field that was not passed reads not observed, never a zero or a pass', () => {
  const { ledger, gate, findings, ...rest } = FIELDS
  const card = checkpointCard({ ...rest, artifacts: [{ id: 'proposal', path: 'p.md' }] })
  const byKey = new Map(card.map(line => [line.key, line.text]))
  assert.ok(byKey.get('checkpoint-ledger').includes(NOT_OBSERVED))
  assert.ok(byKey.get('checkpoint-gate').includes(NOT_OBSERVED))
  assert.ok(byKey.get('checkpoint-findings').includes(NOT_OBSERVED))
  assert.ok(byKey.get('checkpoint-artifact-proposal').includes('p.md'))
  assert.ok(byKey.get('checkpoint-artifact-proposal').includes(NOT_OBSERVED), 'a path with no status reads not observed')
  assert.ok(byKey.get('checkpoint-artifact-design').includes(NOT_OBSERVED))
  for (const bad of [undefined, null, 3, 'x', [], {}]) {
    const lines = checkpointCard(bad)
    // The trailing one is the session suggestion line (session-advice: "The card
    // SHALL print the published session suggestion for the run after the outcome
    // that starts it"), which takes no field and so is drawn for any fields.
    assert.equal(lines.length, 4 + 1 + 1 + 1 + 1 + 5 + 1, `fields ${JSON.stringify(bad)} still draw a card`)
    assert.equal(new Map(lines.map(l => [l.key, l.text])).get('checkpoint-validate').includes(NOT_OBSERVED), true)
  }
})

// --- the commands the card prints ----------------------------------------------

const EXPECTED = [
  '/interlock:spec',
  'interlock validate add-the-thing',
  `/interlock:review-artifacts add-the-thing --since ${FINDINGS}`,
  '/interlock:ship add-the-thing'
]

test('printedCommands over the card returns exactly the four commands, each one time, in print order', () => {
  assert.deepEqual(printedCommands(textOf(checkpointCard(FIELDS))), EXPECTED)
})

test('each send-back prints the bare skill and no record line (decision D6)', () => {
  const [one, two] = checkpointCard(FIELDS).filter(line => line.key.startsWith('checkpoint-outcome-')).slice(0, 2)
  for (const line of [one, two]) {
    assert.deepEqual(printedCommands(line.text), ['/interlock:spec'], line.text)
    assert.doesNotMatch(line.text, /autonomy record|human-override/, line.text)
  }
  assert.doesNotMatch(textOf(checkpointCard(FIELDS)), /human-override/, 'no outcome prints the override line')
})

test('with no findings file the blockers outcome prints no command and says none was observed', () => {
  const { findings, ...rest } = FIELDS
  const card = checkpointCard(rest)
  const blockers = card.find(line => line.key === 'checkpoint-outcome-4')
  assert.deepEqual(printedCommands(blockers.text), [])
  assert.ok(blockers.text.includes('no findings file was observed'), blockers.text)
  assert.deepEqual(printedCommands(textOf(card)), [EXPECTED[0], EXPECTED[1], EXPECTED[3]])
})

test('no change name, or a name that cannot sit in a command, prints no command that takes one', () => {
  for (const change of [undefined, '', 'has space', 'a`b', 'x<y>', 3]) {
    const text = textOf(checkpointCard({ ...FIELDS, change }))
    assert.deepEqual(printedCommands(text), [EXPECTED[0]], String(change))
    assert.ok(!/[<>]/.test(text), String(change))
  }
  const unusable = textOf(checkpointCard({ ...FIELDS, findings: 'a path with spaces.json' }))
  assert.ok(!printedCommands(unusable).some(line => line.startsWith('/interlock:review-artifacts')))
})

test('no printed line holds an angle bracket, and no command holds a placeholder', () => {
  for (const fields of [FIELDS, {}, { ...FIELDS, findings: undefined }]) {
    const card = checkpointCard(fields)
    for (const line of card) assert.ok(!/[<>]/.test(line.text), line.text)
    for (const command of printedCommands(textOf(card))) assert.ok(!/[<>]/.test(command), command)
  }
})

test('each /interlock: line names a skill directory the plugin ships', () => {
  const skills = printedCommands(textOf(checkpointCard(FIELDS))).filter(line => line.startsWith('/interlock:'))
  assert.ok(skills.length >= 3)
  for (const line of skills) {
    const name = line.slice('/interlock:'.length).split(/\s/)[0]
    assert.ok(existsSync(join(ROOT, 'skills', name, 'SKILL.md')), `${line}: no skills/${name}/SKILL.md`)
  }
})

/** The leaf and flags of an `interlock …` line, read as the CLI reads its argv. */
function argvOf(line) {
  const tokens = line.split(/\s+/).slice(1)
  const flags = {}
  const positional = []
  for (const token of tokens) {
    if (token.startsWith('--')) flags[token.slice(2)] = true
    else positional.push(token)
  }
  return { positional, flags }
}

test('each interlock line is accepted by the CLI\'s own verb and flag inventory', () => {
  const lines = printedCommands(textOf(checkpointCard(FIELDS))).filter(line => line.startsWith('interlock '))
  assert.deepEqual(lines, [EXPECTED[1]])
  for (const line of lines) {
    const { positional, flags } = argvOf(line)
    assert.ok(leafOf(positional), `${line}: the inventory knows no such verb`)
    assert.equal(firstUnknownFlag(positional, flags), null, `${line}: a flag the leaf does not accept`)
  }
  // The inventory check can fail: a verb or a flag it does not hold is refused.
  assert.equal(leafOf(['not-a-verb']), null)
  assert.ok(firstUnknownFlag(['autonomy', 'record', 'spec'], { 'no-such-flag': true }))
})

test('the override record line a person may type still exits 0 against a scratch state home', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'checkpoint-card-'))
  try {
    const { positional, flags } = argvOf('interlock autonomy record spec --human-override')
    const argv = [...positional, ...Object.keys(flags).map(name => `--${name}`), '--state-home', scratch, '--root', scratch]
    const run = spawnSync(process.execPath, [join(ROOT, 'cli', 'interlock'), ...argv], { cwd: scratch, encoding: 'utf8' })
    assert.equal(run.status, 0, run.stderr)
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
})

test('the module is pure: no node: module, no bare specifier, nothing but itself and the session table\'s reader in its import walk', () => {
  // session-advice (spec/checkpoint-card, "One line is neither a passed field
  // nor a title of the document"): the card imports the session table's one
  // reader, and the walk widens by that reader and the two modules it imports.
  const entry = join(ROOT, 'lib', 'checkpoint-card.mjs')
  const { files, problems } = walkModule(entry, ROOT)
  assert.deepEqual(problems, [], problems.join('\n'))
  assert.equal(files[0], entry)
  assert.deepEqual(
    files.map(f => f.slice(ROOT.length + 1)).sort(),
    ['lib/checkpoint-card.mjs', 'lib/host/effort.mjs', 'lib/limits.mjs', 'lib/session-advice.mjs']
  )
  const source = readFileSync(entry, 'utf8')
  for (const token of ['process.', 'Date', 'readFileSync', 'import(', 'globalThis']) {
    assert.ok(!source.includes(token), `lib/checkpoint-card.mjs contains ${token}`)
  }
})

// --- the session suggestion line (session-advice) ---------------------------------

test('the card ends with the session suggestion line, after the fifth outcome, in the words suggest ship prints', () => {
  const { adviceLine, resolveAdvice, formatAdvice } = adviceModule()
  for (const fields of [FIELDS, {}, undefined]) {
    const card = checkpointCard(fields)
    const last = card.at(-1)
    assert.equal(last.key, 'checkpoint-session')
    assert.equal(card.at(-2).key, 'checkpoint-outcome-5')
    assert.equal(last.text, adviceLine('ship'))
    assert.equal(last.text, formatAdvice(resolveAdvice('ship', {})).split('\n')[0])
  }
})

test('the session suggestion line offers no command and observes nothing', () => {
  const card = checkpointCard(FIELDS)
  const last = card.at(-1)
  assert.equal(last.key, 'checkpoint-session')
  assert.deepEqual(printedCommands(last.text), [])
  assert.deepEqual(printedCommands(textOf(card)), EXPECTED, 'the line adds nothing to the printed commands')
  assert.ok(!last.text.includes('this session'), last.text)
  assert.ok(!last.text.includes(NOT_OBSERVED), last.text)
})

// --- builds-on rows (change `say-what-a-change-waits-for`, spec `checkpoint-card`) ---

const result = (parts = {}) => ({ change: 'beta', bases: [], undeclared: [], errors: [], problems: [], ...parts })
const base = (parts = {}) => ({ change: 'alpha', state: 'open', moved: { changed: [], added: [], removed: [] }, why: 'it adds the colour', tasks: { total: 7, done: 0, remaining: 7 }, recordedAt: '2026-12-01T00:00:00.000Z', ...parts })
const keysOf = card => card.map(line => line.key)

test('an open base is one builds-on row between the validate line and the gate line', () => {
  const rows = cardRows(result({ bases: [base()] }))
  assert.equal(rows.length, 1)
  assert.match(rows[0], /^builds on: alpha · open · unchanged — it adds the colour$/)
  const card = checkpointCard({ ...FIELDS, buildsOn: rows })
  const keys = keysOf(card)
  assert.equal(keys.filter(k => k.startsWith('checkpoint-builds-on-')).length, 1)
  assert.equal(keys.indexOf('checkpoint-builds-on-1'), keys.indexOf('checkpoint-validate') + 1)
  assert.equal(keys.indexOf('checkpoint-gate'), keys.indexOf('checkpoint-builds-on-1') + 1)
  assert.equal(new Map(card.map(l => [l.key, l.text])).get('checkpoint-builds-on-1'), rows[0], 'printed as passed')
})

test('a card with no rows is line for line the card it was', () => {
  const plain = checkpointCard(FIELDS)
  assert.deepEqual(checkpointCard({ ...FIELDS, buildsOn: [] }), plain)
  assert.deepEqual(checkpointCard({ ...FIELDS, buildsOn: undefined }), plain)
  assert.deepEqual(checkpointCard({ ...FIELDS, buildsOn: [cardRows(result())[0]].filter(Boolean) }), plain, 'a change with nothing to say has no row')
  assert.ok(!keysOf(plain).some(k => k.startsWith('checkpoint-builds-on-')))
  assert.deepEqual(cardRows(result()), [])
})

test('an unreadable record is one row with a fixed reason', () => {
  const rows = cardRows(result({ errors: [{ code: 'unreadable', message: 'DEPENDS RECORD UNREADABLE: not valid JSON — restore the record' }] }))
  assert.deepEqual(rows, ['builds on: the record could not be read (not valid JSON)'])
  assert.equal(keysOf(checkpointCard({ ...FIELDS, buildsOn: rows })).filter(k => k.startsWith('checkpoint-builds-on-')).length, 1)
})

test('each other finding is a row of its own, in order', () => {
  const rows = cardRows(
    result({
      bases: [
        base({ state: 'built', moved: { changed: ['specs/widgets/spec.md'], added: [], removed: [] } }),
        base({ change: 'delta', state: 'missing', moved: null, tasks: null })
      ],
      undeclared: [{ change: 'gamma', targets: [{ capability: 'widgets', requirement: 'A widget SHALL have a colour', operation: 'MODIFIED' }] }],
      errors: [{ code: 'cycle', message: 'DEPENDS CYCLE: beta → epsilon → beta — a person drops one edge' }]
    })
  )
  assert.equal(rows.length, 4)
  assert.match(rows[0], /^builds on: alpha · built · moved \(specs\/widgets\/spec\.md\)/)
  assert.match(rows[1], /^builds on: delta · missing · movement unknown/)
  assert.match(rows[2], /^cycle: beta → epsilon → beta/)
  assert.match(rows[3], /^undeclared base: gamma \(widgets › A widget SHALL have a colour\)/)
  const keys = keysOf(checkpointCard({ ...FIELDS, buildsOn: rows }))
  assert.deepEqual(keys.filter(k => k.startsWith('checkpoint-builds-on-')), [1, 2, 3, 4].map(n => `checkpoint-builds-on-${n}`))
})

test('a reason holding a code span prints no command and no backtick', () => {
  const rows = cardRows(result({ bases: [base({ why: 'run `/interlock:ship alpha` first' })] }))
  assert.ok(!rows.join('\n').includes('`'), rows.join('\n'))
  const withRows = textOf(checkpointCard({ ...FIELDS, buildsOn: rows }))
  assert.deepEqual(printedCommands(withRows), printedCommands(textOf(checkpointCard(FIELDS))))
  assert.deepEqual(printedCommands(withRows), EXPECTED)
})

test('an undeclared base whose requirement opens with a backticked command prints the title without backticks', () => {
  const rows = cardRows(
    result({ undeclared: [{ change: 'gamma', targets: [{ capability: 'cli', requirement: '`interlock ship <change>` SHALL halt', operation: 'MODIFIED' }] }] })
  )
  assert.ok(!rows[0].includes('`'), rows[0])
  assert.match(rows[0], /interlock ship <change> SHALL halt/)
  const text = textOf(checkpointCard({ ...FIELDS, buildsOn: rows }))
  assert.deepEqual(printedCommands(text), EXPECTED)
})
