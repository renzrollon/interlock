// `interlock checkpoint <change>`: the spec checkpoint card, printed from the
// change's own files.
//
// spec/checkpoint-card, "interlock checkpoint <change> SHALL print the card in
// any session, from the change's own files, and SHALL only read". The renderer is
// pinned in checkpoint-card.test.mjs; these tests run the real binary against a
// fixture root and assert on stdout, the JSON fields and the exit status, and that
// no file under the root or the state home was created or changed.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { QUESTIONS, OUTCOMES } from '../../lib/checkpoint-card.mjs'
import { recordBase } from '../../lib/depends.mjs'
import { findingId } from '../../lib/findings.mjs'
import { serializeLedger } from '../../lib/ledger.mjs'
import { printedCommands } from '../../lib/run-actions.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = join(ROOT, 'cli', 'interlock')

let tmp
before(() => {
  tmp = mkdtempSync(join(tmpdir(), 'interlock-checkpoint-cli-'))
})
after(() => {
  rmSync(tmp, { recursive: true, force: true })
})

let n = 0

/**
 * A repository root holding change `name`. `parts` leaves out what a test needs
 * absent: `design`, `ledger`, `findings`.
 */
function fixture(name, { design = true, ledger = true, findings = true } = {}) {
  const root = mkdtempSync(join(tmp, `root${n++}-`))
  const change = join(root, 'openspec', 'changes', name)
  mkdirSync(join(change, 'specs', 'thing'), { recursive: true })
  writeFileSync(join(change, 'proposal.md'), '# P\nwhy\n')
  if (design) writeFileSync(join(change, 'design.md'), '# D\nhow\n')
  writeFileSync(join(change, 'tasks.md'), '- [ ] 1.1 scaffold\n- [ ] 1.2 wire\n')
  writeFileSync(join(change, 'specs', 'thing', 'spec.md'), '# S\n')
  if (ledger) {
    writeFileSync(
      join(change, 'decisions.md'),
      serializeLedger(name, [
        { id: 'D3', question: 'Which store holds the sessions?', class: 'needs_human', resolution: '', evidence: '' },
        { id: 'D1', question: 'Name the module', class: 'agent_resolved', resolution: 'checkpoint-cli', evidence: 'design.md D1' }
      ])
    )
  }
  const metrics = join(root, '.claude', 'metrics')
  mkdirSync(metrics, { recursive: true })
  if (findings) {
    // An older file, the newest, and one of a change whose name starts with this one.
    writeFileSync(join(metrics, `review-artifacts-${name}-20261105-090000.json`), JSON.stringify({ dimension: 'artifacts', findings: [] }))
    writeFileSync(
      join(metrics, `review-artifacts-${name}-20261106-101500.json`),
      JSON.stringify({
        dimension: 'artifacts',
        // `line` cites the blocker: an uncited artifact blocker is malformed (review/evidence-gate).
        findings: [{ severity: 'blocker', file: 'design.md', line: 3, title: 'A decision with no owner', description: 'd' }]
      })
    )
    writeFileSync(join(metrics, `review-artifacts-${name}-more-20261107-120000.json`), JSON.stringify({ dimension: 'artifacts', findings: [] }))
  }
  return { root, change }
}

// The session that runs the suite may be connected to Remote Control, so every
// run removes the connection value unless the test gives one.
function exec(args, cwd, bridge) {
  const env = { ...process.env }
  delete env.CLAUDE_CODE_BRIDGE_SESSION_ID
  if (bridge !== undefined) env.CLAUDE_CODE_BRIDGE_SESSION_ID = bridge
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, env, encoding: 'utf8', input: '' })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

/** Every file under `dir` with its size, mtime and bytes. */
function snapshot(dir) {
  const out = {}
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      const p = join(d, e.name)
      if (e.isDirectory()) walk(p)
      else out[p] = `${statSync(p).mtimeMs}:${readFileSync(p, 'utf8')}`
    }
  }
  walk(dir)
  return out
}

