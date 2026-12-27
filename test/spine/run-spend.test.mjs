// One run's spend, from the agent results it recorded, and the close's line
// (spec: ship/close-summary, report/indicators; design §2 and §5).
//
// `summarizeSpend` and `formatSpendLine` are pure and are exercised on rows and
// a price table built here, so a rate change in lib/limits.mjs cannot move an
// assertion about their rules. `closeSpendLine` reads a state home, so each of
// its tests plants one in a temporary directory outside this repository. The
// module is read with `await import` inside each test, so a missing module
// fails every test by name.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { AGENT_KINDS, appendRunLogEvent, runLogPath } from '../../lib/run-log.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const TABLE_ID = 'anthropic-list-2026-12'

const PRICES = Object.freeze({
  id: TABLE_ID,
  perMillionTokens: {
    'claude-fable-5-2': { input: 8, output: 40 },
    'claude-opus-5-5': { input: 4, output: 20 },
    'claude-sonnet-5-5': { input: 2, output: 10 },
    'claude-haiku-5-5': { input: 0.1, output: 0.5 },
    'claude-haiku-4-5': { input: 1, output: 5 }
  },
  cacheMultipliers: {
    read: {
      'claude-fable-5-2': 0.025,
      'claude-opus-5-5': 0.05,
      'claude-sonnet-5-5': 0.05,
      'claude-haiku-5-5': 0.1,
      'claude-haiku-4-5': 0.1
    },
    write: { ephemeral_5m: 1.25, ephemeral_1h: 2 }
  },
  firstRateCardMaxPromptTokens: { 'claude-haiku-5-5': 100000 }
})

const mod = () => import('../../lib/run-spend.mjs')

const zeroWrite = () => ({ ephemeral_5m: 0, ephemeral_1h: 0 })
const usage = over => ({
  inputTokens: 0,
  outputTokens: 0,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: zeroWrite(),
  ...over
})
const row = over => ({
  type: 'agent-result',
  kind: 'implementer',
  source: 'transcript',
  servedModels: ['claude-sonnet-5-5'],
  usage: usage({ inputTokens: 1000, outputTokens: 100 }),
  ...over
})
const summarize = async rows => (await mod()).summarizeSpend(rows, PRICES)
const line = async (rows, context) => {
  const { summarizeSpend, formatSpendLine } = await mod()
  return formatSpendLine(summarizeSpend(rows, PRICES), context)
}

// The two-model run the spec's happy path prices: 4 + 10 = 14 dollars.
const twoPriced = () => [
  row({ agentId: 'a1', servedModels: ['claude-opus-5-5'], usage: usage({ inputTokens: 1_000_000 }) }),
  row({ agentId: 'a2', servedModels: ['claude-sonnet-5-5'], usage: usage({ outputTokens: 1_000_000 }) })
]

// --- summarizeSpend: the shape ------------------------------------------------

test('run-spend: summarizeSpend returns every field of design §2 with its type', async () => {
  const spend = await summarize(twoPriced())
  assert.equal(typeof spend.priceTable, 'string')
  assert.equal(spend.priceTable, TABLE_ID)
  for (const key of ['agentResults', 'repeated', 'observed', 'priced']) {
    assert.equal(typeof spend[key], 'number', key)
  }
  assert.deepEqual(spend.tokens, { input: 1_000_000, output: 1_000_000, cacheRead: 0, cacheWrite: 0 })
  assert.equal(spend.usd, 14)
  assert.equal(spend.agentResults, 2)
  assert.equal(spend.observed, 2)
  assert.equal(spend.priced, 2)
  assert.equal(spend.repeated, 0)
  assert.deepEqual(spend.hostCost, { results: 0, usd: null })
  assert.ok(Array.isArray(spend.byKind))
  assert.ok(Array.isArray(spend.byModel))
  assert.ok(Array.isArray(spend.unpriced))
  assert.deepEqual(spend.unpriced, [])
  for (const entry of spend.byKind) {
    assert.deepEqual(Object.keys(entry).sort(), ['agentResults', 'kind', 'observed', 'priced', 'tokens', 'usd'])
  }
  for (const entry of spend.byModel) {
    assert.deepEqual(Object.keys(entry).sort(), ['agentResults', 'model', 'observed', 'priced', 'tokens', 'usd'])
  }
})

