// The HTML surface, tested as what it is: a pure function from the report
// object to a string.
//
// Three properties carry most of the weight here, and none of them is about
// appearance:
//
//   - absence never renders as a numeral, and always carries its reason;
//   - nothing in the document resolves to a host;
//   - a corpus file name containing markup renders inert.
//
// The third is not hypothetical. File names and unreadable-file reasons are
// read off disk, so they are untrusted input on a page a person opens in a
// browser.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { renderReportHtml } from '../../lib/report-html.mjs'
import { buildReport } from '../../lib/report.mjs'
import { REVIEW_METRICS_SCHEMA } from '../../lib/metrics.mjs'

/** A root with a receipt-bearing run, an outcome and a recognized metrics file. */
function populatedRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-html-'))
  const runs = join(dir, '.claude', 'ship', 'runs')
  mkdirSync(runs, { recursive: true })
  writeFileSync(
    join(runs, 'run-a.jsonl'),
    [
      { type: 'run-start', runId: 'run-a', change: 'add-widget', mode: 'checkpoint' },
      { type: 'cli-exit', runId: 'run-a', command: 'gate', exitCode: 1 },
      { type: 'cli-exit', runId: 'run-a', command: 'gate', exitCode: 0 },
      { type: 'cli-exit', runId: 'run-a', command: 'verify judge', exitCode: 0 },
      {
        type: 'run-receipt',
        runId: 'run-a',
        change: 'add-widget',
        halted: false,
        remediationRounds: 1,
        reviewRaised: 6,
        reviewSurviving: 2,
        reviewBlockers: 0,
        reviewWarnings: 2,
        planStatus: 'reused'
      },
      { type: 'run-complete', runId: 'run-a', leftoverTaskIds: [] }
    ]
      .map(e => JSON.stringify(e))
      .join('\n') + '\n'
  )

  const learning = join(dir, '.claude', 'learning')
  mkdirSync(learning, { recursive: true })
  writeFileSync(
    join(learning, 'outcomes.jsonl'),
    JSON.stringify({ change: 'add-widget', mode: 'checkpoint' }) + '\n'
  )

  const metrics = join(dir, '.claude', 'metrics')
  mkdirSync(metrics, { recursive: true })
  writeFileSync(
    join(metrics, 'review-add-widget-20260101-000000-000Z.json'),
    JSON.stringify({
      schema: REVIEW_METRICS_SCHEMA,
      timestamp: '2026-01-01T00:00:00.000Z',
      change: 'add-widget',
      counts: { raised: 6, dismissed: 3, droppedByQuality: 1, surviving: 2 }
    })
  )
  return dir
}

function emptyRoot() {
  return mkdtempSync(join(tmpdir(), 'interlock-html-empty-'))
}

