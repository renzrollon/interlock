// A relayed input whose closing brackets were miscopied (lib/relay-input.mjs).
//
// What must never happen comes first: a file with anything missing from its results
// read as if it were whole, and a mend nobody is told about. Then the halt this came
// from: a relay that drops the last two characters, twice in a row, no longer ends a run.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mendEnvelope, relayedInput } from '../../lib/relay-input.mjs'
import { handoffFor, runShip } from '../helpers/ship-harness.mjs'

const RESULTS = '.claude/ship/results.json'
const value = [
  { tasks: [{ id: '1.1', note: 'a "quoted" ]} and a \\ in the text' }] },
  { files: [{ path: 'a', names: ['x', 'y'] }], note: 'whole.' }
]
const whole = JSON.stringify({ answers: 7, value })

test('mend: Failure — an input that lost any part of a result is not mended', () => {
  const cuts = {
    'inside the last result, its own brace lost too': whole.slice(0, -3),
    'inside a string': whole.slice(0, whole.indexOf('whole.') + 3),
    'after a comma, with a result still to come': whole.slice(0, whole.indexOf(',{"files"') + 1),
    'inside a number that may have had more digits': '{"answers":7,"value":[1,2',
    // An empty list and a list that lost every result end alike, so neither is read as empty.
    'right after the bracket that opens the list': '{"answers":7,"value":[',
    'inside a null': '{"answers":7,"value":[nul',
    'inside an object payload': '{"answers":7,"value":{"agents":[{"id":1}]'
  }
  for (const [name, text] of Object.entries(cuts)) assert.equal(mendEnvelope(text), null, name)
})

test('mend: Failure — anything but closing brackets after the end, and brackets that do not match, are refused', () => {
  assert.equal(mendEnvelope(`${whole},{"tasks":[]}`), null, 'another result after the end')
  assert.equal(mendEnvelope(`${whole}\nDone.`), null, 'words after the end')
  assert.equal(mendEnvelope(`${whole.slice(0, -2)}}]`), null, 'the two closers the wrong way round')
  assert.equal(mendEnvelope(whole.replace('"note":', '"note" ').slice(0, -2)), null, 'a second fault elsewhere')
})

test('mend: Failure — only the envelope a driver writes is mended, never a bare input', () => {
  assert.equal(mendEnvelope(JSON.stringify(value).slice(0, -1)), null, 'a bare array')
  assert.equal(mendEnvelope(JSON.stringify({ answers: 7, other: value }).slice(0, -2)), null, 'an object that is no envelope')
  assert.equal(mendEnvelope(''), null)
})

test('mend: Happy path — the closers lost at the end are put back, and the payload is the one written', () => {
  assert.deepEqual(mendEnvelope(whole.slice(0, -2)), { input: { answers: 7, value }, fault: 'lost its closing `]}`' })
  assert.deepEqual(mendEnvelope(whole.slice(0, -1)), { input: { answers: 7, value }, fault: 'lost its closing `}`' })
  const pretty = JSON.stringify({ answers: 7, value }, null, 2)
  assert.deepEqual(mendEnvelope(pretty.slice(0, pretty.lastIndexOf(']'))).input, { answers: 7, value }, 'indented by the relay')
})

test('mend: Edge case — a list that ends in the null of an agent that returned nothing is mended', () => {
  for (const list of [[null], [value[0], null]]) {
    const text = JSON.stringify({ answers: 7, value: list })
    const mended = mendEnvelope(text.slice(0, -2))
    assert.deepEqual(mended && mended.input, { answers: 7, value: list }, text)
  }
})

test('mend: Edge case — closers written twice are dropped', () => {
  for (const extra of [']}', '}]', '}', '\n]}\n']) {
    const mended = mendEnvelope(whole + extra)
    assert.deepEqual(mended && mended.input, { answers: 7, value }, JSON.stringify(extra))
    assert.match(mended.fault, /^repeated its closing brackets/)
  }
})