test('run-spend: summarizeSpend over no rows has no tokens and no dollars, not zeros', async () => {
  const spend = await summarize([])
  assert.equal(spend.agentResults, 0)
  assert.equal(spend.observed, 0)
  assert.equal(spend.tokens, null)
  assert.equal(spend.usd, null)
  assert.deepEqual(spend.hostCost, { results: 0, usd: null })
  assert.deepEqual(spend.byKind, [])
  assert.deepEqual(spend.byModel, [])
})

// --- repeats -------------------------------------------------------------------

test('run-spend: a repeated agent id counts the last row and adds to repeated', async () => {
  const spend = await summarize([
    row({ agentId: 'a1', usage: usage({ inputTokens: 111 }) }),
    row({ agentId: 'a2', usage: usage({ inputTokens: 5 }) }),
    row({ agentId: 'a1', usage: usage({ inputTokens: 222 }) })
  ])
  assert.equal(spend.repeated, 1)
  assert.equal(spend.agentResults, 2)
  assert.equal(spend.tokens.input, 222 + 5, 'the earlier row adds to nothing but repeated')
  assert.equal(spend.byKind[0].agentResults, 2)
  assert.equal(spend.byModel[0].agentResults, 2)
})

test('run-spend: rows with no agent id are each counted', async () => {
  const spend = await summarize([
    row({ usage: usage({ inputTokens: 10 }) }),
    row({ agentId: null, usage: usage({ inputTokens: 20 }) }),
    row({ agentId: '', usage: usage({ inputTokens: 30 }) })
  ])
  assert.equal(spend.repeated, 0)
  assert.equal(spend.agentResults, 3)
  assert.equal(spend.tokens.input, 60)
})

// --- observed ------------------------------------------------------------------

test('run-spend: a row with one count missing adds to no token sum, and a measured zero is counted', async () => {
  const spend = await summarize([
    row({ agentId: 'a1', usage: { ...usage({ outputTokens: 5000 }), inputTokens: null } }),
    row({ agentId: 'a2', usage: usage({ inputTokens: 0, outputTokens: 0 }) }),
    row({ agentId: 'a3', usage: null }),
    row({ agentId: 'a4', usage: usage({ outputTokens: 7, cacheCreationInputTokens: { ephemeral_5m: 1, ephemeral_1h: null } }) }),
    row({ agentId: 'a5', usage: { ...usage({ outputTokens: 9 }), cacheCreationInputTokens: null } })
  ])
  assert.equal(spend.agentResults, 5)
  assert.equal(spend.observed, 1, 'only the measured-zero row is observed')
  assert.deepEqual(spend.tokens, { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 })
  assert.equal(spend.priced, 1)
  assert.equal(spend.usd, 0)
})

test('run-spend: nothing observed reads null tokens and null dollars', async () => {
  const spend = await summarize([row({ usage: null }), row({ usage: undefined })])
  assert.equal(spend.agentResults, 2)
  assert.equal(spend.observed, 0)
  assert.equal(spend.tokens, null)
  assert.equal(spend.usd, null)
  assert.equal(spend.priced, 0)
  assert.deepEqual(spend.unpriced, [], 'a row with no usage is not an unpriced model')
})

test('run-spend: cache write is the sum of the record, and a total-only record is observed and unpriced', async () => {
  const split = await summarize([
    row({ usage: usage({ cacheCreationInputTokens: { ephemeral_5m: 300, ephemeral_1h: 200 } }) })
  ])
  assert.equal(split.tokens.cacheWrite, 500)

  const totalOnly = await summarize([row({ usage: usage({ cacheCreationInputTokens: { total: 1000 } }) })])
  assert.equal(totalOnly.observed, 1)
  assert.equal(totalOnly.tokens.cacheWrite, 1000)
  assert.equal(totalOnly.priced, 0)
  assert.equal(totalOnly.usd, null)
  assert.equal(totalOnly.unpriced.length, 1)
  assert.equal(totalOnly.unpriced[0].model, 'claude-sonnet-5-5')
  assert.match(totalOnly.unpriced[0].reason, /\btotal\b/, 'the reason names the tier the table has no multiplier for')
})

// --- model attribution ---------------------------------------------------------