function withRoot(make, fn) {
  const dir = make()
  try {
    return fn(dir)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

test('a populated report renders every indicator the object carries', () => {
  withRoot(populatedRoot, dir => {
    const report = buildReport(dir)
    const doc = renderReportHtml(report)

    assert.match(doc, /^<!doctype html>/)
    assert.match(doc, /<\/html>\s*$/)

    // One row per indicator the object carries, named rather than numbered so a
    // dropped row fails here rather than shifting the count quietly.
    for (const name of [
      'First-pass ship',
      'Remediation rounds per run',
      'Runs per change',
      'Plan-reuse status',
      'Plan revised mid-run',
      'Committed diff matches plan',
      'Findings dismissed at review',
      'Findings surviving to the verdict',
      'Gate exits non-zero'
    ]) {
      assert.ok(doc.includes(name), `the document must carry the ${name} indicator`)
    }

    // Values and denominators, in the same form the text surface uses.
    const fm = report.indicators.reviewFindings.fromMetrics
    assert.ok(
      doc.includes(`${(fm.dismissalShare.value * 100).toFixed(1)}%`),
      'the dismissal share must appear at the same precision as the text surface'
    )
    assert.ok(doc.includes(`of ${fm.dismissalShare.observedOf} observed`), 'the denominator must appear')

    // The gate-exit distribution is drawn, on one shared scale from a common origin.
    assert.match(doc, /<svg[^>]*class="mark"/)
    assert.match(doc, /bars share one count scale, common origin/)
  })
})

test('the document contains no reference resolving to a host', () => {
  withRoot(populatedRoot, dir => {
    const doc = renderReportHtml(buildReport(dir))
    // Any scheme-relative or absolute URL, and the tags that would fetch one.
    assert.doesNotMatch(doc, /\b(?:https?:)?\/\/[a-z0-9.-]+/i, 'no absolute or scheme-relative URL')
    assert.doesNotMatch(doc, /<link\b/i, 'no external stylesheet, font or icon')
    assert.doesNotMatch(doc, /<script\b/i, 'no script, inline or otherwise')
    assert.doesNotMatch(doc, /<img\b|<iframe\b|@import|url\(/i, 'no fetched asset')
    assert.match(doc, /<style>/, 'styling must be inline')
  })
})

test('both first-pass rows say what they did with a missing commit', () => {
  withRoot(emptyRoot, dir => {
    const report = buildReport(dir)
    const quiet = renderReportHtml(report)
    assert.doesNotMatch(quiet, /commit (refused|unknown):/)
    report.indicators.firstPassShip.commits = { refused: 2, unknown: 0 }
    report.indicators.leanFirstPass.commits = { refused: 0, unknown: 3 }
    const doc = renderReportHtml(report)
    assert.match(doc, /commit refused: 2 run\(s\)/)
    assert.match(doc, /commit unknown: 3 run\(s\)/)
  })
})

test('an unobserved indicator states its reason and never renders a numeral', () => {
  withRoot(emptyRoot, dir => {
    const report = buildReport(dir)
    const doc = renderReportHtml(report)

    assert.ok(doc.includes('UNOBSERVED'), 'absence is a word, not a blank')
    assert.ok(
      doc.includes(report.indicators.firstPassShip.rate.reason),
      'the reason the report gives must be the cell content'
    )

    // The reading cell of an unobserved indicator carries the word and its
    // reason — never a 0, a dash, or an empty cell.
    const readings = [...doc.matchAll(/<div class="ind-headline">([^<]*)<\/div>/g)].map(m => m[1])
    assert.ok(readings.length >= 9, `expected a reading per indicator, got ${readings.length}`)
    for (const reading of readings) {
      assert.ok(reading.trim(), 'no reading cell may be empty')
      assert.ok(
        reading === 'UNOBSERVED' || reading === 'NOT COMPUTABLE',
        `an empty corpus must not produce the numeral ${JSON.stringify(reading)}`
      )
    }
  })
})

test('a wholly empty corpus still yields a readable document that says so', () => {
  withRoot(emptyRoot, dir => {
    const doc = renderReportHtml(buildReport(dir))
    assert.match(doc, /Coverage — what the corpora can and cannot answer/)
    assert.ok(doc.includes('ABSENT'), 'a corpus that does not exist says so')
    assert.ok(
      doc.includes('does not exist — no ship run has recorded an outcome'),
      'and says why'
    )
    assert.ok(doc.indexOf('Coverage') < doc.indexOf('Indicators'), 'coverage precedes the indicators')
  })
})

test('coverage names its excluded files rather than counting them', () => {
  withRoot(emptyRoot, dir => {
    const metrics = join(dir, '.claude', 'metrics')
    mkdirSync(metrics, { recursive: true })
    writeFileSync(join(metrics, 'skill-written-findings.json'), JSON.stringify({ findings: [] }))

    const doc = renderReportHtml(buildReport(dir))
    assert.ok(doc.includes('skill-written-findings.json'), 'an excluded file is named')
    assert.match(doc, /Not counted, named rather than summarised/)
  })
})

test('a corpus file name carrying markup renders inert', () => {
  withRoot(emptyRoot, dir => {
    const metrics = join(dir, '.claude', 'metrics')
    mkdirSync(metrics, { recursive: true })
    // A file name is attacker-adjacent input: it comes off disk, and the report
    // names it verbatim. Angle brackets must survive as text, never as markup.
    // No "/" — that is a path separator, not a test of the renderer. The tag
    // is closed by the browser's parser either way if the escape is missing.
    const nasty = '<script>alert(1)<img src=x onerror=alert(2)>&"\'.json'
    writeFileSync(join(metrics, nasty), JSON.stringify({ schema: 'not-ours' }))

    const doc = renderReportHtml(buildReport(dir))
    assert.doesNotMatch(doc, /<script/i, 'the document must contain no script tag at all')
    assert.doesNotMatch(doc, /<img/i, 'nor an image tag smuggled in through a file name')
    assert.ok(doc.includes('&lt;script&gt;alert(1)&lt;img src=x onerror=alert(2)&gt;'), 'the name renders as text')
    assert.ok(doc.includes('&amp;&quot;&#39;.json'), 'every escapable character is escaped')
    // The schema string is untrusted for the same reason: it is parsed off disk.
    assert.ok(doc.includes('schema not-ours'))
  })
})

test('the renderer reads nothing and writes nothing', () => {
  // A hand-built object with no corpus behind it renders completely, which is
  // the whole claim of D4: the renderer cannot disagree with the other surfaces
  // because it never consults anything they consulted.
  const doc = renderReportHtml({
    schema: 'interlock.report/1',
    root: '/nowhere-at-all',
    filter: { since: null, change: null, maxRuns: 200 },
    coverage: null,
    indicators: null,
    gates: false,
    reason: 'EACCES: permission denied',
    note: 'the report could not be computed; nothing is asserted about the corpora'
  })
  assert.match(doc, /The report could not be computed/)
  assert.ok(doc.includes('EACCES: permission denied'))
  // An uncomputed report asserts nothing — not a figure, and not an absence
  // either. The two words still appear once each in the legend, which explains
  // them; what must not appear is a reading cell claiming one.
  assert.equal(
    [...doc.matchAll(/<div class="ind-headline">/g)].length,
    0,
    'nothing was measured, so nothing may be read'
  )
})

test('no threshold, target, trend or health colour is rendered', () => {
  withRoot(populatedRoot, dir => {
    const doc = renderReportHtml(buildReport(dir))

    // No trend arrow, no verdict word standing as a reading.
    assert.doesNotMatch(doc, /↑|↓|▲|▼|▴|▾/)
    const readings = [...doc.matchAll(/<div class="ind-headline">([^<]*)<\/div>/g)].map(m => m[1])
    for (const reading of readings) {
      assert.doesNotMatch(reading, /\b(?:PASS|FAIL|GOOD|BAD|HEALTHY|OK)\b/i, `reading ${reading}`)
    }

    // Marks are rectangles only. A threshold line or a target marker would have
    // to be a <line>, <circle>, <path> or <text> — the geometry the ban is
    // really about, since a rule drawn across a bar is a comparison.
    const svgs = [...doc.matchAll(/<svg[\s\S]*?<\/svg>/g)].map(m => m[0])
    assert.ok(svgs.length > 0, 'the marks must be drawn')
    for (const svg of svgs) {
      assert.doesNotMatch(svg, /<(?:line|circle|path|text|marker|polyline)\b/, svg)
    }

    // One ink for every mark: nothing is coloured by its value, so two reports
    // with wildly different figures are indistinguishable in palette.
    const fills = [...doc.matchAll(/<rect[^>]*class="([^"]+)"/g)].map(m => m[1])
    assert.ok(fills.length > 0)
    for (const cls of new Set(fills)) {
      assert.ok(
        ['fill', 'fill-soft', 'track'].includes(cls),
        `marks carry structural classes only, got ${cls}`
      )
    }
    assert.doesNotMatch(doc, /<rect[^>]*\bfill="/, 'no mark carries a literal colour')
  })
})

test('the HTML coverage renders runs without a terminal event, split interrupted and unexplained', () => {
  const dir = populatedRoot()
  try {
    const runs = join(dir, '.claude', 'ship', 'runs')
    writeFileSync(join(runs, 'run-b.jsonl'), JSON.stringify({ type: 'run-start', runId: 'run-b', change: 'add-widget' }) + '\n')
    writeFileSync(join(runs, 'run-c.jsonl'), JSON.stringify({ type: 'run-start', runId: 'run-c', change: 'add-widget' }) + '\n')
    const notes = join(dir, '.claude', 'ship', 'interrupted')
    mkdirSync(notes, { recursive: true })
    writeFileSync(
      join(notes, 'run-c.json'),
      JSON.stringify({ schema: 'interlock.interrupted/1', runId: 'run-c', change: 'add-widget', stage: 'verify', spokenAt: null })
    )
    writeFileSync(
      join(notes, 'run-gone.json'),
      JSON.stringify({ schema: 'interlock.interrupted/1', runId: 'run-gone', change: 'add-widget', stage: 'verify', spokenAt: null })
    )
    const page = renderReportHtml(buildReport(dir))
    assert.match(page, /without terminal/)
    assert.match(page, /<dt>interrupted<\/dt><dd class="num">1<\/dd>/)
    assert.match(page, /<dt>unexplained<\/dt><dd class="num">1<\/dd>/)
    assert.match(page, /1 interrupted-run note names no scanned trajectory/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

// --- the state home, the surface partition and the unread worktrees (design D17) ---

/** A computed report object, built from an empty root and then given the fields under test. */
function reportWith(fields) {
  return withRoot(emptyRoot, dir => {
    const report = buildReport(dir, { env: {} })
    return {
      ...report,
      ...fields.top,
      coverage: { ...report.coverage, ...fields.coverage }
    }
  })
}

test('the home, the surface, the partition and the unread count render from the object', () => {
  const doc = renderReportHtml(
    reportWith({
      top: { stateHome: { home: '/r/main', surface: 'linked-worktree', reason: null, resolvedFrom: 'git' } },
      coverage: {
        surfaces: { main: 3, linkedWorktree: 2, laneWorktree: 0, unknown: 1, unrecorded: 4 },
        unreadInLinkedWorktrees: { worktrees: 2, runs: 7, reason: null, unscannable: [] }
      }
    })
  )
  assert.ok(doc.includes('<span class="k">STATE HOME</span><span>/r/main</span>'))
  assert.ok(doc.includes('<span class="k">SURFACE</span><span>linked-worktree</span>'))
  const block = doc.match(/<dl class="facets surfaces">([\s\S]*?)<\/dl>/)
  assert.ok(block, 'the partition renders')
  for (const [label, n] of [['main', 3], ['linked-worktree', 2], ['lane-worktree', 0], ['unknown', 1], ['unrecorded', 4]]) {
    assert.ok(block[1].includes(`<dt>${label}</dt><dd class="num">${n}</dd>`), `${label} ${n}`)
  }
  assert.match(doc, /<span class="num">7<\/span> file\(s\) across <span class="num">2<\/span> worktree\(s\)/)
  assert.doesNotMatch(doc, /STATE HOME UNRESOLVED/)
  // Coverage still precedes the indicators.
  assert.ok(doc.indexOf('Trajectories in other linked worktrees') < doc.indexOf('<h2>Indicators</h2>'))
})

test('an unresolved home and an uncountable scan are stated with their reasons, and paths render inert', () => {
  const nasty = '/tmp/<b>home</b>&"\''
  const doc = renderReportHtml(
    reportWith({
      top: { stateHome: { home: nasty, surface: 'unknown', reason: `git failed in ${nasty}`, resolvedFrom: 'fallback' } },
      coverage: {
        unreadInLinkedWorktrees: { worktrees: null, runs: null, reason: `git worktree list failed in ${nasty}` }
      }
    })
  )
  assert.ok(doc.includes('STATE HOME UNRESOLVED'))
  assert.ok(doc.includes('every corpus was read from the root'))
  assert.match(doc, /NOT COUNTED/)
  assert.ok(doc.includes('could not be counted: git worktree list failed in /tmp/&lt;b&gt;home&lt;/b&gt;&amp;&quot;&#39;'))
  assert.doesNotMatch(doc, /<b>home<\/b>/, 'a path is text, never markup')
})

test('a report object from before the state home existed still renders, and says what it lacks', () => {
  const report = reportWith({})
  delete report.stateHome
  delete report.coverage.surfaces
  delete report.coverage.unreadInLinkedWorktrees
  const doc = renderReportHtml(report)
  assert.ok(doc.includes('<span class="k">STATE HOME</span><span>unstated</span>'))
  assert.match(doc, /Coverage — what the corpora can and cannot answer/)
})

// --- brief-and-record-the-artifact-gate: the stage groups ------------------------------------

function stagedRoot() {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-html-staged-'))
  const metrics = join(dir, '.claude', 'metrics')
  mkdirSync(metrics, { recursive: true })
  const record = (n, over, counts) =>
    writeFileSync(
      join(metrics, `review-x-${n}.json`),
      JSON.stringify({ schema: REVIEW_METRICS_SCHEMA, timestamp: `2026-08-26T13:00:0${n}.000Z`, change: 'x', counts, ...over })
    )
  record(1, { stage: 'artifacts', depth: 'strict', reviewer: 'agent' }, { raised: 5, dismissed: 2, droppedByQuality: 1, surviving: 2 })
  record(2, { stage: 'artifacts', depth: 'lean', reviewer: 'session' }, { raised: 3, dismissed: 1, droppedByQuality: 0, surviving: 2 })
  record(3, { stage: 'code', depth: 'strict', reviewer: 'agent' }, { raised: 11, dismissed: 4, droppedByQuality: 2, surviving: 5 })
  record(4, {}, { raised: 6, dismissed: 1, droppedByQuality: 1, surviving: 4 })
  return dir
}

/** The document as text: tags dropped, whitespace collapsed, entities left alone. */
const textOf = doc => doc.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ')

test('by stage: the HTML names the same groups with the same file counts and four counts as the report object', () => {
  withRoot(stagedRoot, dir => {
    const report = buildReport(dir)
    const { byStage } = report.indicators.reviewFindings.fromMetrics
    assert.deepEqual(Object.keys(byStage).sort(), ['artifacts', 'code', 'unrecorded'])
    const text = textOf(renderReportHtml(report))
    for (const [name, group] of Object.entries(byStage)) {
      const c = group.counts
      const ordered = new RegExp(
        `\\b${name}\\b.{0,200}?\\b${group.files}\\b.{0,200}?\\b${c.raised}\\b.{0,100}?\\b${c.dismissed}\\b.{0,100}?\\b${c.droppedByQuality}\\b.{0,100}?\\b${c.surviving}\\b`
      )
      assert.match(text, ordered, `${name}: the HTML carries the group's file count and four counts`)
    }
    for (const reader of ['strict/agent', 'lean/session']) {
      assert.ok(text.includes(reader), `the HTML names the reader group ${reader}`)
    }
  })
})

test('by stage: an empty corpus renders no group', () => {
  withRoot(emptyRoot, dir => {
    const report = buildReport(dir)
    assert.deepEqual(report.indicators.reviewFindings.fromMetrics.byStage, {})
    assert.doesNotMatch(textOf(renderReportHtml(report)), /unrecorded\/|strict\/agent/)
  })
})

test('by stage: a report object with no fromMetrics.byStage renders with no group and no error (guard)', () => {
  withRoot(stagedRoot, dir => {
    const report = buildReport(dir)
    delete report.indicators.reviewFindings.fromMetrics.byStage
    let doc
    assert.doesNotThrow(() => {
      doc = renderReportHtml(report)
    })
    assert.doesNotMatch(textOf(doc), /strict\/agent|lean\/session/)
    assert.match(doc, /<\/html>\s*$/)
  })
})

// --- join-a-run-to-what-merged-and-stop-at-a-spend-ceiling: the landing rows ------------------

const rate = (value, observedOf, notObserved, reason = null) => ({
  source: 'git-history',
  value,
  observedOf,
  notObserved,
  reason
})

/** A computed report object carrying the three landing figures, with the given parts replaced. */
function landingReport(over = {}) {
  const base = reportWith({})
  const indicators = {
    ...base.indicators,
    leanFirstPass: {
      rate: rate(0.75, 8, 2),
      runs: 6,
      notLean: 3,
      halts: { runs: 2, reasons: [{ reason: 'gate failed N times', runs: 2 }], omitted: { reasons: 0, runs: 0 } },
      note: 'a lean run has no review step'
    },
    landing: {
      mainline: { ref: 'origin/main', tip: 'a'.repeat(40), tipAt: '2026-12-01T00:00:00.000Z' },
      rate: rate(0.9, 30, 3),
      landed: 27,
      notOnMainline: 3,
      withoutCommit: 4,
      pullRequests: { named: 25, distinct: 20, withMoreThanOneRun: 5, unnamed: 2 },
      history: { truncated: false, skipped: 0, squashStyle: 0 },
      perRun: [],
      perRunOmitted: 0,
      note: 'ancestry cannot tell unmerged from rewritten, squashed or shallow'
    },
    laterFixes: {
      windowDays: 14,
      rate: rate(0.25, 12, 5),
      runsWithALaterFix: 3,
      fixCommits: 4,
      windowOpen: 3,
      noFileAdded: 2,
      subjects: { read: 300, typed: 280 },
      note: 'a fix is a commit subject typed fix'
    },
    ...over
  }
  return { ...base, indicators }
}

/** The text of one numbered indicator row, up to the next row. */
function rowText(doc, no) {
  const start = doc.indexOf(`<div class="ind-no">${no}</div>`)
  assert.notEqual(start, -1, `row ${no} must be in the document`)
  const next = doc.indexOf('<div class="ind-no">', start + 1)
  return textOf(doc.slice(start, next === -1 ? undefined : next))
}

test('landing rows — a report carrying the three figures renders rows 12, 13 and 14 with value and denominators', () => {
  const doc = renderReportHtml(landingReport())
  const r12 = rowText(doc, '12')
  const r13 = rowText(doc, '13')
  const r14 = rowText(doc, '14')
  assert.ok(r12.includes('Lean first-pass'))
  assert.ok(r12.includes('75.0%') && r12.includes('of 8 observed'))
  assert.ok(r13.includes('Landed on the mainline'))
  assert.ok(r13.includes('90.0%') && r13.includes('of 30 observed'))
  assert.ok(r14.includes('Later fix'))
  assert.ok(r14.includes('25.0%') && r14.includes('of 12 observed'))
})

test('landing rows — an absent figure renders unobserved with its reason, and a null count is never 0', () => {
  const doc = renderReportHtml(
    landingReport({
      landing: {
        mainline: null,
        rate: rate(null, 0, 0, 'no receipt carries a commit'),
        landed: null,
        notOnMainline: null,
        withoutCommit: 4,
        pullRequests: { named: null, distinct: null, withMoreThanOneRun: null, unnamed: null },
        history: null,
        perRun: [],
        perRunOmitted: 0,
        note: 'n'
      }
    })
  )
  const r13 = rowText(doc, '13')
  assert.ok(r13.includes('UNOBSERVED'))
  assert.ok(r13.includes('no receipt carries a commit'))
  assert.match(r13, /unobserved/i)
  assert.doesNotMatch(r13, /named\s*0\b|distinct\s*0\b|landed\s*0\b/, 'a null count never renders as 0')
})

test('landing rows — a truncated history with a skipped record and a squash-style commit is named in row 13', () => {
  const doc = renderReportHtml(
    landingReport({
      landing: {
        ...landingReport().indicators.landing,
        history: { truncated: true, skipped: 1, squashStyle: 1 }
      }
    })
  )
  const r13 = rowText(doc, '13')
  assert.ok(r13.includes('commit bound'))
  assert.ok(r13.includes('skipped'))
  assert.ok(r13.includes('squash-style'))
})

test('landing rows — a halt reason holding markup is escaped', () => {
  const lean = landingReport().indicators.leanFirstPass
  const doc = renderReportHtml(
    landingReport({
      leanFirstPass: {
        ...lean,
        halts: { runs: 1, reasons: [{ reason: 'stopped <b>hard</b>', runs: 1 }], omitted: { reasons: 0, runs: 0 } }
      }
    })
  )
  assert.ok(doc.includes('stopped &lt;b&gt;hard&lt;/b&gt;'))
  assert.doesNotMatch(doc, /<b>hard<\/b>/)
})

test('landing rows — the first outcome-eval row is numbered 15', () => {
  const base = landingReport()
  const doc = renderReportHtml({
    ...base,
    indicators: {
      ...base.indicators,
      shipOutcomeEval: {
        excluded: false,
        reason: null,
        records: 1,
        byArm: { lean: { rows: 1, notApplicable: 0, unobserved: 0, criteriaMet: rate(1, 4, 0) } },
        fixtures: [],
        versions: {},
        incomparable: 0,
        note: 'fixture results'
      }
    }
  })
  assert.ok(rowText(doc, '15').includes('Outcome evals'))
})

// --- record-the-tier-and-lane-a-change-would-take: the three intake figures ------------------
//
// One row each for the later-revert figure, the intake agreement and the grouped outcomes by tier,
// with the values the JSON holds, and no existing row renumbered. The rows are found by title,
// because the numbers are the next free ones and the eval rows' count varies with the corpus.

const INTAKE_ROWS = [
  { title: 'Later revert', key: 'laterReverts', rate: r => r.indicators.laterReverts.rate },
  { title: 'Intake tier agreement', key: 'intake', rate: r => r.indicators.intake.agreement },
  { title: 'Landing by change tier', key: 'tierOutcomes', rate: null }
]

/** A root with the populated corpus and an intake record holding a spec row and a close row for run-a. */
function intakeRoot() {
  const dir = populatedRoot()
  // The run's start carries a time, so a spec row before it can be the one it is joined to.
  const log = join(dir, '.claude', 'ship', 'runs', 'run-a.jsonl')
  const lines = readFileSync(log, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  lines[0].ts = '2026-01-02T00:00:00.000Z'
  writeFileSync(log, lines.map(e => JSON.stringify(e)).join('\n') + '\n')
  const signals = { wide: false, long: false, devops: false, human: false }
  const inputs = { basis: 'planned' }
  const base = { schema: 'interlock.intake/1', change: 'add-widget', route: null, runId: null, commit: null, head: null, depthRan: null, tier: 1, lane: 'lean', depth: 'lean', signals, inputs, notEstablished: [] }
  const rows = [
    { ...base, ts: '2026-01-01T00:00:00.000Z', point: 'spec' },
    { ...base, ts: '2026-01-03T00:00:00.000Z', point: 'close', runId: 'run-a', commit: 'a'.repeat(40), depthRan: 'strict' }
  ]
  writeFileSync(join(dir, '.claude', 'learning', 'intake.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  return dir
}

/** Every numbered row of a document as { no, text }. */
function rowsOf(doc) {
  return [...doc.matchAll(/<div class="ind-no">([^<]*)<\/div>/g)].map((m, index, all) => {
    const end = index + 1 < all.length ? all[index + 1].index : undefined
    return { no: m[1], text: textOf(doc.slice(m.index, end)) }
  })
}

test('report intake html — the document holds one row for each of the three figures, with the values the JSON holds', () => {
  withRoot(intakeRoot, dir => {
    const report = buildReport(dir)
    assert.equal(report.coverage.intake.rows, 2, 'the fixture is read')
    const doc = renderReportHtml(report)
    const rows = rowsOf(doc)
    for (const { title, key, rate } of INTAKE_ROWS) {
      assert.ok(report.indicators[key], `the report object carries ${key}`)
      const matching = rows.filter(r => r.text.includes(title))
      assert.equal(matching.length, 1, `exactly one row is titled ${title}`)
      if (!rate) continue
      const figure = rate(report)
      if (typeof figure.value === 'number') {
        assert.ok(matching[0].text.includes(`${(figure.value * 100).toFixed(1)}%`), matching[0].text)
        assert.ok(matching[0].text.includes(`of ${figure.observedOf} observed`), matching[0].text)
      } else {
        assert.ok(matching[0].text.includes('UNOBSERVED'), matching[0].text)
        assert.ok(figure.reason && matching[0].text.includes(figure.reason), 'the reason is the cell content')
      }
    }
  })
})

test('report intake html — an empty corpus renders the three rows unobserved, never as a numeral', () => {
  withRoot(emptyRoot, dir => {
    const rows = rowsOf(renderReportHtml(buildReport(dir)))
    for (const { title } of INTAKE_ROWS) {
      const found = rows.find(r => r.text.includes(title))
      assert.ok(found, `a row is titled ${title}`)
      assert.ok(found.text.includes('UNOBSERVED'), found.text)
    }
  })
})

test('report intake html — no existing row is renumbered or renamed, and every row number is unique', () => {
  withRoot(intakeRoot, dir => {
    const full = buildReport(dir)
    const stripped = { ...full, indicators: { ...full.indicators } }
    for (const { key } of INTAKE_ROWS) delete stripped.indicators[key]
    const before = rowsOf(renderReportHtml(stripped))
    const after = rowsOf(renderReportHtml(full))
    assert.ok(before.length >= 9, 'the baseline has its rows')
    assert.equal(after.length, before.length + INTAKE_ROWS.length, 'exactly three rows are added')
    for (const old of before) {
      const same = after.find(r => r.no === old.no)
      assert.ok(same, `row ${old.no} is still numbered ${old.no}`)
      assert.equal(same.text, old.text, `row ${old.no} reads as it did`)
    }
    assert.equal(new Set(after.map(r => r.no)).size, after.length, 'no number is used twice')
  })
})