test('a change at its checkpoint prints its card and changes nothing', () => {
  const name = 'add-the-thing'
  const { root } = fixture(name)
  const home = mkdtempSync(join(tmp, 'home-'))
  const before = { root: snapshot(root), home: snapshot(home) }
  const r = exec(['checkpoint', name, '--root', root, '--state-home', home], tmp)
  assert.equal(r.code, 0, r.stderr)
  assert.deepEqual({ root: snapshot(root), home: snapshot(home) }, before, 'no file was created or changed')

  const lines = r.stdout.split('\n')
  for (const [i, file] of ['proposal.md', 'design.md', 'tasks.md', 'specs/'].entries()) {
    const line = lines.find(l => l.includes(`openspec/changes/${name}/${file}`))
    assert.ok(line, `${file} is listed`)
    assert.ok(line.includes('present'), line)
    assert.ok(line.includes(QUESTIONS[i].question), `${file} sits beside its question: ${line}`)
  }
  const ledger = lines.findIndex(l => l.startsWith('ledger:'))
  assert.ok(ledger >= 0 && /needs_human/.test(lines[ledger]), lines[ledger])
  assert.ok(lines[ledger + 1].includes('D3') && lines[ledger + 1].includes('Which store holds the sessions?'), 'the needs_human row follows its line')
  assert.ok(!lines.some(l => l.includes('D1 —')), 'an agent_resolved row is not listed')
  assert.ok(lines.some(l => l.startsWith('validate:') && /READY/.test(l)))
  assert.ok(lines.some(l => l.startsWith('gate:') && /blocker 1/.test(l) && /blocked/.test(l)))
  assert.ok(
    lines.some(l => l === `findings file: .claude/metrics/review-artifacts-${name}-20261106-101500.json`),
    'the newest file for this change, not a longer name that starts with it'
  )
  for (const outcome of OUTCOMES) assert.ok(r.stdout.includes(outcome.title), `outcome: ${outcome.title}`)
  assert.deepEqual(printedCommands(r.stdout), [
    '/interlock:spec',
    `interlock validate ${name}`,
    `/interlock:review-artifacts ${name} --since .claude/metrics/review-artifacts-${name}-20261106-101500.json`,
    `/interlock:ship ${name}`
  ])
  assert.ok(!/[<>]/.test(printedCommands(r.stdout).join('\n')), 'no printed command holds a placeholder')
})

test('--json prints the fields the card was rendered from', () => {
  const name = 'add-the-thing'
  const { root } = fixture(name)
  const r = exec(['checkpoint', name, '--root', root, '--json'], tmp)
  assert.equal(r.code, 0, r.stderr)
  const fields = JSON.parse(r.stdout)
  assert.equal(fields.change, name)
  assert.deepEqual(
    fields.artifacts.map(a => [a.id, a.status]),
    [['proposal', 'present'], ['design', 'present'], ['tasks', 'present'], ['specs', 'present']]
  )
  assert.deepEqual(fields.ledgerRows, [{ id: 'D3', question: 'Which store holds the sessions?' }])
  assert.equal(fields.findings, `.claude/metrics/review-artifacts-${name}-20261106-101500.json`)
  for (const key of ['ledger', 'validate', 'gate']) assert.equal(typeof fields[key], 'string', key)
})

test('a journeys check that could not read a source is said on the validate line, and a whole check adds nothing', () => {
  const name = 'add-the-thing'
  const plain = exec(['checkpoint', name, '--root', fixture(name).root], tmp)
  assert.ok(plain.stdout.split('\n').includes(`validate: READY — ${name}: 2 of 2 task(s) remaining`), plain.stdout)

  const { root } = fixture(name)
  mkdirSync(join(root, 'openspec', 'specs', 'journeys'), { recursive: true })
  writeFileSync(
    join(root, 'openspec', 'specs', 'journeys', 'spec.md'),
    '### Requirement: Journey — a person acts\nA person SHALL act.\n\n#### Scenario: Main flow\n- **GIVEN** a person\n- **WHEN** the person takes these steps in order\n  1. Uses a gadget.\n     - **Cites:** gadget › Gadget list\n- **THEN** done\n'
  )
  // A directory where the cited capability's spec should be: its cite is not checked.
  mkdirSync(join(root, 'openspec', 'specs', 'gadget', 'spec.md'), { recursive: true })

  const r = exec(['checkpoint', name, '--root', root], tmp)
  assert.equal(r.code, 0, r.stderr)
  const line = r.stdout.split('\n').find(l => l.startsWith('validate:'))
  assert.ok(line.startsWith(`validate: READY — ${name}: 2 of 2 task(s) remaining · JOURNEY UNREAD: openspec/specs/gadget/spec.md`), line)

  const fields = JSON.parse(exec(['checkpoint', name, '--root', root, '--json'], tmp).stdout)
  assert.ok(fields.validate.includes(' · JOURNEY UNREAD: openspec/specs/gadget/spec.md'), fields.validate)
})