test('run-spend: one served model attributes, none or two do not, and modelRouted never prices', async () => {
  const spend = await summarize([
    row({ agentId: 'one', servedModels: ['claude-opus-5-5'], usage: usage({ inputTokens: 1_000_000 }) }),
    row({
      agentId: 'none',
      servedModels: null,
      modelRouted: 'claude-opus-5-5',
      usage: usage({ inputTokens: 1_000_000 })
    }),
    row({ agentId: 'empty', servedModels: [], usage: usage({ inputTokens: 1_000_000 }) }),
    row({
      agentId: 'two',
      servedModels: ['claude-opus-5-5', 'claude-sonnet-5-5'],
      usage: usage({ inputTokens: 1_000_000 })
    })
  ])
  assert.equal(spend.priced, 1)
  assert.equal(spend.usd, 4)
  assert.equal(spend.tokens.input, 4_000_000, 'unattributable rows still add to the tokens')

  const unattributable = spend.byModel.find(entry => entry.model === null)
  assert.ok(unattributable, 'a null-model entry carries the rows that name no single served model')
  assert.equal(unattributable.agentResults, 3)
  assert.equal(unattributable.priced, 0)
  assert.equal(unattributable.usd, null)

  const reasons = spend.unpriced.filter(entry => entry.model === null).map(entry => entry.reason).sort()
  assert.deepEqual(reasons, [
    'the result names more than one served model',
    'the result names no served model'
  ])
  const none = spend.unpriced.find(entry => entry.reason === 'the result names no served model')
  assert.equal(none.agentResults, 2, 'absent and empty read the same reason')
})

test('run-spend: an unlisted or look-alike model adds to tokens and unpriced, never to dollars', async () => {
  const spend = await summarize([
    row({ agentId: 'a1', servedModels: ['claude-opus-5-5'], usage: usage({ inputTokens: 1_000_000 }) }),
    row({ agentId: 'a2', servedModels: ['some-model-nobody-priced'], usage: usage({ inputTokens: 500, outputTokens: 5 }) }),
    row({ agentId: 'a3', servedModels: ['some-model-nobody-priced'], usage: usage({ inputTokens: 500 }) }),
    row({ agentId: 'a4', servedModels: ['Claude-Sonnet-5-5'], usage: usage({ inputTokens: 100 }) })
  ])
  assert.equal(spend.agentResults, 4)
  assert.equal(spend.observed, 4)
  assert.equal(spend.priced, 1)
  assert.equal(spend.usd, 4)
  assert.equal(spend.tokens.input, 1_001_100)
  assert.equal(spend.tokens.output, 5)

  const models = spend.unpriced.map(entry => entry.model).sort()
  assert.deepEqual(models, ['Claude-Sonnet-5-5', 'some-model-nobody-priced'])
  const nobody = spend.unpriced.find(entry => entry.model === 'some-model-nobody-priced')
  assert.equal(nobody.agentResults, 2, 'one entry per model and reason')
  assert.match(nobody.reason, new RegExp(TABLE_ID))
})

test('run-spend: a model id is carried as recorded', async () => {
  const id = ' Weird\nModel  '
  const spend = await summarize([row({ servedModels: [id] })])
  assert.equal(spend.unpriced[0].model, id)
  assert.equal(spend.byModel[0].model, id)
})

// --- host cost -----------------------------------------------------------------

test('run-spend: host cost is summed apart and never reaches the list-price dollars', async () => {
  const spend = await summarize([
    row({ agentId: 'a1', servedModels: ['claude-opus-5-5'], usage: usage({ inputTokens: 1_000_000 }), hostCostUsd: 3.5 }),
    row({ agentId: 'a2', servedModels: ['some-model-nobody-priced'], hostCostUsd: 2 }),
    row({ agentId: 'a3', servedModels: ['claude-opus-5-5'], usage: usage({ inputTokens: 1_000_000 }) })
  ])
  assert.equal(spend.usd, 8, 'no host figure is added to, or stands in for, a list-price figure')
  assert.deepEqual(spend.hostCost, { results: 2, usd: 5.5 })
  assert.equal(spend.priced, 2)
})

// --- the two splits ------------------------------------------------------------

test('run-spend: byKind follows AGENT_KINDS order with a row that has no kind last', async () => {
  const kinds = ['commit', 'verify', 'implementer', 'other']
  const spend = await summarize([
    ...kinds.map((kind, i) => row({ agentId: `k${i}`, kind })),
    row({ agentId: 'nokind', kind: null }),
    row({ agentId: 'nokind2', kind: undefined })
  ])
  const order = spend.byKind.map(entry => entry.kind)
  const expected = AGENT_KINDS.filter(kind => kinds.includes(kind))
  assert.deepEqual(order, [...expected, null])
  assert.deepEqual(order.slice(0, 4), ['implementer', 'verify', 'commit', 'other'])
  assert.equal(spend.byKind.at(-1).agentResults, 2)
})