test('relayed input: Edge case — the banner is true of every flag it names, not only of a list of results', () => {
  const root = mkdtempSync(join(tmpdir(), 'interlock-relay-input-'))
  try {
    for (const [flag, payload] of [
      ['--results', value],
      ['--host-banners', ['HOST NOTE: one', 'HOST NOTE: two']],
      ['--host-observed', { agents: [{ id: 'a' }] }]
    ]) {
      const manifest = { seq: 7, seqStart: 1 }
      const text = JSON.stringify({ answers: 7, value: payload }).slice(0, -1)
      const read = relayedInput(root, manifest, text, { what: `${flag} <file|->`, from: 'in.json', close: true })
      assert.deepEqual(read, { value: payload }, flag)
      assert.equal(manifest.banners.length, 1, flag)
      assert.ok(manifest.banners[0].startsWith(`RELAY COPY MENDED: ${flag} in.json (for step 7) lost its closing \`}\``), manifest.banners[0])
      assert.match(manifest.banners[0], /; everything in it is whole, so it was read and the run went on$/, flag)
    }
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// --- through the real script and the real CLI --------------------------------

/** One lane's results for the harness's demo change, as the relay was asked to write them. */
const batchFor = answers => JSON.stringify({
  answers,
  value: [{ id: '1.1', ok: true, handoff: handoffFor('1.1'), filesChanged: ['lib/a.mjs'] }]
})

/** A run whose every relay of the batch's record writes `text`, and copies whatever the CLI prints. */
const shipWith = text => runShip({
  keepRepo: true,
  responses: {
    'cli-3': {
      relay: async io => {
        io.put(RESULTS, text)
        const r = await io.run()
        return r.stdout || r.stderr
      }
    }
  }
})
const recordCalls = commands => commands.filter(argv => argv[1] === 'record-batch').length

test('relayed input: Failure — a file that lost every result is refused and written again, so a finished task is not recorded as failed', async () => {
  const { output, commands, root } = await runShip({
    keepRepo: true,
    responses: {
      'cli-3': {
        relay: async (io, n) => {
          if (n === 1) io.put(RESULTS, '{"answers":2,"value":[')
          else io.write()
          const r = await io.run()
          return r.stdout || r.stderr
        }
      }
    }
  })
  try {
    assert.match(output, /SHIP COMPLETE/, output)
    assert.match(output, /wave 1 \(run-batch\): 1 ok, 0 failed/)
    assert.doesNotMatch(output, /LEFTOVERS|RELAY COPY MENDED/)
    assert.equal(recordCalls(commands), 2, 'refused once, then relayed again')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

for (const [name, text] of [
  ['lost', batchFor(2).slice(0, -2)],
  ['repeated', `${batchFor(2)}]}`]
]) {
  test(`relayed input: Happy path — closing brackets ${name} by the relay do not halt the run, and it says so`, async () => {
    const { output, commands, root } = await shipWith(text)
    try {
      assert.match(output, /SHIP COMPLETE/, output)
      assert.match(output, /wave 1 \(run-batch\): 1 ok, 0 failed/, 'the batch was recorded from the mended file')
      assert.equal(recordCalls(commands), 1, 'and the call was not relayed again')
      assert.match(output, /RELAY COPY MENDED: --results \.claude\/ship\/results\.json \(for step 2\)/)
      assert.match(readFileSync(join(root, 'openspec/changes/demo-change/tasks.md'), 'utf8'), /- \[x\] 1\.1/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })
}

test('relayed input: Failure — a mended file written for another step is still refused, and says nothing', async () => {
  const { output, root } = await shipWith(batchFor(1).slice(0, -2))
  try {
    assert.match(output, /SHIP HALTED/)
    assert.match(output, /stale input: --results \.claude\/ship\/results\.json answers step 1, the run is at step 2/)
    assert.doesNotMatch(output, /RELAY COPY MENDED/)
    assert.match(readFileSync(join(root, 'openspec/changes/demo-change/tasks.md'), 'utf8'), /- \[ \] 1\.1/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('relayed input: Failure — a file cut inside a result halts with the parser\'s own words', async () => {
  const { output, root } = await shipWith(batchFor(2).slice(0, -4))
  try {
    assert.match(output, /SHIP HALTED/)
    assert.match(output, /--results <file\|-> is not valid JSON/)
    assert.doesNotMatch(output, /RELAY COPY MENDED/)
    assert.match(readFileSync(join(root, 'openspec/changes/demo-change/tasks.md'), 'utf8'), /- \[ \] 1\.1/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