test('a change that does not resolve names the open changes and exits 1, with --json an error and candidates', () => {
  const { root } = fixture('add-the-thing')
  const r = exec(['checkpoint', 'nope', '--root', root], tmp)
  assert.equal(r.code, 1)
  assert.match(r.stderr, /"nope" not found/)
  assert.match(r.stderr, /add-the-thing/)
  assert.equal(r.stdout, '')

  const j = exec(['checkpoint', 'nope', '--root', root, '--json'], tmp)
  assert.equal(j.code, 1)
  const body = JSON.parse(j.stdout)
  assert.match(body.error, /nope/)
  assert.deepEqual(body.candidates, ['add-the-thing'])
})

test('no ledger, no findings file and a missing design read as such and still exit 0', () => {
  const name = 'bare-change'
  const { root } = fixture(name, { design: false, ledger: false, findings: false })
  const before = snapshot(root)
  const r = exec(['checkpoint', name, '--root', root], tmp)
  assert.equal(r.code, 0, r.stderr)
  assert.deepEqual(snapshot(root), before)
  const lines = r.stdout.split('\n')
  assert.ok(lines.some(l => l.startsWith('ledger:') && /MISSING/.test(l)), 'the ledger line says missing as `interlock ledger` words it')
  assert.ok(lines.some(l => l.startsWith('gate:') && /no findings file/.test(l)))
  const design = lines.find(l => l.includes(`openspec/changes/${name}/design.md`))
  assert.ok(design && design.includes('missing') && design.includes(QUESTIONS[1].question), design)
  assert.ok(lines.some(l => l === 'findings file: not observed'))
  assert.ok(lines.some(l => l.startsWith('validate:') && /NOT READY/.test(l)))
  assert.ok(r.stdout.includes('no findings file was observed, so no re-gate command is printed'))
})

test('the verb with no name reads the one active change, and refuses a stray flag with exit 2', () => {
  const { root } = fixture('only-one')
  const bare = exec(['checkpoint', '--root', root], tmp)
  assert.equal(bare.code, 0, bare.stderr)
  assert.ok(bare.stdout.includes('/interlock:ship only-one'))
  const stray = exec(['checkpoint', 'only-one', '--root', root, '--bogus'], tmp)
  assert.equal(stray.code, 2)
  assert.match(stray.stderr, /unknown flag --bogus/)
})

test('an unreadable findings file is named on the gate line, never read as a clear gate', () => {
  const name = 'torn'
  const { root } = fixture(name, { findings: false })
  writeFileSync(join(root, '.claude', 'metrics', `review-artifacts-${name}-20261106-101500.json`), '{ not json')
  const r = exec(['checkpoint', name, '--root', root], tmp)
  assert.equal(r.code, 0, r.stderr)
  const gate = r.stdout.split('\n').find(l => l.startsWith('gate:'))
  assert.match(gate, /was not read/)
  assert.ok(!/passed/.test(gate), gate)
})

test('the module starts no process and writes no file: its source names neither', () => {
  const text = readFileSync(join(ROOT, 'lib', 'checkpoint-cli.mjs'), 'utf8')
    .split('\n')
    .filter(l => !/^\s*\/\//.test(l))
    .join('\n')
  assert.doesNotMatch(text, /child_process|spawn|exec(File)?Sync|writeFile|appendFile|mkdirSync|rmSync|renameSync|writeReviewMetrics/)
  assert.ok(existsSync(join(ROOT, 'lib', 'checkpoint-cli.mjs')))
})

// --- builds-on rows (change `say-what-a-change-waits-for`, spec `checkpoint-card`) ---

const GADGET = '## ADDED Requirements\n\n### Requirement: Gadget colour\n\n#### Scenario: A gadget has a colour\n\n- **WHEN** a gadget is drawn\n- **THEN** it has a colour\n'

function sibling(root, name, { done = false, spec = null } = {}) {
  const dir = join(root, 'openspec', 'changes', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'tasks.md'), `- [${done ? 'x' : ' '}] 1.1 build it\n`)
  if (spec !== null) {
    mkdirSync(join(dir, 'specs', 'gadget'), { recursive: true })
    writeFileSync(join(dir, 'specs', 'gadget', 'spec.md'), spec)
  }
  return dir
}