test('run-spend: byModel is by name with the not-attributable entry last', async () => {
  const spend = await summarize([
    row({ agentId: 'a1', servedModels: ['claude-sonnet-5-5'] }),
    row({ agentId: 'a2', servedModels: ['claude-opus-5-5'] }),
    row({ agentId: 'a3', servedModels: ['claude-fable-5-2'] }),
    row({ agentId: 'a4', servedModels: [] })
  ])
  assert.deepEqual(spend.byModel.map(entry => entry.model), [
    'claude-fable-5-2',
    'claude-opus-5-5',
    'claude-sonnet-5-5',
    null
  ])
})

test('run-spend: the parts of each split add up to the totals', async () => {
  const spend = await summarize([
    row({ agentId: 'a1', kind: 'implementer', servedModels: ['claude-sonnet-5-5'], usage: usage({ inputTokens: 123_456, outputTokens: 7_891, cacheReadInputTokens: 1_000 }) }),
    row({ agentId: 'a2', kind: 'verify', servedModels: ['claude-opus-5-5'], usage: usage({ inputTokens: 99_999, outputTokens: 12_345, cacheCreationInputTokens: { ephemeral_5m: 4_321, ephemeral_1h: 1_234 } }) }),
    row({ agentId: 'a3', kind: 'verify', servedModels: ['some-model-nobody-priced'], usage: usage({ inputTokens: 77, outputTokens: 7 }) }),
    row({ agentId: 'a4', kind: null, servedModels: [], usage: usage({ inputTokens: 5 }) }),
    row({ agentId: 'a5', kind: 'commit', usage: null })
  ])
  for (const [name, parts] of [['byKind', spend.byKind], ['byModel', spend.byModel]]) {
    assert.equal(parts.reduce((n, p) => n + p.agentResults, 0), spend.agentResults, `${name} agentResults`)
    assert.equal(parts.reduce((n, p) => n + p.observed, 0), spend.observed, `${name} observed`)
    assert.equal(parts.reduce((n, p) => n + p.priced, 0), spend.priced, `${name} priced`)
    for (const key of ['input', 'output', 'cacheRead', 'cacheWrite']) {
      assert.equal(
        parts.reduce((n, p) => n + (p.tokens ? p.tokens[key] : 0), 0),
        spend.tokens[key],
        `${name} tokens.${key}`
      )
    }
    const dollars = parts.reduce((n, p) => n + (p.usd ?? 0), 0)
    assert.ok(Math.abs(dollars - spend.usd) <= 1e-4 * parts.length, `${name} dollars add up to usd`)
  }
  const commit = spend.byKind.find(entry => entry.kind === 'commit')
  assert.equal(commit.observed, 0)
  assert.equal(commit.tokens, null)
  assert.equal(commit.usd, null)
})

// --- formatSpendLine -----------------------------------------------------------

test('run-spend: formatSpendLine pins the counted line verbatim', async () => {
  const text = await line(twoPriced())
  assert.equal(
    text,
    'spend: $14.0000 at list price (anthropic-list-2026-12), 2 of 2 agent results priced — ' +
      'tokens: 1,000,000 in, 1,000,000 out, 0 cache read, 0 cache write'
  )
  assert.ok(!text.includes('\n'))
  for (const forbidden of ['LEAN SHIP', 'No degradation banners']) {
    assert.ok(!text.includes(forbidden), `the spend line must not contain ${forbidden}`)
  }
})

test('run-spend: formatSpendLine reads no list price when nothing observed could be priced', async () => {
  const text = await line([row({ servedModels: ['some-model-nobody-priced'], usage: usage({ inputTokens: 2_500 }) })])
  assert.ok(text.startsWith('spend: no list price (anthropic-list-2026-12), 0 of 1 agent results priced'), text)
  assert.ok(text.includes('2,500 in'), text)
  assert.ok(text.includes('; unpriced: some-model-nobody-priced (1)'), text)
  assert.ok(!text.includes('$'), 'no dollar figure when none was priced')
})

