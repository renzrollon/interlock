// The proof comment and its checks (proof-comment).
//
// `lib/settle-proof.mjs` exports `renderProof(manifest, { uploads, transcripts, home }) ->
// { text, chars, embedded, attached, notUploaded, replaced, cut }`, `renderSummary(manifest)`,
// `uploadLines`, `checkRendered(manifest, html) -> { ok, line, images }` and
// `checkPosted(manifest, { rendered, answer }) -> { ok, line, comment }`.
//
// `uploads` maps an artefact id to the platform's upload answer and `transcripts` maps an artefact
// id to its text; `shownStrings` takes the same `transcripts`. A check reads the render's counts
// from `manifest.comment`. The manifests are written here; no bound is spelled, each is read from
// LIMITS. The modules are read through `await import`.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const proofModule = () => import('../../lib/settle-proof.mjs')
const manifestModule = () => import('../../lib/proof-manifest.mjs')
const limits = async () => (await import('../../lib/limits.mjs')).LIMITS

const AT = '2026-12-30T10:00:00.000Z'
const HOME = '/Users/markable'
const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const BASE = 'fedcba9876543210fedcba9876543210fedcba98'
const PR_URL = 'https://gitlab.example.com/group/app/-/merge_requests/342'
const PR = { url: PR_URL, number: 342, host: 'gitlab.example.com', project: 'group/app' }

const gateRow = (id, extra = {}) => ({
  id, phase: 'gate', where: '.', command: 'npm test', exitCode: 0, durationMs: 1200, runs: 1, state: 'passed', blocking: true, timedOut: false, ...extra
})
const artefact = (n, extra = {}) => ({
  id: `a${n}`, recipe: 'decks', path: `decks/shot-${String(n).padStart(3, '0')}.png`, class: 'image', raw: false,
  sha256: String(n).padStart(64, 'f'), bytes: 1000 + n, upload: true, embed: true, leftOut: null, ...extra
})
const fileArtefact = (n, extra = {}) => artefact(n, { class: 'file', path: `decks/file-${n}.pptx`, embed: false, ...extra })
const logArtefact = (n, extra = {}) => artefact(n, { class: 'transcript', path: `decks/run-${n}.log`, upload: false, embed: false, ...extra })
const testCase = (id, ids, extra = {}) => ({ id, title: `Case ${id}`, recipe: 'decks', artefacts: ids, state: 'captured', reason: null, ...extra })
const finding = (id, severity, extra = {}) => ({ id, severity, where: 'Deck, slide 3', what: 'the title spills its box', evidence: 'seen in shot 1', ...extra })

const manifestOf = (extra = {}) => ({
  schema: 'interlock.proof/1', at: AT, change: 'add-thing', platform: 'gitlab', pr: PR, head: HEAD, target: 'main',
  baseSha: BASE, mergeTree: 'c'.repeat(40), sameAsHead: false, behind: 2, linked: [],
  gate: [gateRow('g1')], gateState: 'green',
  recipes: [{ id: 'decks', kind: 'document', state: 'captured', reason: null, corrections: [] }],
  tcs: [testCase('TC-01', []), testCase('TC-02', [])],
  artefacts: [], looked: 0, notLooked: 0,
  checks: [{ check: 'No text spills its box', result: 'none seen' }],
  findings: [], owed: [{ before: 'merging', what: 'Open the deck', source: 'session' }], notRun: [],
  privacy: { scanned: 3, hits: 0, notChecked: [] }, comment: null,
  ...extra
})

const answers = artefacts => Object.fromEntries(artefacts.map(a => [a.id, { url: `/uploads/${a.id.padStart(8, '0')}/${a.path.split('/').pop()}` }]))

async function render(manifest, { uploads = answers(manifest.artefacts.filter(a => a.upload)), transcripts = {} } = {}) {
  const { renderProof } = await proofModule()
  return renderProof(manifest, { uploads, transcripts, home: HOME })
}