const rowLines = stdout => stdout.split('\n').filter(l => /^(builds on|undeclared base|cycle|not read):/.test(l))

test('an open base is one builds-on row after the validate line and before the gate line', () => {
  const name = 'add-the-thing'
  const { root } = fixture(name)
  sibling(root, 'alpha', { spec: GADGET })
  assert.equal(recordBase(root, name, 'alpha', 'it adds the colour `/interlock:ship alpha`').written, true)
  const r = exec(['checkpoint', name, '--root', root], tmp)
  assert.equal(r.code, 0, r.stderr)
  const lines = r.stdout.split('\n')
  const at = lines.findIndex(l => l.startsWith('builds on: alpha'))
  assert.ok(at > 0, r.stdout)
  assert.match(lines[at], /alpha · open · unchanged — it adds the colour/)
  assert.ok(lines[at - 1].startsWith('validate:') && lines[at + 1].startsWith('gate:'), 'between validate and gate')
  assert.ok(!lines[at].includes('`'))
  assert.deepEqual(printedCommands(r.stdout), [
    '/interlock:spec',
    `interlock validate ${name}`,
    `/interlock:review-artifacts ${name} --since .claude/metrics/review-artifacts-${name}-20261106-101500.json`,
    `/interlock:ship ${name}`
  ], 'printed commands are the ones the card printed without the row')
  const json = JSON.parse(exec(['checkpoint', name, '--root', root, '--json'], tmp).stdout)
  assert.deepEqual(json.buildsOn, rowLines(r.stdout))
})

test('a change with no record prints the card it printed before and --json carries an empty buildsOn', () => {
  const name = 'add-the-thing'
  const { root } = fixture(name)
  const r = exec(['checkpoint', name, '--root', root], tmp)
  assert.equal(r.code, 0, r.stderr)
  assert.deepEqual(rowLines(r.stdout), [])
  assert.deepEqual(JSON.parse(exec(['checkpoint', name, '--root', root, '--json'], tmp).stdout).buildsOn, [])
})

test('an unreadable record is one row and the verb still exits 0', () => {
  const name = 'add-the-thing'
  const { root, change } = fixture(name)
  writeFileSync(join(change, 'depends-on.json'), 'not json')
  const r = exec(['checkpoint', name, '--root', root], tmp)
  assert.equal(r.code, 0, r.stderr)
  assert.deepEqual(rowLines(r.stdout), ['builds on: the record could not be read (not valid JSON)'])
})

test('a moved base, a missing base and an undeclared base are each a row', () => {
  const name = 'add-the-thing'
  const { root, change } = fixture(name)
  mkdirSync(join(change, 'specs', 'gadget'), { recursive: true })
  writeFileSync(
    join(change, 'specs', 'gadget', 'spec.md'),
    '## MODIFIED Requirements\n\n### Requirement: Gadget colour\n\n#### Scenario: A gadget has a colour\n\n- **WHEN** a gadget is drawn\n- **THEN** it has a colour\n'
  )
  const other = '## ADDED Requirements\n\n### Requirement: Other\n\n#### Scenario: S\n\n- **WHEN** a\n- **THEN** b\n'
  const alpha = sibling(root, 'alpha', { done: true, spec: other })
  sibling(root, 'gamma', { done: true, spec: GADGET })
  assert.equal(recordBase(root, name, 'alpha', 'first').written, true)
  writeFileSync(join(alpha, 'specs', 'gadget', 'spec.md'), `${other}\n- **AND** c\n`)
  const entries = JSON.parse(readFileSync(join(change, 'depends-on.json'), 'utf8'))
  entries.dependsOn.push({ change: 'delta', why: 'gone', recordedAt: '2026-12-01T00:00:00.000Z', specs: [] })
  writeFileSync(join(change, 'depends-on.json'), JSON.stringify(entries))
  const r = exec(['checkpoint', name, '--root', root], tmp)
  assert.equal(r.code, 0, r.stderr)
  const rows = rowLines(r.stdout)
  assert.ok(rows.some(l => /^builds on: alpha · built · moved \(specs\/gadget\/spec\.md\)/.test(l)), rows.join('\n'))
  assert.ok(rows.some(l => /^builds on: delta · missing · movement unknown/.test(l)), rows.join('\n'))
  assert.ok(rows.some(l => /^undeclared base: gamma \(gadget › Gadget colour\)/.test(l)), rows.join('\n'))
})