test('run-spend: formatSpendLine names a model it could not attribute', async () => {
  const text = await line([
    ...twoPriced(),
    row({ agentId: 'a3', servedModels: ['claude-opus-5-5', 'claude-sonnet-5-5'], usage: usage({ inputTokens: 1 }) }),
    row({ agentId: 'a4', servedModels: [], usage: usage({ inputTokens: 1 }) })
  ])
  assert.ok(text.includes('2 of 4 agent results priced'), text)
  assert.ok(text.includes('; unpriced: model not attributable (2)'), text)
})

test('run-spend: formatSpendLine counts results without usage after the unpriced tail', async () => {
  const text = await line([
    ...twoPriced(),
    row({ agentId: 'a3', servedModels: ['some-model-nobody-priced'], usage: usage({ inputTokens: 1 }) }),
    row({ agentId: 'a4', usage: null })
  ])
  assert.ok(text.includes('; unpriced: some-model-nobody-priced (1); 1 without usage'), text)
})

test('run-spend: formatSpendLine says why a listed model was withheld, and never shows its floor', async () => {
  const off = await line([
    row({ agentId: 'a1', servedModels: ['claude-opus-5-5'], usage: { ...usage({ inputTokens: 1_000_000 }), otherRateRequests: 1 } })
  ])
  assert.ok(off.includes('; unpriced: claude-opus-5-5 (1, off-rate)'), off)
  assert.ok(off.startsWith('spend: no list price'), 'the standard-rate floor is never the run\'s spend')
  assert.ok(!off.includes('$'), off)

  const mixed = await line([
    row({ agentId: 'a1', servedModels: ['claude-opus-5-5'], usage: { ...usage({ inputTokens: 1 }), otherRateRequests: 2 } }),
    row({ agentId: 'a2', servedModels: ['claude-opus-5-5'], usage: { ...usage({ inputTokens: 1 }), otherRateRequests: 1 } }),
    row({ agentId: 'a3', servedModels: ['claude-opus-5-5'], usage: usage({ inputTokens: 1, cacheCreationInputTokens: { total: 5 } }) })
  ])
  assert.ok(mixed.includes('; unpriced: claude-opus-5-5 (3, 2 off-rate)'), mixed)

  const long = await line([
    row({ agentId: 'a1', servedModels: ['claude-haiku-5-5'], usage: usage({ inputTokens: 1_000_000 }) })
  ])
  assert.ok(long.includes('; unpriced: claude-haiku-5-5 (1, over the first rate card)'), long)
})

test('run-spend: formatSpendLine prints a model id that holds a line break on one line', async () => {
  const text = await line([row({ servedModels: ['evil\nmodel\r\n  id'], usage: usage({ inputTokens: 1 }) })])
  assert.ok(!/[\r\n]/.test(text), 'the line is one line')
  assert.ok(text.includes('evil model id (1)'), text)
})

test('run-spend: formatSpendLine pins the five not-established reasons', async () => {
  const { formatSpendLine } = await mod()
  const none = await summarize([])
  assert.equal(formatSpendLine(none), 'spend: not established (the run recorded no agent result)')
  assert.equal(formatSpendLine(none, {}), 'spend: not established (the run recorded no agent result)')

  const noUsage = await summarize([row({ usage: null }), row({ usage: null })])
  assert.equal(
    formatSpendLine(noUsage),
    'spend: not established (no agent result on record carries complete usage)'
  )

  for (const reason of [
    'the run has no id, so it recorded no agent result',
    'the trajectory file is absent: /some/where/run.jsonl',
    'the trajectory could not be read: EISDIR: illegal operation on a directory, read'
  ]) {
    assert.equal(formatSpendLine(none, { reason }), `spend: not established (${reason})`)
    // A reason the caller already knows comes first, even over observed rows.
    const observed = await summarize(twoPriced())
    assert.equal(formatSpendLine(observed, { reason }), `spend: not established (${reason})`)
    assert.ok(!formatSpendLine(observed, { reason }).includes('$'), 'no dollar figure on a not-established line')
  }
})