/** Lines outside fenced blocks, with inline code spans taken out. */
function outsideCode(text) {
  let fence = null
  const out = []
  for (const line of text.split('\n')) {
    const mark = /^\s*(`{3,})/.exec(line)?.[1]
    if (fence) {
      if (mark && mark.length >= fence.length && line.trim() === mark) fence = null
    } else if (mark) fence = mark
    else out.push(line.replace(/`[^`]*`/g, ''))
  }
  return out.join('\n')
}
const count = (text, pattern) => (text.match(pattern) || []).length
const embeds = text => count(outsideCode(text), /!\[|<img/g)
function section(text, heading) {
  const lines = text.split('\n')
  const at = lines.findIndex(l => l.startsWith(heading))
  assert.ok(at >= 0, heading)
  const level = heading.match(/^#+/)[0].length
  const end = lines.findIndex((l, i) => i > at && new RegExp(`^#{1,${level}} `).test(l))
  return lines.slice(at, end < 0 ? lines.length : end).join('\n')
}
const resultLine = text => text.split('\n').find(l => l.startsWith('**Result:**'))

/** A brief and its records, for the cases that build the manifest before they render it. */
async function built({ steps, exec, artefacts = [], looked = [] }) {
  const { buildManifest } = await manifestModule()
  const brief = {
    schema: 'interlock.proof-brief/1', change: 'add-thing', platform: 'gitlab', pr: PR, head: HEAD, target: 'main', scratch: '/private/tmp/s',
    linked: [], steps, recipes: [{ id: 'decks', kind: 'web', state: 'planned', reason: null, corrections: [], tcs: ['TC-01'] }],
    tcs: [{ id: 'TC-01', title: 'Deck opens', recipe: 'decks' }], notRun: [], privacy: { allow: [], deny: [] }
  }
  const trees = { scratch: brief.scratch, main: { state: 'built', head: HEAD, baseSha: BASE, mergeTree: 'c'.repeat(40), sameAsHead: false, behind: 2 }, linked: [] }
  return buildManifest({ brief, trees, exec, artefacts, record: { looked, unseen: [], checks: [], findings: [], owed: [] }, notChecked: [], at: AT })
}
const briefStep = (id, phase, extra = {}) => ({ id, phase, kind: 'unit', recipe: null, command: `run ${id}`, cwd: '/private/tmp/s/tree', blocking: true, ...extra })
const ran = (command, exitCode = 0) => ({ kind: 'unit', command, exitCode, durationMs: 40, at: AT })

test('proof rules: Failure — a link that opens a door, in every kind of shown text', async () => {
  const log = logArtefact(1)
  const m = manifestOf({
    artefacts: [log],
    tcs: [testCase('TC-01', ['a1'])],
    findings: [finding('B1', 'blocker', { evidence: 'see https://a.test/i?token=abc123' })]
  })
  const r = await render(m, { transcripts: { a1: 'GET https://a.test/i?X-Amz-Signature=deadbeef01&x=1' } })
  assert.ok(r.text.includes('https://a.test/i?X-Amz-Signature=[secret]&x=1'), r.text)
  assert.ok(r.text.includes('https://a.test/i?token=[secret]'))
  assert.ok(!r.text.includes('deadbeef01') && !r.text.includes('abc123'))
  assert.equal(r.replaced, 2)
  const last = r.text.trimEnd().split('\n').at(-1)
  assert.match(last, /\b2 secret/)
})

test('proof rules: Edge case — the scan reads every string the comment shows', async () => {
  let n = 0
  const mark = () => `zzm${++n}zz`
  const log = logArtefact(2, { recipe: mark(), path: `decks/${mark()}.log` })
  const image = artefact(1, { path: `decks/${mark()}.png` })
  const out = artefact(3, { class: 'file', path: `decks/${mark()}.zip`, upload: false, leftOut: mark() })
  const m = manifestOf({
    change: mark(), target: mark(),
    linked: [{ url: 'https://gitlab.example.com/group/kit/-/merge_requests/48', repo: mark(), head: HEAD, mergeTree: null, state: 'not tested', reason: mark() }],
    gate: [gateRow('g1', { where: mark(), command: mark() })],
    recipes: [{ id: mark(), kind: 'web', state: 'unavailable', reason: mark(), corrections: [] }],
    tcs: [testCase('TC-01', ['a1', 'a2'], { title: mark() }), testCase('TC-02', [], { title: mark(), state: 'owed', reason: mark(), recipe: mark() })],
    artefacts: [image, log, out],
    checks: [{ check: mark(), result: mark() }],
    findings: [finding('B1', 'blocker', { where: mark(), what: mark(), evidence: mark() }), finding('S1', 'suggestion', { where: mark(), what: mark(), evidence: mark() })],
    owed: [{ before: mark(), what: mark(), source: 'session' }],
    notRun: [{ what: mark(), why: mark() }]
  })
  const transcripts = { a2: mark() }
  const r = await render(m, { transcripts })
  const { shownStrings } = await manifestModule()
  const listed = shownStrings(m, transcripts)
  const shown = Array.from({ length: n }, (_, i) => `zzm${i + 1}zz`).filter(x => r.text.includes(x))
  assert.ok(shown.length >= 12, `only ${shown.length} markers are shown`)
  for (const marker of shown) {
    const entry = listed.find(s => String(s.text).includes(marker))
    assert.ok(entry?.place, `${marker} is shown and the scan does not read it`)
  }
})

test('proof rules: Edge case — a suite that passed and a linked gate nobody ran', async () => {
  const m = await built({ steps: [briefStep('g1', 'gate'), briefStep('l1-1', 'linked-gate')], exec: { g1: [ran('run g1')] } })
  assert.equal(m.gateState, 'incomplete')
  assert.match(resultLine((await render(m)).text), /1 of 2 blocking steps/)
})

test('proof rules: Edge case — an end-to-end step that failed', async () => {
  const m = await built({
    steps: [briefStep('g1', 'gate'), briefStep('g2', 'gate', { kind: 'e2e', blocking: false })],
    exec: { g1: [ran('run g1')], g2: [ran('run g2', 1)] }
  })
  assert.equal(m.gateState, 'green')
  const { text } = await render(m)
  assert.ok(section(text, '### Gate').split('\n').some(l => l.includes('run g2') && /failed/i.test(l)))
  assert.match(resultLine(text), /1 step that does not block failed/)
})

test('proof rules: Happy path — the bounds are published', async () => {
  const L = await limits()
  const cli = fileURLToPath(new URL('../../cli/interlock', import.meta.url))
  const text = execFileSync(process.execPath, [cli, 'limits'], { encoding: 'utf8' })
  const json = JSON.parse(execFileSync(process.execPath, [cli, 'limits', '--json'], { encoding: 'utf8' }))
  for (const key of ['maxProofCommentChars', 'maxProofImages', 'maxProofFileBytes', 'maxProofTranscriptChars', 'maxProofLooks']) {
    assert.ok(Number.isInteger(L[key]) && L[key] > 0, key)
    assert.equal(json.limits[key], L[key], key)
    assert.match(text, new RegExp(`proof.*\\s${L[key]}\\s*$`, 'im'), key)
  }
})

test('proof rules: Failure — more images than the bound', async () => {
  const L = await limits()
  const images = Array.from({ length: L.maxProofImages + 2 }, (_, i) => artefact(i + 1))
  const r = await render(manifestOf({ artefacts: images, tcs: [testCase('TC-01', images.map(a => a.id))] }))
  assert.equal(count(outsideCode(r.text), /!\[/g), L.maxProofImages)
  assert.equal(r.embedded, L.maxProofImages)
  const listed = section(r.text, '### Artefacts')
  for (const a of images.slice(L.maxProofImages)) assert.ok(listed.includes(answers([a])[a.id].url), a.id)
})

test('proof rules: Edge case — a file over the size bound, and a long transcript', async () => {
  const L = await limits()
  const big = L.maxProofFileBytes + 1
  const m = await built({
    steps: [briefStep('c-decks-1', 'capture', { recipe: 'decks', blocking: false })],
    exec: { 'c-decks-1': [ran('run c-decks-1')] },
    artefacts: [
      { recipe: 'decks', path: 'decks/big.pptx', bytes: big, sha256: '1'.repeat(64) },
      { recipe: 'decks', path: 'decks/run.log', bytes: 2 * L.maxProofTranscriptChars, sha256: '2'.repeat(64) }
    ]
  })
  const file = m.artefacts.find(a => a.path === 'decks/big.pptx')
  assert.equal(file.upload, false)
  assert.ok(file.leftOut)
  const log = m.artefacts.find(a => a.path === 'decks/run.log')
  const { text } = await render(m, { transcripts: { [log.id]: 'q'.repeat(2 * L.maxProofTranscriptChars) } })
  assert.ok(text.split('\n').some(l => l.includes('big.pptx') && l.replace(/[,  ]/g, '').match(new RegExp(`${big}|10(\\.\\d+)?MiB|10(\\.\\d+)?MB`, 'i'))), 'left out with its size')
  assert.equal(count(text, /q/g) - count(text.replace(/q{2,}/g, ''), /q/g), L.maxProofTranscriptChars)
  assert.ok(text.split('\n').some(l => /cut/i.test(l) && l.replace(/,/g, '').includes(String(L.maxProofTranscriptChars))), 'says how many were cut')
})

test('proof rules: Happy path — a comment under the bound carries no cut line', async () => {
  const r = await render(manifestOf())
  assert.ok(!r.text.split('\n').some(l => l.startsWith('CUT:')))
  assert.ok(!r.cut)
  assert.equal(r.chars, r.text.length)
})

test('proof rules: Edge case — a comment over its bound keeps what matters', async () => {
  const L = await limits()
  const logs = Array.from({ length: 40 }, (_, i) => logArtefact(i + 1))
  const transcripts = Object.fromEntries(logs.map(a => [a.id, 'line of output\n'.repeat(L.maxProofTranscriptChars / 10)]))
  assert.ok(Object.keys(transcripts).length * L.maxProofTranscriptChars > L.maxProofCommentChars)
  const m = manifestOf({
    artefacts: logs,
    tcs: [testCase('TC-01', logs.map(a => a.id))],
    findings: [finding('B1', 'blocker', { where: 'slide nine' }), finding('B2', 'blocker', { where: 'slide ten' })],
    owed: [{ before: 'merging', what: 'first owed', source: 'session' }, { before: 'release', what: 'second owed', source: 'session' }]
  })
  const { text } = await render(m, { transcripts })
  assert.ok(text.length <= L.maxProofCommentChars, String(text.length))
  for (const kept of ['npm test', 'slide nine', 'slide ten', 'first owed', 'second owed']) assert.ok(text.includes(kept), kept)
  assert.ok(text.trimEnd().split('\n').at(-1).startsWith('CUT:'))
})

test('proof rules: Failure — one blocker longer than the whole bound', async () => {
  const L = await limits()
  const owed = Array.from({ length: 500 }, (_, i) => ({ before: 'merging', what: `owed-row-${i}-end ${'x'.repeat(200)}`, source: 'session' }))
  const m = manifestOf({
    findings: [finding('B1', 'blocker', { where: 'slide nine', evidence: 'y'.repeat(2 * L.maxProofCommentChars) })],
    owed
  })
  const { text } = await render(m)
  assert.ok(text.length <= L.maxProofCommentChars, String(text.length))
  assert.ok(text.includes('slide nine'))
  assert.ok(text.split('\n').some(l => /\d[\d,]* (more )?characters?/i.test(l) && /cut/i.test(l)), 'the characters cut')
  const left = owed.length - count(text, /owed-row-\d+-end/g)
  assert.ok(left > 0)
  assert.ok(text.split('\n').some(l => new RegExp(`\\b${left}\\b`).test(l) && /owed|row/i.test(l)), `${left} rows left out`)
})

test('proof rules: Happy path — the sections in order', async () => {
  const images = [artefact(1), artefact(2)]
  const file = fileArtefact(3)
  const m = manifestOf({
    artefacts: [...images, file],
    tcs: [testCase('TC-01', ['a1']), testCase('TC-02', ['a2'])],
    findings: [finding('S1', 'suggestion')]
  })
  const { text } = await render(m)
  let fenced = false
  const headings = []
  for (const line of text.split('\n')) {
    if (/^```/.test(line)) fenced = !fenced
    else if (!fenced && /^#{1,6} /.test(line)) headings.push(line.startsWith('## Test proof:') ? '## Test proof:' : line)
  }
  assert.deepEqual(headings, [
    '## Test proof:', '### Gate', '### Not run', '### Merge status', '### Screenshots',
    '### What the renders show', '### Findings', '### Still owed (by a person)', '### Artefacts'
  ])
  const result = resultLine(text)
  assert.match(result, /green/)
  assert.match(result, /\b(2 of 2|two of two)\b/i)
  assert.match(result, /\b(no|0) blocker/i)
  assert.match(result, /\b(1|one) check/i)
  const merge = section(text, '### Merge status')
  assert.ok(merge.includes(BASE.slice(0, 7)), merge)
  assert.match(merge, /\b2 commit/)
})

test('proof rules: Edge case — the same manifest renders the same bytes', async () => {
  const m = manifestOf({ artefacts: [artefact(1)], tcs: [testCase('TC-01', ['a1'])] })
  assert.equal((await render(m)).text, (await render(m)).text)
})

test('proof rules: Edge case — a proof with no capture', async () => {
  const owedCase = id => testCase(id, [], { state: 'owed', recipe: null, reason: 'the plan names no recipe for it' })
  const m = manifestOf({ recipes: [], tcs: ['TC-01', 'TC-02', 'TC-03'].map(owedCase), owed: [] })
  const { text } = await render(m)
  assert.match(section(text, '### Screenshots'), /nothing (was )?captured/i)
  const still = section(text, '### Still owed')
  for (const id of ['TC-01', 'TC-02', 'TC-03']) assert.ok(still.split('\n').some(l => l.startsWith('|') && l.includes(id)), id)
  assert.ok(section(text, '### Gate').includes('npm test'))
})

test('proof rules: Failure — a finding that tries to embed an image', async () => {
  const m = manifestOf({ findings: [finding('B1', 'blocker', { what: '![x](https://example.com/x.png) <img src=y>' })] })
  const r = await render(m)
  assert.equal(embeds(r.text), 0)
  assert.equal(r.embedded, 0)
})

test('proof rules: Edge case — a command with a pipe and a backtick', async () => {
  const m = manifestOf({ gate: [gateRow('g1', { command: 'cat a | grep `x`' })] })
  const row = section((await render(m)).text, '### Gate').split('\n').find(l => l.includes('grep'))
  assert.equal(row.split(/(?<!\\)\|/).length - 2, 3, row)
})

test('proof rules: Failure — an address, a mention and a reference', async () => {
  const url = 'https://evil.test/](x)'
  const m = manifestOf({
    checks: [{ check: 'links', result: 'see https://example.com, @team and #12' }],
    notRun: [{ what: url, why: 'named in the description and not passed with --with' }]
  })
  const { text } = await render(m)
  for (const value of ['https://example.com', '@team', '#12', '](x)']) {
    assert.ok(text.includes(value), value)
    assert.ok(!outsideCode(text).includes(value), `${value} stands outside a code span`)
  }
})

test('proof rules: Failure — a transcript that closes a fence and writes markup', async () => {
  const body = ['```', '[x](https://example.com)', '![x](https://example.com/x.png)', '@team', '/approve']
  const m = manifestOf({ artefacts: [logArtefact(1)], tcs: [testCase('TC-01', ['a1'])] })
  const plain = await render(m, { transcripts: { a1: 'ok' } })
  const r = await render(m, { transcripts: { a1: body.join('\n') } })
  const parts = r.text.split(/^````$/m)
  assert.equal(parts.length, 3, 'one opening and one closing fence of four backticks')
  const inside = parts[1].split('\n')
  for (const line of body) assert.ok(inside.includes(line), line)
  for (const line of body.slice(1)) assert.ok(![parts[0], parts[2]].join('\n').split('\n').includes(line), line)
  assert.equal(r.embedded, plain.embedded)
})

test('proof rules: Edge case — colour codes, an override and a long run of backticks', async () => {
  const evidence = '\u001b[31mfirst line\u001b[0m \u202e\nsecond ``````'
  const { text } = await render(manifestOf({ findings: [finding('B1', 'blocker', { evidence })] }))
  assert.ok(!text.includes('\u001b') && !text.includes('\u202e') && !text.includes('[31m'))
  const lines = text.split('\n')
  assert.ok(lines.some(l => l.trim() === 'first line'))
  assert.ok(lines.some(l => l.trim() === 'second ``````'))
  assert.equal(count(text, /^```````$/gm) >= 1, true, 'a fence of seven')
  assert.ok(!/`{8}/.test(text))
})

const sevenAndFour = () => {
  const images = Array.from({ length: 7 }, (_, i) => artefact(i + 1))
  const files = Array.from({ length: 4 }, (_, i) => fileArtefact(i + 8))
  return manifestOf({
    artefacts: [...images, ...files],
    tcs: [testCase('TC-01', images.slice(0, 3).map(a => a.id)), testCase('TC-02', images.slice(3).map(a => a.id))]
  })
}
const links = text => count(outsideCode(text), /(?<!!)\[[^\]]*\]\(\/uploads\//g)

test('proof rules: Happy path — seven images embedded', async () => {
  const m = sevenAndFour()
  const uploads = answers(m.artefacts)
  const r = await render(m, { uploads })
  assert.equal(count(outsideCode(r.text), /!\[/g), 7)
  assert.equal(links(r.text), 4)
  for (const a of m.artefacts) assert.ok(r.text.includes(`](${uploads[a.id].url})`), a.id)
  assert.equal(r.embedded, 7)
})

test('proof rules: Failure — an upload that did not answer', async () => {
  const m = sevenAndFour()
  const uploads = answers(m.artefacts)
  delete uploads.a3
  const r = await render(m, { uploads })
  assert.equal(count(outsideCode(r.text), /!\[/g), 6)
  assert.equal(r.embedded, 6)
  assert.ok(r.text.split('\n').some(l => l.includes('shot-003') && /not uploaded/i.test(l)))
})

test('proof rules: an upload answer whose url is no plain path under /uploads/ is not uploaded', async () => {
  const m = sevenAndFour()
  for (const url of ['https://evil.test/x.png', '/uploads/a b.png', '/uploads/x.png) @team', '/other/x.png']) {
    const r = await render(m, { uploads: { ...answers(m.artefacts), a3: { url } } })
    assert.equal(r.embedded, 6, url)
    assert.ok(!outsideCode(r.text).includes(url), url)
  }
})

test('proof rules: Happy path — a GitHub proof', async () => {
  const images = [artefact(1), artefact(2), artefact(3)]
  const m = manifestOf({ platform: 'github', artefacts: images, tcs: [testCase('TC-01', ['a1', 'a2', 'a3'])] })
  const r = await render(m, { uploads: {} })
  assert.equal(embeds(r.text), 0)
  assert.equal(r.embedded, 0)
  const table = section(r.text, '### Artefacts')
  for (const a of images) assert.ok(table.includes(a.path.split('/').pop()), a.path)
})

const posted = (embedded = 7, extra = {}) =>
  manifestOf({ comment: { file: 'comment.md', embedded, attached: { images: embedded, files: 4 }, chars: 100, cut: false }, ...extra })

test('proof rules: Happy path — seven images rendered and a body that matches', async () => {
  const { checkRendered, checkPosted } = await proofModule()
  const m = posted()
  const html = '<p><img src="x"></p>\n'.repeat(7)
  const rendering = checkRendered(m, html)
  assert.equal(rendering.ok, true)
  assert.equal(rendering.line, 'render check: 7 image(s)')
  const r = checkPosted(m, { rendered: 'one\ntwo\n', answer: { id: 99, body: 'one\ntwo' } })
  assert.equal(r.ok, true)
  assert.equal(r.line, `proof posted: ${PR_URL}#note_99`)
  assert.equal(r.comment.url, `${PR_URL}#note_99`)
  assert.equal(r.comment.bodyMatches, true)
})

test('proof rules: Failure — the platform rendered fewer images', async () => {
  const { checkRendered } = await proofModule()
  const r = checkRendered(posted(), '<img src="x">'.repeat(6))
  assert.equal(r.ok, false)
  assert.equal(r.line, 'PROOF RENDER MISMATCH: the platform rendered 6 image(s), the comment embeds 7')
})

test('proof rules: Failure — a posted body that differs', async () => {
  const { checkPosted } = await proofModule()
  const r = checkPosted(posted(), { rendered: 'one\ntwo\n', answer: { id: 99, body: 'one\ntwX\n' } })
  assert.equal(r.ok, false)
  assert.match(r.line, /^PROOF BODY DIFFERS:.*\d/)
  assert.equal(r.comment.url, `${PR_URL}#note_99`)
  assert.equal(r.comment.bodyMatches, false)
})

test("proof rules: Edge case — a GitLab note's address", async () => {
  const { checkPosted } = await proofModule()
  const r = checkPosted(posted(), { rendered: 'x\n', answer: { id: 1234, body: 'x' } })
  assert.equal(r.comment.url, `${PR_URL}#note_1234`)
})

test('proof rules: a GitHub answer gives the comment its own address', async () => {
  const { checkPosted } = await proofModule()
  const url = 'https://github.com/o/r/pull/7#issuecomment-5'
  const r = checkPosted(posted(0, { platform: 'github' }), { rendered: 'x\n', answer: { id: 5, html_url: url, body: 'x' } })
  assert.equal(r.comment.url, url)
})

test('proof rules: Happy path — a posted proof', async () => {
  const { renderSummary } = await proofModule()
  const url = `${PR_URL}#note_99`
  const line = renderSummary(posted(7, {
    comment: { embedded: 7, attached: { images: 7, files: 4 }, url, id: 99, bodyMatches: true }
  }))
  assert.ok(line.startsWith('- Proof: 7 image(s), 4 file(s), gate green'), line)
  assert.ok(line.endsWith(url), line)
  assert.ok(!line.includes('\n'))
})

test('proof rules: Edge case — a proof that attached nothing', async () => {
  const { renderSummary } = await proofModule()
  const line = renderSummary(manifestOf({
    platform: 'github',
    artefacts: [artefact(1), artefact(2), artefact(3), fileArtefact(4)],
    comment: { embedded: 0, attached: { images: 0, files: 0 }, url: 'https://github.com/o/r/pull/7#issuecomment-5', id: 5, bodyMatches: true }
  }))
  assert.ok(line.startsWith('- Proof: nothing attached, 3 image(s) and 1 file(s) listed'), line)
  assert.ok(!/in the comment/i.test(line), line)
})

test('proof rules: Edge case — a proof that was not posted', async () => {
  const { renderSummary } = await proofModule()
  const line = renderSummary(manifestOf())
  assert.match(line, /not posted/i)
  assert.ok(line.includes(HEAD.slice(0, 7)), line)
  assert.ok(!line.includes('http'), line)
})

test('proof rules: a tested linked pull request names the commit it was merged onto', async () => {
  const linked = [{ url: 'https://gitlab.example.com/group/kit/-/merge_requests/48', repo: 'gitlab.example.com/group/kit', head: HEAD, target: 'develop', baseSha: 'd'.repeat(40), mergeTree: 'e'.repeat(40), state: 'tested', reason: null }]
  const line = (await render(manifestOf({ linked }))).text.split('\n').find(l => l.startsWith('Linked '))
  assert.ok(line.includes(`tested onto \`develop\` at \`${'d'.repeat(7)}`), line)
})

test('proof rules: the CUT line names only what was there to cut', async () => {
  const { LIMITS } = await import('../../lib/limits.mjs')
  const owed = Array.from({ length: 900 }, (_, i) => ({ before: 'merging', what: `Open page ${i} ${'x'.repeat(100)}`, source: 'session' }))
  const r = await render(manifestOf({ owed, checks: [] }))
  assert.ok(r.text.length <= LIMITS.maxProofCommentChars)
  const last = r.text.trimEnd().split('\n').at(-1)
  assert.match(last, /^CUT: owed rows, to keep/)
})

test('proof rules: the summary counts the linked pull requests that were not tested', async () => {
  const { renderSummary } = await proofModule()
  const row = state => ({ url: 'https://gitlab.example.com/group/kit/-/merge_requests/48', repo: 'gitlab.example.com/group/kit', head: HEAD, state, reason: null })
  assert.match(renderSummary(manifestOf({ linked: [row('tested'), row('not tested')] })), /gate green, 1 linked pull request\(s\) not tested, head /)
  assert.doesNotMatch(renderSummary(manifestOf({ linked: [row('tested')] })), /linked/)
})

test('proof rules: a linked pull request nothing ran in does not read as tested', async () => {
  const { renderSummary } = await proofModule()
  const linked = [{ url: 'https://gitlab.example.com/group/kit/-/merge_requests/48', repo: 'gitlab.example.com/group/kit', head: HEAD, target: 'develop', baseSha: 'd'.repeat(40), mergeTree: 'e'.repeat(40), state: 'tested', gated: false, reason: null }]
  const line = (await render(manifestOf({ linked }))).text.split('\n').find(l => l.startsWith('Linked '))
  assert.match(line, /: merged, and nothing ran in it onto /)
  assert.doesNotMatch(line, /tested/)
  assert.match(renderSummary(manifestOf({ linked })), /1 linked pull request\(s\) not tested/)
})

test('proof comment: a file nobody could size shows a dash', async () => {
  const link = artefact(2, { path: 'decks/link.png', bytes: null, sha256: null, upload: false, embed: false, leftOut: 'not a regular file' })
  const { text } = await render(manifestOf({ artefacts: [fileArtefact(1), link] }))
  const row = name => text.split('\n').find(l => l.startsWith('| ') && l.includes(name))
  assert.match(row('link.png'), /\| - \| - \| left out: .*not a regular file/)
  assert.match(row('file-1.pptx'), /\| 1001 bytes \|/)
  assert.doesNotMatch(text, /\bnull\b/)
})

test('proof rules: Failure — a transcript that is left out', async () => {
  const logs = [logArtefact(1, { leftOut: 'larger than the file bound (99 bytes)', bytes: 99, sha256: null }), logArtefact(2, { leftOut: 'not UTF-8 text' }), logArtefact(3)]
  const { text, notUploaded } = await render(manifestOf({ artefacts: logs, tcs: [testCase('TC-01', ['a1'], { state: 'owed', reason: 'every file it left was left out: larger than the file bound (99 bytes)' })] }), { transcripts: { a3: 'shown' } })
  const rows = text.slice(text.indexOf('### Artefacts')).split('\n').filter(l => l.startsWith('| a'))
  assert.equal(rows.length, 2, rows.join('\n'))
  assert.match(rows[0], /run-1\.log.*99 bytes.*left out: .*larger than the file bound/)
  assert.match(rows[1], /run-2\.log.*left out: .*not UTF-8 text/)
  assert.ok(text.slice(0, text.indexOf('### Artefacts')).includes('every file it left was left out'), 'the owed row says why')
  // Its only copy is the one on disk, and the tester keeps that when a file is named here.
  assert.deepEqual(notUploaded.map(a => [a.id, a.reason]), [['a1', 'larger than the file bound (99 bytes)'], ['a2', 'not UTF-8 text']])
})

test('proof rules: the summary gives only an address on the pull request', async () => {
  const { renderSummary } = await proofModule()
  const at = url => renderSummary(posted(7, { comment: { embedded: 7, attached: { images: 7, files: 4 }, url, id: 99, bodyMatches: true } }))
  assert.ok(at(`${PR_URL}#note_99`).endsWith(`${PR_URL}#note_99`))
  for (const url of [`https://evil.example/#note_99`, `${PR_URL}#note_99\n## Merge confidence`, `${PR_URL}#a#b`, `${PR_URL}0#note_9`, PR_URL, `${PR_URL}#x](https://evil.example)`]) {
    const line = at(url)
    assert.ok(line.endsWith('posted, and its address could not be read'), line)
    assert.ok(!/evil|\n/.test(line), line)
  }
})

test('proof rules: Edge case — a transcript the comment cut', async () => {
  const L = await limits()
  const logs = [logArtefact(1), logArtefact(2)]
  const m = manifestOf({ artefacts: logs, tcs: [testCase('TC-01', ['a1', 'a2'])] })
  const whole = 'q'.repeat(L.maxProofTranscriptChars)
  const one = await render(m, { transcripts: { a1: whole, a2: `${whole}q` } })
  assert.deepEqual(one.notWhole, [{ id: 'a2', path: logs[1].path }])

  const many = Array.from({ length: Math.ceil(L.maxProofCommentChars / L.maxProofTranscriptChars) + 1 }, (_, i) => logArtefact(i + 1))
  const all = await render(manifestOf({ artefacts: many, tcs: [testCase('TC-01', many.map(a => a.id))] }), {
    transcripts: Object.fromEntries(many.map(a => [a.id, whole]))
  })
  assert.deepEqual(all.notWhole.map(a => a.id), many.map(a => a.id))
})