// --- the reading, `--read` (change `read-the-checkpoint-from-a-phone`, spec `checkpoint-reading`) ---

const BRIDGE = 'session_9f3c1a7e5b'
const SHIP = 'add-the-thing'
const WHY = 'Sessions vanish on a restart, and people sign in twice.'
const WHAT = '- Keep sessions in one store.\n- Say when a session ends.'
const LAST =
  "Only a person can say that this is the right change. An assistant passing this on shows it whole and sends back the person's words, not its own answer."
const PUSH = `push: Interlock: ${SHIP} is waiting for you to read it`

const lastLine = stdout => stdout.trimEnd().split('\n').at(-1)

/** The file's fixture with a proposal that has both sections and one review with one warning. */
function atCheckpoint({ what = WHAT } = {}) {
  const made = fixture(SHIP, { findings: false })
  writeFileSync(join(made.change, 'proposal.md'), `# Proposal\n\n## Why\n\n${WHY}\n\n## What Changes\n\n${what}\n\n## Impact\n\nNone.\n`)
  writeFindings(made.root, SHIP, {
    dimension: 'artifacts',
    findings: [{ severity: 'warning', file: 'tasks.md', line: 1, title: 'A test has no owner', description: 'd' }]
  })
  return made
}

function writeFindings(root, name, body) {
  const file = `.claude/metrics/review-artifacts-${name}-20261106-101500.json`
  writeFileSync(join(root, file), typeof body === 'string' ? body : JSON.stringify(body))
  return file
}

function reading(args, root, bridge) {
  const r = exec(['checkpoint', ...args, '--root', root], tmp, bridge)
  assert.equal(r.code, 0, r.stderr)
  return r.stdout
}

test('Reading, happy path — a change at its checkpoint is one text in order', () => {
  const { root } = atCheckpoint()
  const home = mkdtempSync(join(tmp, 'home-'))
  const before = { root: snapshot(root), home: snapshot(home) }
  const out = reading([SHIP, '--read', '--state-home', home], root)
  assert.deepEqual({ root: snapshot(root), home: snapshot(home) }, before, 'no file was created or changed')
  const order = [
    `**${SHIP}** is waiting for a person to read it.`,
    '**Why**',
    WHY,
    '**What changes**',
    WHAT,
    '**Choices**',
    'ledger: DECISIONS BLOCKING',
    '- D3 still open',
    '- D1 ',
    '**Review before code**',
    'gate: passed · blocker 0 · warning 1',
    '- warning: A test has no owner',
    '**Work**',
    '2 of 2 task(s) remaining',
    '- builds on: nothing declared',
    '**To answer**',
    `/interlock:ship ${SHIP}`,
    LAST
  ]
  let at = -1
  for (const part of order) {
    const next = out.indexOf(part, at + 1)
    assert.ok(next > at, `${part} stands in its place:\n${out}`)
    at = next
  }
})

test('Reading, failure — a change that does not resolve prints no reading', () => {
  const { root } = atCheckpoint()
  const r = exec(['checkpoint', 'nope', '--read', '--root', root], tmp)
  assert.equal(r.code, 1, r.stderr)
  assert.match(r.stderr, /"nope" not found/)
  assert.match(r.stderr, new RegExp(SHIP))
  assert.equal(r.stdout, '')
})