test('run-spend: the lines-not-read and agents-unrecorded tails follow the counted form and the not-established form', async () => {
  const counted = await line(twoPriced(), { linesNotRead: 1, briefed: 3, unrecorded: 1 })
  assert.ok(counted.endsWith('; 1 trajectory lines not read; 1 of 3 agents unrecorded'), counted)

  const bare = await line([], { linesNotRead: 1, briefed: 3, unrecorded: 1 })
  assert.equal(
    bare,
    'spend: not established (the run recorded no agent result); 1 trajectory lines not read; 1 of 3 agents unrecorded'
  )

  const justUnrecorded = await line([], { briefed: 1, unrecorded: 1 })
  assert.equal(justUnrecorded, 'spend: not established (the run recorded no agent result); 1 of 1 agents unrecorded')

  const reasoned = await line(twoPriced(), { reason: 'the trajectory could not be read: nope', linesNotRead: 2 })
  assert.equal(reasoned, 'spend: not established (the trajectory could not be read: nope); 2 trajectory lines not read')

  // Zero and absent counts add nothing.
  const quiet = await line(twoPriced(), { linesNotRead: 0, briefed: 3, unrecorded: 0 })
  assert.ok(!quiet.includes('not read') && !quiet.includes('unrecorded'), quiet)
})

// --- PARTIAL_JOIN_PREFIX -------------------------------------------------------

test('run-spend: PARTIAL_JOIN_PREFIX is the prefix of the banner the close pushes', async () => {
  const { PARTIAL_JOIN_PREFIX } = await mod()
  assert.equal(PARTIAL_JOIN_PREFIX, 'CACHE ACCOUNTING PARTIAL:')
  const source = readFileSync(join(ROOT, 'lib', 'run.mjs'), 'utf8')
  assert.ok(
    source.includes('manifest.banners.push(`' + PARTIAL_JOIN_PREFIX + ' ${joined.unrecorded} of ${joined.briefed} agents unrecorded`)'),
    'the banner lib/run.mjs pushes for a partial join no longer begins with PARTIAL_JOIN_PREFIX; ' +
      'the report reads a receipt degradation by that prefix'
  )
})

test('run-spend: the module imports its three siblings and nothing else', () => {
  const source = readFileSync(join(ROOT, 'lib', 'run-spend.mjs'), 'utf8')
  const specifiers = [...source.matchAll(/^\s*(?:import|export)\b[^'"\n]*from\s+['"]([^'"]+)['"]/gm)].map(m => m[1]).sort()
  assert.deepEqual(specifiers, ['./limits.mjs', './price-usage.mjs', './run-log.mjs'])
  assert.doesNotMatch(source, /\bimport\s*\(/)
})

// --- closeSpendLine ------------------------------------------------------------

function stateHome(t) {
  const dir = mkdtempSync(join(tmpdir(), 'run-spend-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

const plant = (home, runId, event) => {
  const result = appendRunLogEvent(home, { runId, change: 'add-widget', type: 'agent-result', source: 'transcript', ...event })
  assert.equal(result.written, true, result.reason)
}
const plantTwo = (home, runId) => {
  plant(home, runId, {
    agentId: 'a1',
    kind: 'implementer',
    servedModels: ['claude-opus-5-5'],
    usage: usage({ inputTokens: 1_000_000 })
  })
  plant(home, runId, {
    agentId: 'a2',
    kind: 'verify',
    servedModels: ['claude-sonnet-5-5'],
    usage: usage({ outputTokens: 1_000_000 })
  })
}

test('run-spend: closeSpendLine reads the run file and prices its two agent results', async t => {
  const home = stateHome(t)
  plantTwo(home, 'run-1')
  const { closeSpendLine } = await mod()
  const text = closeSpendLine(home, 'run-1')
  assert.ok(text.startsWith('spend: $14.0000 at list price (anthropic-list-2026-12), 2 of 2 agent results priced'), text)
  assert.ok(text.includes('1,000,000 in, 1,000,000 out, 0 cache read, 0 cache write'), text)
  assert.ok(!text.includes('not read') && !text.includes('unrecorded'), text)
  assert.equal(closeSpendLine(home, 'run-1', undefined), text)
})

test('run-spend: closeSpendLine counts an agent recorded twice one time', async t => {
  const home = stateHome(t)
  plantTwo(home, 'run-1')
  plantTwo(home, 'run-1')
  const { closeSpendLine } = await mod()
  assert.ok(closeSpendLine(home, 'run-1').includes('$14.0000 at list price'))
})

test('run-spend: closeSpendLine counts a torn line in the tail', async t => {
  const home = stateHome(t)
  plantTwo(home, 'run-1')
  appendFileSync(runLogPath(home, 'run-1'), '{"schema":"interlock.ship-run/1","type":"agent-res\n')
  const { closeSpendLine } = await mod()
  const text = closeSpendLine(home, 'run-1')
  assert.ok(text.includes('2 of 2 agent results priced'), text)
  assert.ok(text.endsWith('; 1 trajectory lines not read'), text)
})

test('run-spend: closeSpendLine reads the partial join only on a hooks-supplied host', async t => {
  const home = stateHome(t)
  plantTwo(home, 'run-1')
  const { closeSpendLine } = await mod()

  const partial = closeSpendLine(home, 'run-1', { cacheFromHooks: true, briefed: 3, unrecorded: 1 })
  assert.ok(partial.includes('2 of 2 agent results priced'), partial)
  assert.ok(partial.endsWith('; 1 of 3 agents unrecorded'), partial)

  for (const joined of [
    { cacheFromHooks: false, briefed: 3, unrecorded: 1 },
    { cacheFromHooks: true, briefed: 3, unrecorded: 0 },
    { cacheFromHooks: true, briefed: 0, unrecorded: 0 },
    {}
  ]) {
    const quiet = closeSpendLine(home, 'run-1', joined)
    assert.ok(!quiet.includes('unrecorded'), `${JSON.stringify(joined)}: ${quiet}`)
  }
})

test('run-spend: closeSpendLine names a run with no agent result and a join that matched none', async t => {
  const home = stateHome(t)
  appendRunLogEvent(home, { runId: 'run-1', change: 'add-widget', type: 'run-start' })
  const { closeSpendLine } = await mod()
  assert.equal(
    closeSpendLine(home, 'run-1', { cacheFromHooks: true, briefed: 1, unrecorded: 1 }),
    'spend: not established (the run recorded no agent result); 1 of 1 agents unrecorded'
  )
})

test('run-spend: closeSpendLine says an absent trajectory file is absent, with its path', async t => {
  const home = stateHome(t)
  const { closeSpendLine } = await mod()
  const text = closeSpendLine(home, 'never-written')
  assert.equal(text, `spend: not established (the trajectory file is absent: ${runLogPath(home, 'never-written')})`)
})

test('run-spend: closeSpendLine says a run with no id recorded no agent result and reads no file', async t => {
  const home = stateHome(t)
  plantTwo(home, 'run-1')
  const { closeSpendLine } = await mod()
  for (const runId of [undefined, null, '', '   ', 42]) {
    assert.equal(
      closeSpendLine(home, runId),
      'spend: not established (the run has no id, so it recorded no agent result)',
      String(runId)
    )
  }
})

test('run-spend: closeSpendLine says an unreadable trajectory could not be read', async t => {
  const home = stateHome(t)
  mkdirSync(runLogPath(home, 'run-1'), { recursive: true })
  const { closeSpendLine } = await mod()
  const text = closeSpendLine(home, 'run-1')
  assert.ok(text.startsWith('spend: not established (the trajectory could not be read: '), text)
  assert.ok(!text.includes('$'), text)
})

test('run-spend: closeSpendLine never throws, whatever it is given', async t => {
  const home = stateHome(t)
  plantTwo(home, 'run-1')
  const { closeSpendLine } = await mod()
  const odd = [undefined, null, 7, {}, [], 'not-a-join']
  for (const joined of odd) {
    assert.equal(typeof closeSpendLine(home, 'run-1', joined), 'string')
  }
  for (const badHome of [undefined, null, '', 7, {}, '/definitely/not/a/state/home']) {
    const text = closeSpendLine(badHome, 'run-1', odd[0])
    assert.equal(typeof text, 'string')
    assert.ok(text.startsWith('spend: not established ('), text)
  }
})

test('run-spend: a spec session with one host total covers its other rows, and a lane is never covered', async () => {
  const spec = over => row({ kind: 'spec-session', source: 'envelope', ...over })
  const lane = over => row({ agentId: 'l1', ...over })
  assert.deepEqual((await summarize([spec({ hostCostUsd: 5 }), spec(), spec(), lane()])).hostCost, { results: 1, usd: 5, covered: 2 })
  // No total was given: nothing is covered.
  assert.deepEqual((await summarize([spec(), spec(), lane({ hostCostUsd: 1 })])).hostCost, { results: 1, usd: 1 })
  assert.deepEqual((await summarize([spec({ hostCostUsd: 5 }), lane()])).hostCost, { results: 1, usd: 5 })
})