test('Reading, edge case — the flag may come before the name', () => {
  const { root } = atCheckpoint()
  assert.equal(reading(['--read', SHIP], root), reading([SHIP, '--read'], root))
})

test('Reading, edge case — the card without the flag is unchanged', () => {
  const { root } = atCheckpoint()
  const out = reading([SHIP], root, BRIDGE)
  assert.ok(out.includes(`/interlock:ship ${SHIP}`), out)
  assert.ok(!out.includes(WHY) && !out.includes('Keep sessions in one store'), out)
  assert.doesNotMatch(out, /^push:/m)
})

test('Cut, failure — what is missing is named in its place', () => {
  const bare = fixture(SHIP, { ledger: false, findings: false })
  const out = reading([SHIP, '--read'], bare.root)
  assert.ok(out.includes('proposal.md has no "## Why" section'), out)
  assert.ok(out.includes('CHOICES MADE FOR YOU: not known') && out.includes('decisions.md'), out)
  assert.ok(out.includes('no findings file is recorded'), out)
  assert.ok(out.includes('No review is recorded for this change.'), out)

  rmSync(join(bare.change, 'proposal.md'))
  const without = reading([SHIP, '--read'], bare.root)
  assert.match(without, /^proposal\.md was not read \(.+\)$/m)
  assert.ok(!without.includes('has no "## Why"'), without)
})

test('Reading, edge case — a change over the width cap says so under the work, and the card does not change', () => {
  const { root, change } = atCheckpoint()
  const { maxChangeTasks } = JSON.parse(exec(['limits', '--json', '--root', root], tmp).stdout).limits ?? {}
  const tasks = (Number(maxChangeTasks) || 200) + 1
  writeFileSync(join(change, 'tasks.md'), `# Tasks\n\n## 1. Work\n\n${Array.from({ length: tasks }, (_, i) => `- [ ] 1.${i + 1} Do it`).join('\n')}\n`)
  const out = reading([SHIP, '--read'], root)
  const work = out.slice(out.indexOf('**Work**'), out.indexOf('**To answer**'))
  assert.match(work, new RegExp(`^- CHANGE WIDE: ${tasks} tasks \\(max \\d+\\)$`, 'm'))
  assert.doesNotMatch(reading([SHIP], root), /CHANGE WIDE/)
})

test('Findings, edge case — an earlier run\'s pass names its file', () => {
  const { root, change } = atCheckpoint()
  writeFileSync(join(change, 'proposal.md'), '# Proposal\n\n## Why\n\nEdited after the review.\n\n## What Changes\n\n- Something else.\n')
  const lines = reading([SHIP, '--read'], root).split('\n')
  const at = lines.findIndex(l => l.startsWith('gate: passed'))
  assert.ok(at >= 0, lines.join('\n'))
  assert.ok(lines[at + 1].startsWith(`findings file: .claude/metrics/review-artifacts-${SHIP}-20261106-101500.json`), lines[at + 1])
  assert.ok(lines[at + 1].includes('an edit made after it was not reviewed'), lines[at + 1])
})

test('Answer, edge case — a findings file that cannot be judged', () => {
  for (const body of [{ dimension: 'artifacts' }, '{ not json']) {
    const { root } = atCheckpoint()
    writeFindings(root, SHIP, body)
    const out = reading([SHIP, '--read'], root)
    const gate = out.split('\n').find(l => l.startsWith('gate: '))
    const before = out.slice(out.indexOf('**To answer**'), out.indexOf(`/interlock:ship ${SHIP}`))
    assert.ok(before.includes(`No verdict could be read: ${gate.slice('gate: '.length)}`), out)
    assert.ok(before.includes(`/interlock:review-artifacts ${SHIP}`), before)
  }
})

test('Push words, happy path — connected prints one line', () => {
  const { root } = atCheckpoint()
  const r = exec(['checkpoint', SHIP, '--read', '--root', root], tmp, BRIDGE)
  assert.equal(r.code, 0, r.stderr)
  assert.ok(r.stdout.endsWith(`${LAST}\n\n${PUSH}\n`), r.stdout)
  assert.equal(r.stdout.split('\n').filter(l => l.startsWith('push:')).length, 1)
  assert.ok(!`${r.stdout}${r.stderr}`.includes(BRIDGE), 'the connection value is never printed')
})

test('Push words, failure — not connected prints none', () => {
  const { root } = atCheckpoint()
  for (const bridge of [undefined, '', '  ']) {
    const out = reading([SHIP, '--read'], root, bridge)
    assert.equal(lastLine(out), LAST)
    assert.doesNotMatch(out, /^push:/m)
  }
})

test('Push words, edge case — a proposal line that begins `push:` is not the push', () => {
  const { root } = atCheckpoint({ what: 'The hook prints:\npush: send this' })
  const connected = reading([SHIP, '--read'], root, BRIDGE)
  const not = reading([SHIP, '--read'], root)
  for (const out of [connected, not]) assert.ok(out.split('\n').includes('push: send this'), out)
  assert.equal(lastLine(connected), PUSH)
  assert.equal(lastLine(not), LAST)
})

test('JSON, happy path — both fields beside the card\'s', () => {
  const { root } = atCheckpoint()
  const card = JSON.parse(reading([SHIP, '--json'], root, BRIDGE))
  const { reading: text, push, ...rest } = JSON.parse(reading([SHIP, '--read', '--json'], root, BRIDGE))
  assert.deepEqual(rest, card, "the card's fields, and no other")
  assert.equal(typeof text, 'string')
  assert.ok(text.includes(WHY) && !/^push:/m.test(text), text)
  assert.equal(push, PUSH.slice('push: '.length))
  assert.equal(JSON.parse(reading([SHIP, '--read', '--json'], root)).push, null)
})

// --- the blockers, `--blockers` (change `repair-a-blocked-spec-and-a-runs-own-tests`, spec `gate-repair`) ---

test('Blockers, failure — a change that does not resolve lists nothing', () => {
  const { root } = fixture('add-the-thing')
  const r = exec(['checkpoint', 'nope', '--blockers', '--root', root], tmp)
  assert.equal(r.code, 1)
  assert.match(r.stderr, /"nope" not found/)
  assert.match(r.stderr, /add-the-thing/)
  assert.equal(r.stdout, '')
})

test('JSON, happy path — the listing stands beside the card\'s fields', () => {
  const { root, change } = atCheckpoint()
  const blocker = title => ({ severity: 'blocker', file: 'design.md', line: 1, title, description: 'd' })
  const file = writeFindings(root, SHIP, { dimension: 'artifacts', findings: [blocker('First'), blocker('Second')] })
  writeFileSync(join(change, 'design.md'), '# D\n\nD1 is recorded here.\n')
  writeFileSync(
    join(change, 'decisions.md'),
    serializeLedger(SHIP, [
      { id: 'D1', question: 'Gate blocker: First', class: 'agent_resolved', resolution: 'accept', evidence: `${findingId(blocker('First'))} in ${file.split('/').at(-1)}` }
    ])
  )
  const card = JSON.parse(reading([SHIP, '--json'], root))
  const body = JSON.parse(reading([SHIP, '--blockers', '--json'], root))
  const { gateReading, blockers, undecided, carried, changed, lines, ...rest } = body
  assert.deepEqual(rest, card, "the card's fields stand unchanged")
  assert.equal(gateReading, 'blocked')
  assert.deepEqual(blockers.map(b => [b.title, b.decided]), [['First', 'D1'], ['Second', null]])
  assert.equal(undecided, 1)
  assert.deepEqual(carried, [])
  assert.equal(changed.compared, false)
  assert.equal(reading([SHIP, '--blockers'], root), `${lines.join('\n')}\n`)
  assert.equal(reading(['--blockers', SHIP], root), `${lines.join('\n')}\n`, 'the flag may come before the name')
})

test('JSON, failure — both flags at once are refused', () => {
  const { root } = atCheckpoint()
  for (const extra of [[], ['--json']]) {
    const r = exec(['checkpoint', SHIP, '--blockers', '--read', ...extra, '--root', root], tmp)
    assert.notEqual(r.code, 0)
    assert.equal(r.stdout, '', 'no listing and no reading')
    assert.equal(r.stderr.trimEnd().split('\n').length, 1, r.stderr)
    assert.ok(r.stderr.includes('--blockers') && r.stderr.includes('--read'), r.stderr)
  }
})
