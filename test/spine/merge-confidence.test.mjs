// The merge verdict and score (spec: review/merge-confidence).
//
// Two layers, tested apart on purpose (design D1, D11):
//
//   - `combineSignals` is the formula: worst band wins, unobserved ranks amber,
//     a flag lowers the score and never moves a band. The MERGE path, the green
//     ceiling and the flag rules are pinned here on synthetic result lists, so
//     the formula is checked apart from any one signal's reader.
//   - `assessMergeConfidence` is the registry run over a real input object. One
//     fixture per signal state lives in test/fixtures/merge-confidence/, each the
//     all-observable-green input with one state changed, and the table below says
//     exactly which signals that state moves. Every other gating signal must stay
//     where the green fixture put it, so a reader that leaks into a neighbour's
//     signal fails here.
//
// A third layer, at the end of this file, drives the built CLI in temporary git
// repositories for the two input rules that only the command can apply: a run's
// evidence file carried to a descendant head, and records bound to a head.
//
// Every expected score is computed from MERGE_BANDS.ceiling, never written as a
// number: a re-tuned ceiling must not break a test that was only pinning one.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  SIGNALS,
  FLAGS,
  MERGE_LABELS,
  combineSignals,
  assessMergeConfidence,
  formatMergeConfidence,
  formatMergeConfidenceMarkdown,
  inertSpan,
  mergeConfidenceHeadline
} from '../../lib/merge-confidence.mjs'
import { LIMITS, MERGE_BANDS } from '../../lib/limits.mjs'
import { readingClassOf } from '../../lib/diff-reading.mjs'
import { MERGE_ALLOWED_CLASSES, UNCLASSIFIABLE_CLASS, UNMATCHED_SOURCE_CLASS, classifyRisk } from '../../lib/risk.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const FIXTURES = join(ROOT, 'test', 'fixtures', 'merge-confidence')
const MODULE = join(ROOT, 'lib', 'merge-confidence.mjs')
const DELIVERY_PAGE = join(ROOT, 'docs', '15-merge-confidence.md')

const fixture = name => JSON.parse(readFileSync(join(FIXTURES, `${name}.json`), 'utf8'))
const signalOf = (result, id) => {
  const found = result.signals.find(s => s.id === id)
  assert.ok(found, `the output carries no ${id} entry`)
  return found
}
const said = entry => [entry.reason, ...(entry.evidence || [])].join('\n')

// The registered signals, in the order the spec's registered-signal requirement
// lists them. Restated here rather than read from the module: this is the
// contract the module is checked against, not a copy of what it happens to do.
const SPEC_ORDER = [
  'review.blockers',
  'review.warnings',
  'review.ran',
  'review.adversarial',
  'risk.class',
  'verify.suite',
  'verify.e2e',
  'verify.coverage',
  'ci.pipeline',
  'conformance.delta',
  'conformance.living',
  'spec.coverage',
  // Pins "Every registered signal SHALL appear in the output in a fixed order, and every gating
  // signal SHALL have a producer": the dependency signal sits directly after diff.shape.
  'diff.shape',
  'diff.dependencies',
  // Pins "Every registered signal SHALL appear in the output in a fixed order, and every gating
  // signal SHALL have a producer": the test signal sits directly after diff.dependencies.
  'diff.tests',
  'decisions.open',
  'run.integrity',
  'drift.stale',
  'policy.humanPaths',
  // Pins "Every registered signal SHALL appear in the output in a fixed order, and every gating
  // signal SHALL have a producer": the informational signals follow the gating ones, in this order.
  'plan.fidelity',
  'verify.probe',
  'run.evidence',
  'verify.proof'
]
const INFORMATIONAL = ['plan.fidelity', 'verify.probe', 'run.evidence', 'verify.proof']
const GATING_IDS = SPEC_ORDER.filter(id => !INFORMATIONAL.includes(id))

const KINDS = ['person', 'evidence', 'finding']
const BAND_RANK = { green: 0, unobserved: 1, amber: 2, red: 3 }

// --- the score oracle, from the published ceilings ---------------------------

function rangeOf(worst, bands = MERGE_BANDS) {
  const c = bands.ceiling
  if (worst === 'green') return { floor: c.amber + 1, ceiling: c.green }
  if (worst === 'red') return { floor: 0, ceiling: c.red }
  return { floor: c.red + 1, ceiling: c.amber }
}

function expectedScore(worst, clean, gating, bands = MERGE_BANDS) {
  const { floor, ceiling } = rangeOf(worst, bands)
  return floor + Math.round(((ceiling - floor) * clean) / gating)
}

function worstOf(bands) {
  if (bands.includes('red')) return 'red'
  if (bands.includes('amber')) return 'amber'
  if (bands.includes('unobserved')) return 'unobserved'
  return 'green'
}

const verdictOf = worst => (worst === 'red' ? 'BLOCK' : worst === 'green' ? 'MERGE' : 'HUMAN')

// --- synthetic result lists for the formula ----------------------------------

let synthetic = 0
function sig(band, { flags = [], kind, id } = {}) {
  synthetic += 1
  return {
    id: id || `synthetic.s${synthetic}`,
    family: 'synthetic',
    gating: true,
    band,
    flags,
    kind: kind === undefined ? (band === 'green' ? null : 'evidence') : kind,
    reason: `a ${band} result`,
    evidence: [`synthetic ${band}`]
  }
}

// =============================================================================
// combineSignals — the formula (requirements: worst band; flags; score bounds)
// =============================================================================

test('every signal green reads MERGE, lists no driving signal, and scores exactly the green ceiling', () => {
  const result = combineSignals([sig('green'), sig('green'), sig('green'), sig('green')])
  assert.equal(result.verdict, 'MERGE')
  assert.equal(result.worstBand, 'green')
  assert.deepEqual(result.driving, [])
  assert.equal(result.score, MERGE_BANDS.ceiling.green)
})

test('one red among many greens reads BLOCK, is named as driving with its evidence, and stays under the red ceiling', () => {
  const red = sig('red', { kind: 'finding' })
  const result = combineSignals([sig('green'), red, sig('green'), sig('green'), sig('green')])
  assert.equal(result.verdict, 'BLOCK')
  assert.equal(result.worstBand, 'red')
  assert.deepEqual(result.driving.map(d => d.id), [red.id])
  assert.deepEqual(result.driving[0].evidence, red.evidence)
  assert.equal(result.driving[0].kind, 'finding')
  assert.ok(result.score <= MERGE_BANDS.ceiling.red, `red scored ${result.score}`)
  assert.ok(result.score < MERGE_BANDS.ceiling.red + 1, 'a red must score strictly below the amber floor')
  assert.equal(result.score, expectedScore('red', 4, 5))
})

test('one unobserved signal reads HUMAN, is driving with its reason, and every driving entry says what would lift it', () => {
  const missing = sig('unobserved', { kind: 'evidence' })
  const person = sig('amber', { kind: 'person' })
  const fix = sig('amber', { kind: 'finding' })
  const result = combineSignals([sig('green'), missing, person, fix])
  assert.equal(result.verdict, 'HUMAN')
  assert.equal(result.worstBand, 'amber')
  assert.ok(result.driving.some(d => d.id === missing.id && d.reason === missing.reason))
  for (const entry of result.driving) assert.ok(KINDS.includes(entry.kind), `${entry.id} has kind ${entry.kind}`)
  assert.deepEqual(
    result.driving.map(d => d.kind).sort(),
    ['evidence', 'finding', 'person'],
    'each driving signal is marked as needing a person, more evidence, or a fix'
  )

  const alone = combineSignals([sig('green'), sig('unobserved'), sig('green')])
  assert.equal(alone.verdict, 'HUMAN', 'an unobserved signal ranks as amber for the verdict')
  assert.equal(alone.worstBand, 'unobserved', 'the worst band says only missing evidence holds the change')
})

test('the worst band wins: no count of greens lifts a single amber or red', () => {
  const many = Array.from({ length: 40 }, () => sig('green'))
  assert.equal(combineSignals([...many, sig('amber')]).verdict, 'HUMAN')
  assert.equal(combineSignals([...many, sig('red', { kind: 'finding' })]).verdict, 'BLOCK')
  assert.equal(combineSignals([sig('amber'), sig('red', { kind: 'finding' }), sig('unobserved')]).worstBand, 'red')
})

test('a flagged green still reads MERGE, scores strictly lower than unflagged, and the flag is reported beside its signal', () => {
  const plain = combineSignals([sig('green'), sig('green'), sig('green')])
  const flagged = sig('green', { flags: ['no-e2e'] })
  const withFlag = combineSignals([sig('green'), flagged, sig('green')])
  assert.equal(withFlag.verdict, 'MERGE', 'a flag is not promoted to amber')
  assert.notEqual(withFlag.verdict, 'HUMAN')
  assert.equal(withFlag.worstBand, 'green')
  assert.ok(withFlag.score < plain.score, `${withFlag.score} is not below ${plain.score}`)
  assert.equal(withFlag.score, expectedScore('green', 2, 3))
  assert.deepEqual(withFlag.signals.find(s => s.id === flagged.id).flags, ['no-e2e'])
  assert.ok(withFlag.flags.some(f => f.id === flagged.id && f.flag === 'no-e2e'))
  assert.equal(withFlag.counts.flagged, 1)
  assert.deepEqual(withFlag.driving, [], 'a flag does not drive the verdict')
})

test('a flag outside the published list is rejected as a defect, not carried', () => {
  assert.throws(
    () => combineSignals([sig('green'), sig('green', { flags: ['no-confidence'] })]),
    /no-confidence/
  )
})

test('same band, one more flag on a green result, strictly lower score — both inside the amber range', () => {
  const { floor, ceiling } = rangeOf('amber')
  const one = combineSignals([sig('amber'), sig('green'), sig('green'), sig('green', { flags: ['no-e2e'] })])
  const two = combineSignals([
    sig('amber'),
    sig('green'),
    sig('green', { flags: ['no-coverage'] }),
    sig('green', { flags: ['no-e2e'] })
  ])
  assert.ok(two.score < one.score, `${two.score} is not below ${one.score}`)
  for (const result of [one, two]) {
    assert.ok(result.score >= floor && result.score <= ceiling, `${result.score} outside ${floor}..${ceiling}`)
  }
})

test('a list in which no gating signal is clean scores exactly its band floor', () => {
  assert.equal(
    combineSignals([sig('amber'), sig('green', { flags: ['no-e2e'] })]).score,
    rangeOf('amber').floor
  )
  assert.equal(combineSignals([sig('red', { kind: 'finding' }), sig('amber')]).score, rangeOf('red').floor)
  assert.equal(
    combineSignals([sig('green', { flags: ['no-e2e'] }), sig('green', { flags: ['no-graph'] })]).score,
    rangeOf('green').floor
  )
})

test('an unobserved worst band scores in the amber range and equals the same list with amber in its place', () => {
  const { floor, ceiling } = rangeOf('amber')
  const unobserved = combineSignals([sig('unobserved'), sig('green'), sig('green'), sig('unobserved')])
  const amber = combineSignals([sig('amber'), sig('green'), sig('green'), sig('amber')])
  assert.ok(unobserved.score >= floor && unobserved.score <= ceiling)
  assert.equal(unobserved.score, amber.score)
  assert.equal(unobserved.verdict, amber.verdict)
})

test('the same list always yields the same verdict and score', () => {
  const list = [sig('green'), sig('amber', { kind: 'person' }), sig('green', { flags: ['no-pipeline'] })]
  const copy = JSON.parse(JSON.stringify(list))
  const first = combineSignals(list)
  assert.deepEqual(combineSignals(copy), first)
  assert.deepEqual(list, copy, 'combining never mutates the results it was given')
})

test('an informational entry is reported and never enters the band, the clean share or the driving list', () => {
  const info = { id: 'synthetic.info', family: 'synthetic', gating: false, band: null, flags: [], kind: null, reason: 'reported only', evidence: ['note'] }
  const without = combineSignals([sig('green'), sig('amber')])
  const withInfo = combineSignals([sig('green'), info, sig('amber')])
  assert.equal(withInfo.score, without.score)
  assert.equal(withInfo.counts.gating, without.counts.gating)
  assert.ok(withInfo.signals.some(s => s.id === info.id), 'the informational entry is still reported')
  assert.ok(!withInfo.driving.some(d => d.id === info.id))
})

test('the score follows altered ceilings and the verdict does not', () => {
  const list = [sig('amber'), sig('green'), sig('green')]
  const shifted = {
    ...MERGE_BANDS,
    ceiling: {
      green: MERGE_BANDS.ceiling.green - 5,
      amber: MERGE_BANDS.ceiling.amber - 10,
      red: MERGE_BANDS.ceiling.red - 10
    }
  }
  const published = combineSignals(list)
  const moved = combineSignals(list, { bands: shifted })
  assert.equal(moved.verdict, published.verdict)
  assert.notEqual(moved.score, published.score)
  assert.equal(moved.score, expectedScore('amber', 2, 3, shifted))
})

// =============================================================================
// The registry and the flag vocabulary
// =============================================================================

test('SIGNALS is frozen and registers the spec’s identifiers in the spec’s order', () => {
  assert.ok(Object.isFrozen(SIGNALS))
  assert.deepEqual(SIGNALS.map(s => s.id), SPEC_ORDER)
  for (const entry of SIGNALS) {
    assert.equal(typeof entry.read, 'function', `${entry.id} has no read`)
    assert.equal(entry.family, entry.id.slice(0, entry.id.indexOf('.')), `${entry.id} family`)
    assert.equal(entry.gating, !INFORMATIONAL.includes(entry.id), `${entry.id} gating`)
  }
  assert.equal(SIGNALS.filter(s => s.gating).length, GATING_IDS.length)
})

test('FLAGS is the frozen published vocabulary of design D2', () => {
  assert.ok(Object.isFrozen(FLAGS))
  assert.deepEqual(
    [...FLAGS],
    [
      'no-e2e',
      'no-typecheck',
      'no-lint',
      'no-build',
      'no-coverage',
      'no-baseline',
      'no-pipeline',
      'docs-only-changes',
      'domain-skipped',
      'blast-radius-skipped',
      'domain-partial',
      'blast-radius-partial',
      'prose-unread',
      'legacy-unspecced',
      'no-graph',
      'requirements-omitted',
      'unmeasured-source',
      // Pins "A lockfile changed with no manifest SHALL be a flag on the dependency signal, not a band":
      // the flag is in the published list.
      'lockfile-only',
      // Pins "Lines removed from an existing test file with no net loss SHALL be a flag, not a band":
      // the flag is in the published list.
      'test-lines-removed',
      // Pins "A test file the marker table does not cover SHALL be judged for removals and SHALL raise
      // a flag": the flag is in the published list, last.
      'skip-markers-unread'
    ]
  )
})

test('MERGE_ALLOWED_CLASSES is its own frozen policy, and the risk signal reads it', () => {
  assert.deepEqual([...MERGE_ALLOWED_CLASSES], ['low', 'medium'])
  assert.ok(Object.isFrozen(MERGE_ALLOWED_CLASSES))
  const payment = fixture('risk-payment')
  assert.equal(signalOf(assessMergeConfidence(payment), 'risk.class').band, 'amber')
  const permissive = assessMergeConfidence(payment, { allowedClasses: ['low', 'medium', 'high', 'critical'] })
  assert.equal(signalOf(permissive, 'risk.class').band, 'green', 'the allowed classes are an option, not a literal')
})

/** The registry check the spec names: which registered ids an output lacks. */
function missingFromOutput(result) {
  const ids = new Set(result.signals.map(s => s.id))
  return SIGNALS.map(s => s.id).filter(id => !ids.has(id))
}

test('a registered signal absent from the output is named by the registry check', () => {
  const result = assessMergeConfidence(fixture('all-observable-green'))
  assert.deepEqual(missingFromOutput(result), [])
  const doctored = { ...result, signals: result.signals.filter(s => s.id !== 'verify.coverage') }
  assert.deepEqual(missingFromOutput(doctored), ['verify.coverage'])
})

// =============================================================================
// assessMergeConfidence — one fixture per signal state (design D11)
// =============================================================================

const G = (flags = []) => ({ band: 'green', kind: null, flags })
const A = kind => ({ band: 'amber', kind, flags: [] })
const R = () => ({ band: 'red', kind: 'finding', flags: [] })
const U = () => ({ band: 'unobserved', kind: 'evidence', flags: [] })

// What the all-observable-green fixture reads: every gating signal green with
// no flag. It carries a confirmed living list, clean spec-coverage facts, and a
// run record with no unticked task, so it reads MERGE.
const BASELINE = Object.fromEntries(GATING_IDS.map(id => [id, G()]))

// The signals each state moves away from BASELINE. Everything not named here
// must read exactly what BASELINE says.
const EXPECT = {
  'all-observable-green': {},
  'no-review': {
    'review.blockers': U(),
    'review.warnings': U(),
    'review.ran': A('evidence'),
    'review.adversarial': U()
  },
  'review-with-blocker': { 'review.blockers': R() },
  'review-malformed': { 'review.blockers': R() },
  'review-warnings-over-cap': { 'review.warnings': A('finding') },
  // D2: a record with no dimension record, or no proof, is amber, not a flag.
  'review-no-dimensions': { 'review.ran': A('evidence') },
  'review-domain-skipped': { 'review.ran': G(['domain-skipped']) },
  // The proof of coverage (spec: review/review-proof): each gap is amber on the ran signal.
  'review-unproven-pr28': { 'review.ran': A('evidence') },
  'review-unread': { 'review.ran': A('evidence') },
  'review-uncited': { 'review.ran': A('evidence') },
  'review-no-proof': { 'review.ran': A('evidence') },
  // A dimension that ran on a cut or stale input is a flag, never a band.
  'review-domain-degraded': { 'review.ran': G(['domain-partial']) },
  'review-blast-degraded': { 'review.ran': G(['blast-radius-partial']) },
  'review-incomplete': { 'review.ran': A('evidence') },
  'review-dismissal-rejected': { 'review.adversarial': A('evidence') },
  'review-votes-below-floor': { 'review.adversarial': A('evidence') },
  // A blocker the vote kept and the quality band removed: no other signal sees it.
  'review-blocker-dropped-by-quality': { 'review.adversarial': A('person') },
  'verify-halt': { 'verify.suite': R() },
  'typecheck-failed-final': { 'verify.suite': R() },
  'typecheck-no-command': { 'verify.suite': G(['no-typecheck']) },
  'typecheck-no-result': { 'verify.suite': U() },
  // Suite four (let-tooling-own-the-small-checks): the lint and the build join the unit
  // suite and the type check, each fixture the all-green input with one state changed.
  'lint-failed': { 'verify.suite': A('finding') },
  'lint-not-run': { 'verify.suite': A('finding') },
  'build-failed': { 'verify.suite': R() },
  'lint-no-command': { 'verify.suite': G(['no-lint']) },
  'build-no-command': { 'verify.suite': G(['no-build']) },
  'build-no-result': { 'verify.suite': U() },
  'verdict-before-lint-and-build': { 'verify.suite': U() },
  'lint-failed-no-typecheck-no-build': { 'verify.suite': { ...A('finding'), flags: ['no-typecheck', 'no-build'] } },
  'lint-disabled-by-caller': { 'verify.suite': A('evidence') },
  'unit-pre-existing': { 'verify.suite': A('person') },
  'verify-skipped-no-profile': { 'verify.suite': A('evidence'), 'verify.e2e': G(['no-e2e']) },
  'verify-skipped-no-command': { 'verify.suite': A('evidence') },
  'verify-budget-exceeded': { 'verify.suite': U(), 'verify.e2e': U() },
  'docs-only': { 'verify.suite': G(['docs-only-changes']) },
  'verify-not-final': { 'verify.suite': U(), 'verify.e2e': U() },
  'e2e-failed': { 'verify.e2e': A('finding') },
  'e2e-not-configured': { 'verify.e2e': G(['no-e2e']) },
  'coverage-decline-inside': {},
  'coverage-decline-at-tolerance': {},
  'coverage-decline-beyond': { 'verify.coverage': A('finding') },
  'coverage-no-baseline': { 'verify.coverage': G(['no-baseline']) },
  'coverage-patch-at-floor': { 'verify.coverage': G(['no-baseline']) },
  'coverage-not-ancestor': { 'verify.coverage': U() },
  'coverage-tiny-diff': {},
  'coverage-at-size-floor': { 'verify.coverage': A('finding') },
  // Changed source the report never saw (design D13): a flag on a green
  // reading, a line of evidence on any other, nothing from an older producer.
  'coverage-unreported': { 'verify.coverage': G(['unmeasured-source']) },
  'coverage-unreported-decline': { 'verify.coverage': A('finding') },
  'coverage-unreported-fields-absent': {},
  'pipeline-required-fail': { 'ci.pipeline': R() },
  'pipeline-optional-fail': { 'ci.pipeline': A('finding') },
  'pipeline-pending': { 'ci.pipeline': U() },
  'pipeline-stale-sha': { 'ci.pipeline': U() },
  'pipeline-stale-sha-required-fail': { 'ci.pipeline': U() },
  // A pipeline input that is not well-formed is never "no checks" (design D7).
  'pipeline-checks-not-a-list': { 'ci.pipeline': U() },
  'pipeline-entry-not-an-object': { 'ci.pipeline': U() },
  'pipeline-unknown-state': { 'ci.pipeline': A('evidence') },
  'pipeline-excluded': {},
  'conformance-confirmed': {},
  'conformance-unconfirmed': { 'conformance.delta': A('evidence') },
  'conformance-short-denominator': { 'conformance.delta': A('evidence') },
  'conformance-unavailable': { 'conformance.delta': A('evidence') },
  'conformance-no-scenarios-source': { 'conformance.delta': A('finding') },
  'conformance-no-scenarios-docs': {},
  'risk-payment': { 'risk.class': A('person') },
  'risk-empty': { 'risk.class': A('person') },
  'ledger-needs-human': { 'decisions.open': A('person') },
  'ledger-missing': { 'decisions.open': A('person') },
  'drift-broken-removed-file': { 'drift.stale': A('finding') },
  'drift-unarchived-same-capability': { 'drift.stale': A('person') },
  'drift-unarchived-other-capability': {},
  'drift-unarchived-self': {},
  'drift-no-graph': { 'drift.stale': G(['no-graph']) },
  'policy-listed-path-touched': { 'policy.humanPaths': A('person') },
  'policy-edited': { 'policy.humanPaths': A('person') },
  'policy-unreadable': { 'policy.humanPaths': A('person') },
  // Pins "The dependency signal SHALL be unobserved when it has nothing to compare": no base, no diff.
  // Pins "The test signal SHALL be unobserved when it has nothing to compare": the same input, the
  // same reading, for the test signal.
  'no-base': {
    'diff.shape': U(),
    'diff.dependencies': U(),
    'diff.tests': U(),
    'policy.humanPaths': U(),
    'spec.coverage': U()
  },
  // The living-conformance states (design D6): one state changed per fixture.
  'living-confirmed': {},
  'living-unconfirmed': { 'conformance.living': A('evidence') },
  'living-short-denominator': { 'conformance.living': A('evidence') },
  'living-handoff-no-counts': { 'conformance.living': A('evidence') },
  'living-skipped-no-graph': { 'conformance.living': G(['no-graph']) },
  'living-partial': { 'conformance.living': G(['no-graph']) },
  'living-empty': {},
  'living-omitted': { 'conformance.living': G(['requirements-omitted']) },
  'living-cut-to-nothing': { 'conformance.living': G(['requirements-omitted']) },
  // The flag describes the list, so an amber reading of the answers carries it too.
  'living-omitted-unconfirmed': { 'conformance.living': { ...A('evidence'), flags: ['requirements-omitted'] } },
  'living-no-handoff': { 'conformance.delta': U(), 'conformance.living': U() },
  'living-not-gathered': { 'conformance.living': U() },
  // The spec-coverage states (design D8).
  'spec-coverage-unnamed-added': { 'spec.coverage': A('finding') },
  'spec-coverage-lost': { 'spec.coverage': A('finding') },
  'spec-coverage-legacy': { 'spec.coverage': G(['legacy-unspecced']) },
  // A run record with tasks left unticked (design D13).
  'run-tasks-unticked': { 'run.integrity': A('person') },
  // An observation the run record does not carry is unobserved, never a zero
  // (design D9); a recorded degradation beside it still wins.
  'run-record-empty': { 'run.integrity': U() },
  'run-counts-unobserved': { 'run.integrity': U() },
  'run-counts-unobserved-unticked': { 'run.integrity': A('person') },
  // Neither new input carried: both signals unobserved, for want of the fact.
  'new-inputs-not-gathered': { 'conformance.living': U(), 'spec.coverage': U() },
  // The dependency signal (requirement: The dependency signal SHALL compare the names a diff
  // adds to its dependency manifests with what the design declares, and the four beside it).
  // Each fixture is the all-green input with a manifest or lockfile among its changed paths, a
  // `dependencies` fact and a design.md set for one state. `diff.dependencies` is registered
  // (SPEC_ORDER, GATING_IDS), so each row names the one signal the fixture moves; the dedicated
  // test further down also asserts the entry's kind, flags and evidence.
  'dependencies-declared-exact': {},
  'dependencies-undeclared': { 'diff.dependencies': A('person') },
  'dependencies-range': { 'diff.dependencies': A('person') },
  'dependencies-other-version': { 'diff.dependencies': A('person') },
  'dependencies-unread-format': { 'diff.dependencies': A('person') },
  'dependencies-unparsed': { 'diff.dependencies': A('person') },
  'dependencies-lockfile-only': { 'diff.dependencies': G(['lockfile-only']) },
  'dependencies-no-design': { 'diff.dependencies': U() },
  'dependencies-not-gathered': { 'diff.dependencies': U() },
  'dependencies-local-and-indirect': {},
  // PR #54 review: a local target inside a vendored tree settles nothing (M11), and a
  // fixture project's manifest under a test path is counted and not read (B4).
  'dependencies-local-vendored': { 'diff.dependencies': A('person') },
  'dependencies-test-path': {},
  // The test signal (requirements: The test signal SHALL read amber when a diff weakens a test file
  // that existed at the base, and the seven beside it). Each fixture is the all-green input with
  // only its `testDiff`, `changedPaths` and `diff` changed; the dedicated tests further down also
  // assert the entry's kind, flags and evidence.
  'tests-deleted': { 'diff.tests': A('person') },
  'tests-net-loss': { 'diff.tests': A('person') },
  'tests-marker-js': { 'diff.tests': A('person') },
  'tests-marker-py': { 'diff.tests': A('person') },
  'tests-lines-removed': { 'diff.tests': G(['test-lines-removed']) },
  'tests-added-only': {},
  'tests-moved': {},
  'tests-moved-out': { 'diff.tests': A('person') },
  // Carries no `testDiff`: a fixture-only diff needs none (design D28).
  'tests-fixture-only': {},
  'tests-unread-extension': { 'diff.tests': G(['skip-markers-unread']) },
  'tests-over-bound': { 'diff.tests': A('person') },
  'tests-not-gathered': { 'diff.tests': U() },
  'tests-not-read': { 'diff.tests': U() },
  // The two informational signals of carry-run-evidence-to-the-merge: each fixture is the green
  // input plus a `probe` or a `runEvidence`, and nothing it carries moves a gating signal.
  'probe-red-shown': {},
  'probe-all-pass': {},
  'probe-other-head': {},
  'probe-no-command': {},
  'evidence-all-verified': {},
  'evidence-changed-since': {},
  'evidence-none': {}
}

test('the fixture directory holds exactly one input per state the table names', () => {
  const onDisk = readdirSync(FIXTURES)
    .filter(f => f.endsWith('.json'))
    .map(f => f.replace(/\.json$/, ''))
    .sort()
  assert.deepEqual(onDisk, Object.keys(EXPECT).sort())
})

for (const [name, delta] of Object.entries(EXPECT)) {
  test(`fixture ${name}: each signal reads its one band, and the verdict and score follow from them`, () => {
    const input = fixture(name)
    const result = assessMergeConfidence(input)
    const expected = { ...BASELINE, ...delta }

    // Registered ids, in the registered order, whatever the input holds.
    assert.deepEqual(result.signals.map(s => s.id), SPEC_ORDER)

    for (const id of GATING_IDS) {
      const entry = signalOf(result, id)
      const want = expected[id]
      assert.equal(entry.band, want.band, `${name}: ${id} band (${entry.reason})`)
      assert.deepEqual(entry.flags, want.flags, `${name}: ${id} flags`)
      assert.equal(entry.kind, want.kind, `${name}: ${id} kind`)
      assert.equal(entry.gating, true)
      assert.equal(typeof entry.reason, 'string')
      assert.ok(entry.reason.length > 0, `${name}: ${id} carries no reason`)
      assert.ok(Array.isArray(entry.evidence) && entry.evidence.length > 0, `${name}: ${id} carries no evidence`)
      for (const flag of entry.flags) assert.ok(FLAGS.includes(flag), `${name}: ${id} produced unpublished flag ${flag}`)
    }

    // Each informational entry has evidence and no band, and never drives.
    for (const id of INFORMATIONAL) {
      const informational = signalOf(result, id)
      assert.equal(informational.gating, false, `${name}: ${id} gating`)
      assert.equal(informational.band, null, `${name}: ${id} band`)
      assert.equal(informational.kind, null, `${name}: ${id} kind`)
      assert.ok(informational.evidence.length > 0, `${name}: ${id} carries no evidence`)
      assert.ok(!result.driving.some(d => d.id === id), `${name}: ${id} drives`)
    }

    // No reason names a producer that has yet to land: every signal has one.
    for (const entry of result.signals) {
      assert.doesNotMatch(said(entry), /producer|not landed|E6/, `${name}: ${entry.id} names an absent producer`)
    }
    assert.ok(
      !result.reasons.some(line => /can never|cannot read MERGE|no input to this version/i.test(line)),
      `${name}: a reason line says MERGE is unreachable`
    )

    // Verdict: MERGE iff every gating signal is green; BLOCK iff something is red.
    const bands = GATING_IDS.map(id => expected[id].band)
    const worst = worstOf(bands)
    assert.equal(result.verdict, verdictOf(worst))
    assert.equal(result.worstBand, worst)

    // Driving: every non-green gating signal, each saying what would lift it.
    const notGreen = GATING_IDS.filter(id => expected[id].band !== 'green')
    assert.deepEqual(result.driving.map(d => d.id).sort(), [...notGreen].sort())
    for (const entry of result.driving) {
      assert.ok(KINDS.includes(entry.kind), `${name}: driving ${entry.id} has kind ${entry.kind}`)
      assert.ok(BAND_RANK[entry.band] > BAND_RANK.green)
    }

    // Score, from the published ceilings.
    const clean = GATING_IDS.filter(id => expected[id].band === 'green' && expected[id].flags.length === 0).length
    assert.equal(result.score, expectedScore(worst, clean, GATING_IDS.length), `${name} score`)
    assert.equal(result.counts.gating, GATING_IDS.length)
    assert.equal(result.counts.clean, clean)
  })
}

test('a clean input reads MERGE at the green ceiling, drives nothing, and no line says MERGE cannot be read', () => {
  const result = assessMergeConfidence(fixture('all-observable-green'))
  assert.equal(result.verdict, 'MERGE')
  assert.equal(result.worstBand, 'green')
  assert.deepEqual(result.driving, [])
  assert.equal(result.score, MERGE_BANDS.ceiling.green)
  assert.equal(result.counts.clean, result.counts.gating)
  for (const id of ['conformance.living', 'spec.coverage']) {
    const entry = signalOf(result, id)
    assert.equal(entry.band, 'green', `${id}: ${entry.reason}`)
    assert.deepEqual(entry.flags, [], id)
    assert.doesNotMatch(said(entry), /producer|not landed|E6/, `${id} names an absent producer`)
  }
  assert.ok(
    !result.reasons.some(line => /can never|cannot read MERGE|no input to this version|producer|not landed|E6/i.test(line)),
    `a reason line speaks of an absent producer or an unreachable MERGE: ${result.reasons.join(' | ')}`
  )
})

test('an input that omits the two newest facts reads them unobserved as not gathered, naming no absent capability', () => {
  const result = assessMergeConfidence(fixture('new-inputs-not-gathered'))
  assert.equal(result.verdict, 'HUMAN')
  for (const id of ['conformance.living', 'spec.coverage']) {
    const entry = signalOf(result, id)
    assert.equal(entry.band, 'unobserved', id)
    assert.equal(entry.kind, 'evidence', id)
    assert.match(entry.reason, /not gathered/, `${id}: ${entry.reason}`)
    assert.doesNotMatch(said(entry), /producer|not landed|E6|yet to be built/, `${id} names a capability that is not built`)
  }
  assert.deepEqual(result.driving.map(d => d.id).sort(), ['conformance.living', 'spec.coverage'])
})

// --- preconditions: the boundary fixtures sit on the boundary they claim -------
//
// The fixtures are data, so they hold numbers. These assertions tie each
// boundary fixture to the published value it straddles, so a re-tuned band
// fails here, naming the fixture, rather than silently testing the wrong side.

test('each boundary fixture sits where its name says relative to MERGE_BANDS', () => {
  const cov = name => fixture(name).coverage
  const decline = c => c.baseTotalPct - c.headTotalPct
  assert.ok(decline(cov('coverage-decline-inside')) > 0)
  assert.ok(decline(cov('coverage-decline-inside')) < MERGE_BANDS.maxCoverageDeclinePts)
  assert.equal(decline(cov('coverage-decline-at-tolerance')), MERGE_BANDS.maxCoverageDeclinePts)
  assert.ok(decline(cov('coverage-decline-beyond')) > MERGE_BANDS.maxCoverageDeclinePts)
  assert.ok(cov('coverage-no-baseline').diffPct > MERGE_BANDS.patchCoverageFloorPct)
  assert.equal(cov('coverage-patch-at-floor').diffPct, MERGE_BANDS.patchCoverageFloorPct)
  assert.ok(cov('coverage-tiny-diff').changedLines < MERGE_BANDS.minChangedLinesForCoverage)
  assert.ok(cov('coverage-tiny-diff').diffPct < MERGE_BANDS.patchCoverageFloorPct, 'the tiny diff is exempt, not passing')
  assert.equal(cov('coverage-at-size-floor').changedLines, MERGE_BANDS.minChangedLinesForCoverage)
  assert.ok(cov('coverage-at-size-floor').diffPct < MERGE_BANDS.patchCoverageFloorPct)
  // The fixtures that sit under the small-change floor on purpose: the tiny
  // diff, and the change whose only added lines the report never saw.
  const UNDER_FLOOR = ['coverage-tiny-diff', 'coverage-unreported']
  for (const name of Object.keys(EXPECT).filter(n => n.startsWith('coverage-'))) {
    const c = cov(name)
    if (c.changedLines >= MERGE_BANDS.minChangedLinesForCoverage || name === 'coverage-at-size-floor') continue
    assert.ok(UNDER_FLOOR.includes(name), `${name} unexpectedly sits under the small-change floor`)
  }
  for (const name of UNDER_FLOOR) {
    assert.ok(cov(name).changedLines < MERGE_BANDS.minChangedLinesForCoverage, `${name} is no longer under the floor`)
  }
  assert.ok(decline(cov('coverage-unreported-decline')) > MERGE_BANDS.maxCoverageDeclinePts)
  assert.ok(cov('coverage-unreported-decline').changedLines >= MERGE_BANDS.minChangedLinesForCoverage)
  assert.ok(cov('all-observable-green').changedLines >= MERGE_BANDS.minChangedLinesForCoverage)

  const warnings = name => fixture(name).review.surviving.filter(f => f.severity === 'warning')
  assert.equal(warnings('review-warnings-over-cap').length, MERGE_BANDS.maxWarningsForMerge + 1)
  assert.ok(warnings('all-observable-green').length <= MERGE_BANDS.maxWarningsForMerge)
  for (const finding of fixture('all-observable-green').review.surviving) {
    assert.ok(finding.votes.total >= MERGE_BANDS.minVerdictsPerFinding, 'the green review must clear the verdict floor')
  }
  assert.ok(
    warnings('review-votes-below-floor').some(f => f.votes.total < MERGE_BANDS.minVerdictsPerFinding)
  )

  const diff = fixture('all-observable-green').diff
  assert.ok(diff.changedLines <= MERGE_BANDS.maxChangedLinesForMerge)
  assert.ok(diff.changedFiles <= MERGE_BANDS.maxChangedFilesForMerge)
})

// --- the review signals --------------------------------------------------------

test('a surviving blocker is red, and the evidence names its file and title', () => {
  const input = fixture('review-with-blocker')
  const blocker = input.review.surviving.find(f => f.severity === 'blocker')
  const entry = signalOf(assessMergeConfidence(input), 'review.blockers')
  assert.match(said(entry), new RegExp(blocker.title))
  assert.ok(said(entry).includes(blocker.file))
})

test('a finding with an unrecognised severity is red, naming the finding and the rejected severity', () => {
  const input = fixture('review-malformed')
  const [finding] = input.review.surviving
  const result = assessMergeConfidence(input)
  const entry = signalOf(result, 'review.blockers')
  assert.equal(result.verdict, 'BLOCK')
  assert.ok(said(entry).includes(finding.title))
  assert.ok(said(entry).includes(finding.severity))
})

test('warnings over the cap name the cap and its published value', () => {
  const entry = signalOf(assessMergeConfidence(fixture('review-warnings-over-cap')), 'review.warnings')
  assert.ok(entry.reason.includes('MERGE_BANDS.maxWarningsForMerge'), entry.reason)
  assert.ok(entry.reason.includes(String(MERGE_BANDS.maxWarningsForMerge)), entry.reason)
})

test('no review is amber on the ran signal because no review ran; a review with no dimension record is amber', () => {
  const none = signalOf(assessMergeConfidence(fixture('no-review')), 'review.ran')
  assert.match(none.reason, /no review ran/i)
  const unrecorded = signalOf(assessMergeConfidence(fixture('review-no-dimensions')), 'review.ran')
  assert.equal(unrecorded.band, 'amber')
  assert.equal(unrecorded.kind, 'evidence')
  assert.deepEqual(unrecorded.flags, [])
  assert.match(unrecorded.reason, /recorded neither its dimensions nor its coverage/)
})

// --- the proof of coverage on the review signals (spec: review/merge-confidence) ---

test('pr28: the unproven review is amber on the ran signal, names the four dimensions and four files, and is not MERGE', () => {
  const result = assessMergeConfidence(fixture('review-unproven-pr28'))
  const ran = signalOf(result, 'review.ran')
  assert.equal(ran.band, 'amber')
  assert.equal(ran.kind, 'evidence')
  for (const name of ['language', 'technical-lead', 'domain', 'blast-radius']) {
    assert.ok(ran.evidence.includes(`unproven: ${name} (coverage not recorded)`), said(ran))
  }
  for (const file of ['hooks/mod.mjs', 'lib/meter-palette.mjs', 'lib/settle-meter.mjs', 'lib/spec-meter.mjs']) {
    assert.ok(ran.evidence.includes(`uncited: ${file}`), said(ran))
  }
  assert.equal(result.verdict, 'HUMAN')
  // The blockers signal stays green and says the proof does not hold.
  const blockers = signalOf(result, 'review.blockers')
  assert.equal(blockers.band, 'green')
  assert.match(blockers.reason, /raised no surviving finding and its proof of coverage does not hold/)
})

test('an unread input is named with its dimension, and a review that raised findings still needs its coverage proved', () => {
  const unread = signalOf(assessMergeConfidence(fixture('review-unread')), 'review.ran')
  assert.ok(unread.evidence.some(l => l.includes('qa') && l.includes('delta specs')), said(unread))
  const uncited = assessMergeConfidence(fixture('review-uncited'))
  assert.match(signalOf(uncited, 'review.ran').reason, /src\/widgets\/catalogue\.ts/)
  assert.equal(signalOf(uncited, 'review.warnings').band, 'green')
  const noProof = signalOf(assessMergeConfidence(fixture('review-no-proof')), 'review.ran')
  assert.match(noProof.reason, /no proof of coverage/)
})

test('a clean adjudicated review with a proof that holds says so on the blockers signal', () => {
  const blockers = signalOf(assessMergeConfidence(fixture('all-observable-green')), 'review.blockers')
  assert.match(blockers.reason, /its proof of coverage holds/)
})

test('a degraded domain or blast-radius input is a flag that lowers the score, and both can stand together', () => {
  const green = assessMergeConfidence(fixture('all-observable-green'))
  for (const [name, flag] of [['review-domain-degraded', 'domain-partial'], ['review-blast-degraded', 'blast-radius-partial']]) {
    const result = assessMergeConfidence(fixture(name))
    const ran = signalOf(result, 'review.ran')
    assert.equal(ran.band, 'green')
    assert.deepEqual(ran.flags, [flag])
    assert.ok(result.score < green.score, `${name} scores below the same input without it`)
  }
  const both = fixture('review-domain-degraded')
  both.review.dimensions.degraded.push(...fixture('review-blast-degraded').review.dimensions.degraded)
  assert.deepEqual([...signalOf(assessMergeConfidence(both), 'review.ran').flags].sort(), ['blast-radius-partial', 'domain-partial'])
  const page = readFileSync(DELIVERY_PAGE, 'utf8')
  for (const flag of ['domain-partial', 'blast-radius-partial']) {
    assert.match(page, new RegExp(`^\\| \`${flag}\` \\|`, 'm'), `docs/15 has no flag row for ${flag}`)
  }
})

test('an incomplete review, and one whose selected dimension could not run, are amber naming why', () => {
  const incomplete = signalOf(assessMergeConfidence(fixture('review-incomplete')), 'review.ran')
  assert.match(incomplete.reason, /did not complete/)

  const input = fixture('all-observable-green')
  input.review.dimensions = { ...input.review.dimensions, ran: ['qa'], unavailable: ['typescript'] }
  const unavailable = signalOf(assessMergeConfidence(input), 'review.ran')
  assert.equal(unavailable.band, 'amber')
  assert.equal(unavailable.kind, 'evidence')
  assert.match(unavailable.reason, /typescript/)
})

test('a selected dimension recorded neither as ran nor as unavailable is amber, naming it', () => {
  const input = fixture('all-observable-green')
  input.review.dimensions = { ...input.review.dimensions, ran: ['qa'], unavailable: [] }
  const entry = signalOf(assessMergeConfidence(input), 'review.ran')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'evidence')
  assert.match(entry.reason, /no record that they ran: typescript/)
})

test('a refused refutation, and verdicts below the floor, are amber on the adversarial signal', () => {
  const refused = signalOf(assessMergeConfidence(fixture('review-dismissal-rejected')), 'review.adversarial')
  assert.match(refused.reason, /refus/)
  const thin = signalOf(assessMergeConfidence(fixture('review-votes-below-floor')), 'review.adversarial')
  assert.ok(thin.reason.includes('MERGE_BANDS.minVerdictsPerFinding'), thin.reason)
  assert.ok(thin.reason.includes(String(MERGE_BANDS.minVerdictsPerFinding)), thin.reason)
})

test('a blocker the quality band removed is amber on the adversarial signal, needs a person, and names the finding', () => {
  const input = fixture('review-blocker-dropped-by-quality')
  const [dropped] = input.review.droppedByQuality
  assert.equal(dropped.severity, 'blocker', 'precondition')
  assert.ok(!input.review.surviving.some(f => f.title === dropped.title), 'precondition: it is not among the surviving')
  const result = assessMergeConfidence(input)
  assert.equal(signalOf(result, 'review.blockers').band, 'green', 'precondition: the blockers signal cannot see it')
  const entry = signalOf(result, 'review.adversarial')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'person')
  assert.match(entry.reason, /quality band/)
  assert.ok(said(entry).includes(dropped.title), said(entry))
  assert.ok(said(entry).includes(dropped.file), said(entry))
  assert.equal(result.verdict, 'HUMAN')

  // The severity is read as the gate reads it, and one the gate would reject holds too.
  for (const severity of ['BLOCKER', ' blocker ', 'critical', undefined]) {
    const odd = fixture('review-blocker-dropped-by-quality')
    odd.review.droppedByQuality[0].severity = severity
    assert.equal(signalOf(assessMergeConfidence(odd), 'review.adversarial').band, 'amber', JSON.stringify(severity))
  }
  // A warning or a suggestion the band removed is the band doing its job.
  for (const severity of ['warning', 'suggestion', 'WARNING']) {
    const weak = fixture('review-blocker-dropped-by-quality')
    weak.review.droppedByQuality[0].severity = severity
    const read = assessMergeConfidence(weak)
    assert.equal(signalOf(read, 'review.adversarial').band, 'green', severity)
    assert.equal(read.verdict, 'MERGE', severity)
  }
  // A review record with no such list has nothing to read, and is not held for it.
  const absent = fixture('review-blocker-dropped-by-quality')
  delete absent.review.droppedByQuality
  assert.equal(signalOf(assessMergeConfidence(absent), 'review.adversarial').band, 'green')
})

// --- risk, read at merge over the touched paths only (design D9) ---------------------

/** The green input with only its changed paths and artifact text replaced. */
function riskInput(changedPaths, artifacts = {}) {
  const input = fixture('all-observable-green')
  input.changedPaths = changedPaths
  input.artifacts = artifacts
  return input
}

// Artifact text whose words classify critical at the spec stage: payment words,
// and the idempotency word, the one signal that has only a text rule.
const CRITICAL_PROSE = Object.freeze({
  'proposal.md': '## Why\n\nCharge the card once: the receipt write is idempotent, so a retry never double-charges.\n',
  'design.md': '## Decisions\n\nD1. The payment flow refunds through the existing billing client.\n'
})

test('precondition: the critical prose classifies critical when artifact text is read', () => {
  assert.equal(classifyRisk({ artifacts: { ...CRITICAL_PROSE } }).riskClass, 'critical')
  assert.ok(!MERGE_ALLOWED_CLASSES.includes('critical'))
  assert.ok(MERGE_ALLOWED_CLASSES.includes(UNMATCHED_SOURCE_CLASS), 'the unmatched-source class must be mergeable for the edge below')
})

test('a docs-and-tests change is green on risk with the class in the evidence, whatever the artifact text says', () => {
  const docsOnly = signalOf(assessMergeConfidence(fixture('docs-only')), 'risk.class')
  assert.equal(docsOnly.band, 'green')
  assert.match(said(docsOnly), /\blow\b/)

  for (const artifacts of [{}, { ...CRITICAL_PROSE }]) {
    const what = Object.keys(artifacts).length ? 'with critical prose' : 'with no prose'
    const entry = signalOf(
      assessMergeConfidence(riskInput(['docs/widgets.md', 'test/widgets/catalogue.test.ts'], artifacts)),
      'risk.class'
    )
    assert.equal(entry.band, 'green', `${what}: ${said(entry)}`)
    assert.equal(entry.flags.length, 0, what)
    assert.match(said(entry), /\bclass low\b/, what)
    assert.match(said(entry), /docs-tests-only/, what)
  }
})

test('a payment path is amber, needs a person, and names the payment signal and the path — never red', () => {
  const entry = signalOf(assessMergeConfidence(fixture('risk-payment')), 'risk.class')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'person')
  assert.match(said(entry), /payment/)
  assert.ok(said(entry).includes('src/payments/charge.ts'))
  assert.ok(entry.reason.includes('MERGE_ALLOWED_CLASSES'), entry.reason)

  // The path alone earns the signal at merge; the prose beside it adds nothing.
  for (const artifacts of [{}, { ...CRITICAL_PROSE }]) {
    const what = Object.keys(artifacts).length ? 'with critical prose' : 'with no prose'
    const alone = signalOf(assessMergeConfidence(riskInput(['src/payments/charge.ts'], artifacts)), 'risk.class')
    assert.equal(alone.band, 'amber', `${what}: never red, and not green`)
    assert.equal(alone.kind, 'person', what)
    assert.match(said(alone), /payment: path src\/payments\/charge\.ts/, `${what}: ${said(alone)}`)
    assert.doesNotMatch(said(alone), /proposal\.md|design\.md|idempotency/, `${what}: artifact text was read at merge`)
  }
})

test('no changed paths fails closed to amber with the classifier’s unclassifiable reason, with and without artifact text', () => {
  const empty = signalOf(assessMergeConfidence(fixture('risk-empty')), 'risk.class')
  assert.equal(empty.band, 'amber', 'the classifier answered, so this is not unobserved')
  assert.match(said(empty), /unclassifiable/)

  for (const artifacts of [{}, { ...CRITICAL_PROSE }, { 'proposal.md': '## Why\n\nList the widgets in one view.\n' }]) {
    const what = JSON.stringify(Object.keys(artifacts))
    const entry = signalOf(assessMergeConfidence(riskInput([], artifacts)), 'risk.class')
    assert.equal(entry.band, 'amber', `${what}: not green and not unobserved, because the classifier answered`)
    assert.equal(entry.kind, 'person', what)
    assert.match(said(entry), /unclassifiable/, `${what}: artifact text is not read at merge, so nothing is left to classify`)
    assert.match(said(entry), new RegExp(`\\bclass ${UNCLASSIFIABLE_CLASS}\\b`), what)
  }
})

test('prose, a test path’s token and a test under a payments directory are not read at merge: the unmatched-source class, green', () => {
  const changedPaths = ['lib/receipt.mjs', 'test/spine/review-policy.test.mjs', 'test/payments/charge.test.mjs']
  const entry = signalOf(assessMergeConfidence(riskInput(changedPaths, { ...CRITICAL_PROSE })), 'risk.class')
  assert.equal(entry.band, 'green', said(entry))
  assert.match(said(entry), new RegExp(`\\bclass ${UNMATCHED_SOURCE_CLASS}\\b`), said(entry))
  assert.match(said(entry), /unmatched-source/, said(entry))
  assert.ok(said(entry).includes('lib/receipt.mjs'), said(entry))
  assert.doesNotMatch(said(entry), /\bpayment\b|auth-session|idempotency/, 'no signal fired from a test path or from prose')

  // The same paths and text, read as `interlock risk` reads them, still classify
  // above the merge-allowed classes: only the merge-time reading changed.
  const specStage = classifyRisk({ changedPaths, artifacts: { ...CRITICAL_PROSE } })
  assert.ok(!MERGE_ALLOWED_CLASSES.includes(specStage.riskClass), specStage.riskClass)
})

// --- verification ----------------------------------------------------------------

test('a type check that failed at the final gate without halting is red, naming the type-check failure', () => {
  const input = fixture('typecheck-failed-final')
  assert.equal(input.verify.halt, false, 'precondition: the final gate did not halt')
  assert.ok(input.verify.banners.some(b => b.startsWith('TYPECHECK FAILED (non-blocking at the final gate)')))
  const result = assessMergeConfidence(input)
  const entry = signalOf(result, 'verify.suite')
  assert.equal(result.verdict, 'BLOCK')
  assert.match(said(entry), /typecheck/)
  assert.match(said(entry), /fail/)
})

test('a halted unit suite is red and BLOCK', () => {
  const result = assessMergeConfidence(fixture('verify-halt'))
  assert.equal(signalOf(result, 'verify.suite').band, 'red')
  assert.equal(result.verdict, 'BLOCK')
})

test('pre-existing unit failures are amber, need a person, and say they are pre-existing', () => {
  const entry = signalOf(assessMergeConfidence(fixture('unit-pre-existing')), 'verify.suite')
  assert.match(entry.reason, /pre-existing/)
})

test('each skip reason resolves to the one band the requirement names, each reason naming the kind', () => {
  const read = name => signalOf(assessMergeConfidence(fixture(name)), 'verify.suite')
  assert.deepEqual(read('docs-only').flags, ['docs-only-changes'])
  for (const name of ['verify-skipped-no-profile', 'verify-skipped-no-command']) {
    const entry = read(name)
    assert.equal(entry.band, 'amber', name)
    assert.deepEqual(entry.flags, [], `${name}: a missing unit suite is never a flag`)
    assert.match(entry.reason, /unit/)
  }
  assert.match(read('verify-budget-exceeded').reason, /unit/)
  assert.match(read('verify-budget-exceeded').reason, /budget/)
  assert.match(read('typecheck-no-result').reason, /typecheck/)
  assert.deepEqual(read('typecheck-no-command').flags, ['no-typecheck'])
})

test('a flag on one blocking kind is still reported when the other kind holds the suite at a worse band', () => {
  const input = fixture('typecheck-no-command')
  input.verify = { ...input.verify, unit: fixture('unit-pre-existing').verify.unit }
  const entry = signalOf(assessMergeConfidence(input), 'verify.suite')
  assert.equal(entry.band, 'amber', entry.reason)
  assert.deepEqual(entry.flags, ['no-typecheck'])
})

test('a skip reason this table does not name fails closed to amber', () => {
  const input = fixture('all-observable-green')
  input.verify = { ...input.verify, unit: null, skipped: [...input.verify.skipped, { kind: 'unit', reason: 'disabled-by-caller' }] }
  const entry = signalOf(assessMergeConfidence(input), 'verify.suite')
  assert.equal(entry.band, 'amber')
  assert.match(entry.reason, /disabled-by-caller/)
})

test('a verdict written before the typecheck field existed reads the type check as never reported', () => {
  const input = fixture('all-observable-green')
  delete input.verify.typecheck
  const entry = signalOf(assessMergeConfidence(input), 'verify.suite')
  assert.equal(entry.band, 'unobserved')
  assert.match(entry.reason, /typecheck/)
})

test('a verdict that is not from the final gate makes both verification signals unobserved', () => {
  const result = assessMergeConfidence(fixture('verify-not-final'))
  for (const id of ['verify.suite', 'verify.e2e']) assert.match(signalOf(result, id).reason, /final/)
})

test('an e2e suite that ran and failed is amber needing a fix, with the suite still green', () => {
  const result = assessMergeConfidence(fixture('e2e-failed'))
  assert.equal(signalOf(result, 'verify.suite').band, 'green')
  assert.equal(result.verdict, 'HUMAN')
  assert.ok(result.driving.some(d => d.id === 'verify.e2e' && d.kind === 'finding'))
})

test('each e2e skip reason resolves to its band', () => {
  const withE2eSkip = reason => {
    const input = fixture('all-observable-green')
    input.verify = { ...input.verify, e2e: null, skipped: [...input.verify.skipped, { kind: 'e2e', reason }] }
    return signalOf(assessMergeConfidence(input), 'verify.e2e')
  }
  for (const reason of ['e2e-not-enabled', 'e2e-not-requested', 'no-test-profile', 'no-detectable-command']) {
    const entry = withE2eSkip(reason)
    assert.equal(entry.band, 'green', reason)
    assert.deepEqual(entry.flags, ['no-e2e'], reason)
  }
  assert.deepEqual(withE2eSkip('docs-only-changes').flags, [], 'docs-only carries its flag on the suite signal only')
  assert.equal(withE2eSkip('verify-budget-exceeded').band, 'unobserved')

  const planned = fixture('all-observable-green')
  planned.verify = { ...planned.verify, e2e: null }
  assert.equal(signalOf(assessMergeConfidence(planned), 'verify.e2e').band, 'unobserved')
})

test('a green final verdict with e2e not configured: suite green with no flag, e2e green with the flag', () => {
  const result = assessMergeConfidence(fixture('e2e-not-configured'))
  assert.deepEqual(signalOf(result, 'verify.suite').flags, [])
  assert.deepEqual(signalOf(result, 'verify.e2e').flags, ['no-e2e'])
})

// --- coverage --------------------------------------------------------------------

test('a decline inside the tolerance is green, stating both totals and the tolerance by name', () => {
  const input = fixture('coverage-decline-inside')
  const entry = signalOf(assessMergeConfidence(input), 'verify.coverage')
  assert.ok(said(entry).includes(String(input.coverage.headTotalPct)))
  assert.ok(said(entry).includes(String(input.coverage.baseTotalPct)))
  assert.ok(said(entry).includes('MERGE_BANDS.maxCoverageDeclinePts'))
})

test('a decline beyond the tolerance is amber with both totals, needing a fix', () => {
  const input = fixture('coverage-decline-beyond')
  const result = assessMergeConfidence(input)
  const entry = signalOf(result, 'verify.coverage')
  assert.ok(said(entry).includes(String(input.coverage.headTotalPct)))
  assert.ok(said(entry).includes(String(input.coverage.baseTotalPct)))
  assert.equal(result.verdict, 'HUMAN')
})

test('a baseline from another branch is unobserved; a tiny change is green with the floor named', () => {
  assert.match(signalOf(assessMergeConfidence(fixture('coverage-not-ancestor')), 'verify.coverage').reason, /ancestor/)
  const tiny = signalOf(assessMergeConfidence(fixture('coverage-tiny-diff')), 'verify.coverage')
  assert.ok(tiny.reason.includes('MERGE_BANDS.minChangedLinesForCoverage'), tiny.reason)
})

test('the patch floor and the size floor name their bands', () => {
  const atFloor = signalOf(assessMergeConfidence(fixture('coverage-patch-at-floor')), 'verify.coverage')
  assert.ok(said(atFloor).includes('MERGE_BANDS.patchCoverageFloorPct'))
  const judged = signalOf(assessMergeConfidence(fixture('coverage-at-size-floor')), 'verify.coverage')
  assert.ok(said(judged).includes('MERGE_BANDS.patchCoverageFloorPct'))
})

test('coverage not configured is green with the flag, from the coverage input or from the final verdict', () => {
  const declared = fixture('all-observable-green')
  declared.coverage = { configured: false }
  const fromInput = signalOf(assessMergeConfidence(declared), 'verify.coverage')
  assert.equal(fromInput.band, 'green')
  assert.deepEqual(fromInput.flags, ['no-coverage'])

  const skipped = fixture('all-observable-green')
  skipped.coverage = null
  skipped.verify = { ...skipped.verify, coverage: null, skipped: [...skipped.verify.skipped, { kind: 'coverage', reason: 'coverage-not-configured' }] }
  const fromVerdict = signalOf(assessMergeConfidence(skipped), 'verify.coverage')
  assert.equal(fromVerdict.band, 'green')
  assert.deepEqual(fromVerdict.flags, ['no-coverage'])

  const absent = fixture('all-observable-green')
  absent.coverage = null
  const unobserved = signalOf(assessMergeConfidence(absent), 'verify.coverage')
  assert.equal(unobserved.band, 'unobserved')
  assert.match(unobserved.reason, /--coverage/)
})

// --- changed source the report does not list (design D13) --------------------------

const verifyCoverageOf = name => signalOf(assessMergeConfidence(fixture(name)), 'verify.coverage')

test('every changed source file in the report: no unmeasured-source flag', () => {
  const input = fixture('all-observable-green')
  assert.deepEqual(input.coverage.unreportedFiles, [], 'precondition: the green input states an empty list')
  const entry = signalOf(assessMergeConfidence(input), 'verify.coverage')
  assert.equal(entry.band, 'green')
  assert.ok(!entry.flags.includes('unmeasured-source'))
})

test('a new source file no test loaded is a flag under the small-change floor, named with its added lines, and lowers the score', () => {
  const input = fixture('coverage-unreported')
  const [file] = input.coverage.unreportedFiles
  assert.equal(input.coverage.unreportedFiles.length, 1)
  const entry = verifyCoverageOf('coverage-unreported')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, ['unmeasured-source'])
  assert.ok(entry.reason.includes('MERGE_BANDS.minChangedLinesForCoverage'), 'the floor still decides the band')
  assert.ok(said(entry).includes(file), said(entry))
  assert.ok(said(entry).includes(String(input.coverage.unreportedAddedLines)), said(entry))

  const flagged = assessMergeConfidence(input)
  const plain = assessMergeConfidence(fixture('all-observable-green'))
  assert.equal(flagged.verdict, 'MERGE', 'a flag does not move the band')
  assert.ok(flagged.score < plain.score, `${flagged.score} is not below ${plain.score}`)
})

test('the flag never moves a band: a decline with unreported source is still amber, names the file, and carries no flag', () => {
  const input = fixture('coverage-unreported-decline')
  const entry = verifyCoverageOf('coverage-unreported-decline')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'finding')
  assert.deepEqual(entry.flags, [])
  assert.ok(entry.evidence.some(line => line.includes(input.coverage.unreportedFiles[0])), entry.evidence.join('\n'))
  // The band is what it is without the two fields.
  assert.equal(verifyCoverageOf('coverage-decline-beyond').band, entry.band)
})

test('an input from an older producer raises no flag and says the input does not state unreported files', () => {
  const input = fixture('coverage-unreported-fields-absent')
  assert.ok(!('unreportedFiles' in input.coverage) && !('unreportedAddedLines' in input.coverage))
  const entry = verifyCoverageOf('coverage-unreported-fields-absent')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, [])
  assert.ok(entry.evidence.some(line => /does not state/.test(line)), entry.evidence.join('\n'))
  // And an input that does state them does not say so.
  assert.ok(!verifyCoverageOf('all-observable-green').evidence.some(line => /does not state/.test(line)))
})

test('no coverage configured is green with no-coverage and never unmeasured-source', () => {
  const input = fixture('all-observable-green')
  input.coverage = { configured: false, unreportedFiles: null, unreportedAddedLines: null }
  const entry = signalOf(assessMergeConfidence(input), 'verify.coverage')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, ['no-coverage'])
})

test('the flag rides every green reading: the tolerance, the patch floor and the size floor each keep their own', () => {
  const unreported = { unreportedFiles: ['src/widgets/importer.ts'], unreportedAddedLines: 12 }
  for (const [name, own] of [
    ['coverage-decline-inside', []],
    ['coverage-no-baseline', ['no-baseline']],
    ['coverage-tiny-diff', []]
  ]) {
    const input = fixture(name)
    input.coverage = { ...input.coverage, ...unreported }
    const entry = signalOf(assessMergeConfidence(input), 'verify.coverage')
    assert.equal(entry.band, 'green', name)
    assert.deepEqual([...entry.flags].sort(), [...own, 'unmeasured-source'].sort(), name)
  }
  // An unobserved reading names the files too, and is still unobserved.
  const stale = fixture('coverage-not-ancestor')
  stale.coverage = { ...stale.coverage, ...unreported }
  const entry = signalOf(assessMergeConfidence(stale), 'verify.coverage')
  assert.equal(entry.band, 'unobserved')
  assert.deepEqual(entry.flags, [])
  assert.ok(entry.evidence.some(line => line.includes('src/widgets/importer.ts')))
})

// --- pipeline --------------------------------------------------------------------

test('a failed required check is red, naming the check', () => {
  const entry = signalOf(assessMergeConfidence(fixture('pipeline-required-fail')), 'ci.pipeline')
  assert.ok(said(entry).includes('unit'))
})

test('a pending check and a stale commit are unobserved with their reasons', () => {
  assert.match(signalOf(assessMergeConfidence(fixture('pipeline-pending')), 'ci.pipeline').reason, /pending/)
  assert.match(signalOf(assessMergeConfidence(fixture('pipeline-stale-sha')), 'ci.pipeline').reason, /another commit/)
})

test('a failed required check on another commit is unobserved, still named, and does not BLOCK', () => {
  const result = assessMergeConfidence(fixture('pipeline-stale-sha-required-fail'))
  const entry = signalOf(result, 'ci.pipeline')
  assert.match(entry.reason, /another commit/)
  assert.ok(entry.evidence.some(line => line.includes('unit') && /fail/.test(line)), entry.evidence.join('\n'))
  assert.notEqual(result.verdict, 'BLOCK')
})

test('a pipeline with no checks is green with the no-pipeline flag', () => {
  const input = fixture('all-observable-green')
  input.pipeline = { ...input.pipeline, checks: [] }
  const entry = signalOf(assessMergeConfidence(input), 'ci.pipeline')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, ['no-pipeline'])
})

test('a pipeline whose checks is not a list is unobserved, saying the input is not well-formed, and is never MERGE', () => {
  const input = fixture('pipeline-checks-not-a-list')
  assert.equal(typeof input.pipeline.checks, 'string')
  assert.equal(input.pipeline.sha, input.headSha, 'precondition: the input is for the head commit')
  const result = assessMergeConfidence(input)
  const entry = signalOf(result, 'ci.pipeline')
  assert.equal(entry.band, 'unobserved')
  assert.match(entry.reason, /not well-formed/)
  assert.deepEqual(entry.flags, [], 'never the no-pipeline flag')
  assert.notEqual(result.verdict, 'MERGE')

  // A list that is simply absent reads the same way: absent is not empty.
  const missing = fixture('all-observable-green')
  delete missing.pipeline.checks
  const absent = signalOf(assessMergeConfidence(missing), 'ci.pipeline')
  assert.equal(absent.band, 'unobserved')
  assert.match(absent.reason, /not well-formed/)

  // The reproduced defect: a failed required check under a misspelt key.
  const misspelt = fixture('pipeline-required-fail')
  misspelt.pipeline = { sha: misspelt.pipeline.sha, check: misspelt.pipeline.checks }
  const hidden = assessMergeConfidence(misspelt)
  assert.equal(signalOf(hidden, 'ci.pipeline').band, 'unobserved')
  assert.notEqual(hidden.verdict, 'MERGE')
})

test('a pipeline holding an entry that is not an object is unobserved, saying the input is not well-formed', () => {
  const entry = signalOf(assessMergeConfidence(fixture('pipeline-entry-not-an-object')), 'ci.pipeline')
  assert.equal(entry.band, 'unobserved')
  assert.match(entry.reason, /not well-formed/)
})

test('an entry in a state outside the four is amber, needing more evidence, naming the entry and its state', () => {
  const input = fixture('pipeline-unknown-state')
  const odd = input.pipeline.checks.find(c => !['pass', 'fail', 'pending', 'skipped'].includes(c.state))
  const entry = signalOf(assessMergeConfidence(input), 'ci.pipeline')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'evidence')
  assert.ok(entry.reason.includes(`${odd.name}=${odd.state}`), entry.reason)
})

test('an excluded check is named in the evidence beside a green signal, and an input with no exclusions has no such line', () => {
  const input = fixture('pipeline-excluded')
  const [excluded] = input.pipeline.excluded
  assert.ok(!input.pipeline.checks.some(c => c.name === excluded), 'precondition: the excluded check is not an entry')
  const entry = signalOf(assessMergeConfidence(input), 'ci.pipeline')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, [])
  assert.ok(entry.evidence.some(line => line.includes(excluded) && /excluded by the caller/.test(line)), entry.evidence.join('\n'))

  const plain = signalOf(assessMergeConfidence(fixture('all-observable-green')), 'ci.pipeline')
  assert.ok(!plain.evidence.some(line => /excluded by the caller/.test(line)))
})

test('excluded names are in the evidence whatever band the signal reads', () => {
  const named = entry => entry.evidence.some(line => line.includes('merge-gate') && /excluded by the caller/.test(line))
  for (const name of ['pipeline-required-fail', 'pipeline-optional-fail', 'pipeline-pending', 'pipeline-stale-sha', 'pipeline-unknown-state']) {
    const input = fixture(name)
    input.pipeline = { ...input.pipeline, excluded: ['merge-gate'] }
    const entry = signalOf(assessMergeConfidence(input), 'ci.pipeline')
    assert.ok(named(entry), `${name} [${entry.band}]: ${entry.evidence.join(' | ')}`)
  }
  const empty = fixture('all-observable-green')
  empty.pipeline = { ...empty.pipeline, checks: [], excluded: ['merge-gate'] }
  const entry = signalOf(assessMergeConfidence(empty), 'ci.pipeline')
  assert.deepEqual(entry.flags, ['no-pipeline'])
  assert.ok(named(entry), entry.evidence.join(' | '))
})

// --- delta conformance -------------------------------------------------------------

test('every scenario confirmed is green, stating the number checked and the number counted', () => {
  const input = fixture('conformance-confirmed')
  const entry = signalOf(assessMergeConfidence(input), 'conformance.delta')
  assert.ok(said(entry).includes(`${input.handoff.scenariosChecked} of ${input.checklist.verdictsRequired}`))
})

test('an unconfirmed scenario is amber carrying both counts', () => {
  const input = fixture('conformance-unconfirmed')
  const entry = signalOf(assessMergeConfidence(input), 'conformance.delta')
  assert.ok(said(entry).includes(String(input.handoff.scenariosUnconfirmed)))
  assert.ok(said(entry).includes(String(input.checklist.verdictsRequired)))
})

test('a handoff that states a smaller denominator is judged against the command’s own count', () => {
  const input = fixture('conformance-short-denominator')
  assert.ok(input.handoff.verdictsRequired < input.checklist.verdictsRequired, 'precondition: the handoff claims less')
  const entry = signalOf(assessMergeConfidence(input), 'conformance.delta')
  assert.ok(entry.reason.includes(`${input.handoff.scenariosChecked} of ${input.checklist.verdictsRequired}`), entry.reason)
})

test('no checklist is amber with the checklist’s own reason', () => {
  const input = fixture('conformance-unavailable')
  assert.ok(signalOf(assessMergeConfidence(input), 'conformance.delta').reason.includes(input.checklist.reason))
})

test('no delta scenarios over changed source is amber, needing a fix, because the change promised no behaviour', () => {
  const entry = signalOf(assessMergeConfidence(fixture('conformance-no-scenarios-source')), 'conformance.delta')
  assert.match(entry.reason, /promised no behaviour/)
})

test('delta scenarios and no handoff is unobserved', () => {
  const input = fixture('all-observable-green')
  input.handoff = null
  const entry = signalOf(assessMergeConfidence(input), 'conformance.delta')
  assert.equal(entry.band, 'unobserved')
  assert.match(entry.reason, /--handoff/)
})

// --- living conformance (spec: review/merge-confidence; design D6) -------------------
//
// The input carries `living` — { skipped, partial, requirementsRequired, omitted,
// source } — and the handoff's requirementsChecked / requirementsUnconfirmed.
// The denominator is the command's own requirementsRequired, never the handoff's.

const livingOf = name => signalOf(assessMergeConfidence(fixture(name)), 'conformance.living')

test('every living requirement confirmed is green with no flag, stating the number checked and the number counted', () => {
  const input = fixture('living-confirmed')
  assert.equal(input.living.requirementsRequired, input.handoff.requirementsChecked)
  const entry = signalOf(assessMergeConfidence(input), 'conformance.living')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, [])
  assert.equal(entry.kind, null)
  assert.ok(said(entry).includes(`${input.handoff.requirementsChecked} of ${input.living.requirementsRequired}`), said(entry))
})

test('an unconfirmed living requirement is amber, needs more evidence, and carries both counts', () => {
  const input = fixture('living-unconfirmed')
  const entry = livingOf('living-unconfirmed')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'evidence')
  assert.ok(said(entry).includes(String(input.handoff.requirementsUnconfirmed)), said(entry))
  assert.ok(said(entry).includes(String(input.living.requirementsRequired)), said(entry))
  assert.notEqual(assessMergeConfidence(input).verdict, 'MERGE')
})

test('a handoff that states a smaller living denominator is judged against the command’s own count, and the stated one is ignored', () => {
  const input = fixture('living-short-denominator')
  assert.ok(input.handoff.requirementsRequired < input.living.requirementsRequired, 'precondition: the handoff claims less')
  assert.equal(input.handoff.requirementsUnconfirmed, 0)
  const entry = livingOf('living-short-denominator')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'evidence')
  assert.ok(
    entry.reason.includes(`${input.handoff.requirementsChecked} of ${input.living.requirementsRequired}`),
    entry.reason
  )
  assert.ok(
    !entry.reason.includes(`${input.handoff.requirementsChecked} of ${input.handoff.requirementsRequired}`),
    'the handoff’s own denominator was read'
  )
})

test('a handoff carrying neither living count is amber, not green and not unobserved', () => {
  const input = fixture('living-handoff-no-counts')
  assert.equal(input.handoff.requirementsChecked, undefined)
  assert.equal(input.handoff.requirementsUnconfirmed, undefined)
  const entry = livingOf('living-handoff-no-counts')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'evidence')
})

test('a living list skipped for want of a graph is green with the no-graph flag; an empty list is green with none', () => {
  const skipped = livingOf('living-skipped-no-graph')
  assert.equal(skipped.band, 'green')
  assert.deepEqual(skipped.flags, ['no-graph'])
  const empty = livingOf('living-empty')
  assert.equal(empty.band, 'green')
  assert.deepEqual(empty.flags, [])
  assert.equal(fixture('living-empty').living.skipped, null, 'precondition: empty is not skipped')
  assert.equal(fixture('living-empty').living.partial, null, 'precondition: empty is not partial')
  assert.ok(said(empty).length > 0)
  // Nothing to confirm needs no answer, so the handoff's silence on the count does not hold it.
  assert.equal(fixture('living-empty').handoff.requirementsChecked, undefined)
})

test('a list built from declared capabilities only adds no-graph to whichever band the answers decide', () => {
  const confirmed = livingOf('living-partial')
  assert.equal(confirmed.band, 'green')
  assert.deepEqual(confirmed.flags, ['no-graph'])

  const input = fixture('living-partial')
  input.handoff.requirementsUnconfirmed = 1
  const unconfirmed = signalOf(assessMergeConfidence(input), 'conformance.living')
  assert.equal(unconfirmed.band, 'amber')
  assert.deepEqual(unconfirmed.flags, ['no-graph'])
})

test('a list the bound cut short is green with requirements-omitted, its evidence stating asked and left out, and scores below the uncut list', () => {
  const input = fixture('living-omitted')
  assert.equal(input.living.omitted.length, 2)
  const entry = livingOf('living-omitted')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, ['requirements-omitted'])
  assert.match(said(entry), /\b4\b/)
  assert.match(said(entry), /\b2\b/)
  assert.match(said(entry), /left out/)

  const cut = assessMergeConfidence(input)
  const plain = assessMergeConfidence(fixture('all-observable-green'))
  assert.equal(cut.verdict, 'MERGE', 'a flag does not move the band')
  assert.ok(cut.score < plain.score, `${cut.score} is not below ${plain.score}`)
  assert.equal(cut.counts.clean, plain.counts.clean - 1)
})

test('a list the bound cut short carries requirements-omitted and what was left out at an amber reading too, with no-graph beside it', () => {
  const left = fixture('living-omitted').living.omitted
  const leftOut = entry => left.every(o => said(entry).includes(o.heading)) && /4 requirement\(s\) asked and 2 left out/.test(said(entry))

  // An unconfirmed requirement.
  const unconfirmed = livingOf('living-omitted-unconfirmed')
  assert.equal(unconfirmed.band, 'amber')
  assert.deepEqual(unconfirmed.flags, ['requirements-omitted'])
  assert.ok(leftOut(unconfirmed), said(unconfirmed))
  assert.equal(assessMergeConfidence(fixture('living-omitted-unconfirmed')).verdict, 'HUMAN', 'the flag does not move the band')

  // A short count, and a handoff with no living counts.
  const short = fixture('living-omitted')
  short.handoff.requirementsChecked = 3
  const noCounts = fixture('living-omitted')
  delete noCounts.handoff.requirementsChecked
  delete noCounts.handoff.requirementsUnconfirmed
  for (const input of [short, noCounts]) {
    const entry = signalOf(assessMergeConfidence(input), 'conformance.living')
    assert.equal(entry.band, 'amber')
    assert.deepEqual(entry.flags, ['requirements-omitted'])
    assert.ok(leftOut(entry), said(entry))
  }

  // Cut and built without a graph: both flags, whichever band the answers decide.
  for (const unconfirmedCount of [0, 1]) {
    const both = fixture('living-omitted')
    both.living.partial = fixture('living-partial').living.partial
    both.handoff.requirementsUnconfirmed = unconfirmedCount
    const entry = signalOf(assessMergeConfidence(both), 'conformance.living')
    assert.equal(entry.band, unconfirmedCount ? 'amber' : 'green')
    assert.deepEqual(entry.flags, ['no-graph', 'requirements-omitted'])
  }
})

test('a list the bound cut to nothing is green with requirements-omitted, stating none asked and how many were left out', () => {
  const input = fixture('living-cut-to-nothing')
  assert.equal(input.living.requirementsRequired, 0)
  const left = input.living.omitted.length
  assert.ok(left > 0, 'precondition: requirements were left out')
  const entry = livingOf('living-cut-to-nothing')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, ['requirements-omitted'])
  assert.ok(entry.evidence.some(line => line.includes(`0 requirement(s) asked`) && line.includes(`${left} left out`)), entry.evidence.join('\n'))
  for (const o of input.living.omitted) assert.ok(said(entry).includes(o.heading), o.heading)

  const cut = assessMergeConfidence(input)
  const plain = assessMergeConfidence(fixture('all-observable-green'))
  assert.equal(cut.verdict, 'MERGE', 'a flag does not move the band')
  assert.ok(cut.score < plain.score, `${cut.score} is not below ${plain.score}`)
  // An empty list with nothing left out is still green with no flag.
  assert.deepEqual(livingOf('living-empty').flags, [])
})

test('a list with entries and no handoff is unobserved saying the requirements have no answers; no list is unobserved saying not gathered', () => {
  const noHandoff = livingOf('living-no-handoff')
  assert.equal(noHandoff.band, 'unobserved')
  assert.equal(noHandoff.kind, 'evidence')
  assert.match(noHandoff.reason, /no answers/)
  const notGathered = livingOf('living-not-gathered')
  assert.equal(notGathered.band, 'unobserved')
  assert.match(notGathered.reason, /not gathered/)
  assert.doesNotMatch(notGathered.reason, /no answers/)
})

// --- spec coverage (spec: review/merge-confidence; design D8) -------------------------
//
// The input carries `specCoverage` — { added: [{ path, namedBy }], lost: [{ path,
// spec }], legacy: [path], repo: { named, total } } — computed from spec text,
// so no fixture here has a graph and none needs one.

const coverageOf = name => signalOf(assessMergeConfidence(fixture(name)), 'spec.coverage')

test('an added source file its own delta spec names is green with no flag, and a test file is not among the files judged', () => {
  const input = fixture('all-observable-green')
  const entry = signalOf(assessMergeConfidence(input), 'spec.coverage')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, [])
  assert.ok(said(entry).includes('src/widgets/catalogue.ts'), said(entry))
  assert.match(said(entry), /delta/)
  assert.ok(!said(entry).includes('test/widgets/catalogue.test.ts'), 'a test file is judged')
  assert.ok(input.changedPaths.includes('test/widgets/catalogue.test.ts'), 'precondition: the test file is in the diff')
})

test('an added source file a living spec names is green too', () => {
  const input = fixture('all-observable-green')
  input.specCoverage.added = [{ path: 'src/widgets/catalogue.ts', namedBy: 'living' }]
  const entry = signalOf(assessMergeConfidence(input), 'spec.coverage')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, [])
  assert.match(said(entry), /living/)
})

test('an added source file no spec names is amber, needs a fix, names the file, and holds the verdict at HUMAN', () => {
  const input = fixture('spec-coverage-unnamed-added')
  const entry = coverageOf('spec-coverage-unnamed-added')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'finding')
  assert.ok(said(entry).includes('lib/orphan.mjs'), said(entry))
  const result = assessMergeConfidence(input)
  assert.equal(result.verdict, 'HUMAN')
  assert.ok(result.driving.some(d => d.id === 'spec.coverage' && d.kind === 'finding'))
})

test('a kept file that lost the only spec naming it is amber, needs a fix, and names the file and the spec', () => {
  const input = fixture('spec-coverage-lost')
  const [lost] = input.specCoverage.lost
  const entry = coverageOf('spec-coverage-lost')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'finding')
  assert.ok(said(entry).includes(lost.path), said(entry))
  assert.ok(said(entry).includes(lost.spec), said(entry))
  assert.equal(assessMergeConfidence(input).verdict, 'HUMAN')
})

test('an edited file nothing names is a flag, never a band: green, the count and the repository’s figure in the evidence, a lower score', () => {
  const input = fixture('spec-coverage-legacy')
  const entry = coverageOf('spec-coverage-legacy')
  assert.equal(entry.band, 'green')
  assert.equal(entry.kind, null)
  assert.deepEqual(entry.flags, ['legacy-unspecced'])
  assert.ok(said(entry).includes(`${input.specCoverage.repo.named} of ${input.specCoverage.repo.total}`), said(entry))
  assert.match(said(entry), /\b1\b/, 'the evidence states the one edited file')
  assert.ok(said(entry).includes('lib/old.mjs'), said(entry))

  const flagged = assessMergeConfidence(input)
  const plain = assessMergeConfidence(fixture('all-observable-green'))
  assert.equal(flagged.verdict, 'MERGE')
  assert.ok(flagged.score < plain.score, `${flagged.score} is not below ${plain.score}`)
  assert.equal(flagged.counts.clean, plain.counts.clean - 1)
})

test('an unnamed added file outranks a legacy file: the band is amber and the legacy flag is still reported', () => {
  const input = fixture('spec-coverage-unnamed-added')
  input.specCoverage.legacy = ['lib/old.mjs']
  const entry = signalOf(assessMergeConfidence(input), 'spec.coverage')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'finding')
})

test('no base is unobserved saying so; a base with nothing to diff is unobserved with the diff’s reason', () => {
  const none = coverageOf('no-base')
  assert.equal(none.band, 'unobserved')
  assert.equal(none.kind, 'evidence')
  assert.match(none.reason, /no base|not given|--base/i)

  const input = fixture('all-observable-green')
  input.diff = { base: 'HEAD', paths: [], nothingToDiff: '--base HEAD is HEAD or a descendant of it' }
  delete input.specCoverage
  const empty = signalOf(assessMergeConfidence(input), 'spec.coverage')
  assert.equal(empty.band, 'unobserved')
  assert.match(empty.reason, /descendant/)
})

test('the signal does not read the graph: a repository with none reads the same band, with no no-graph flag', () => {
  const input = fixture('drift-no-graph')
  assert.equal(input.drift.stale.skipped, true, 'precondition: the fixture has no usable graph')
  const entry = signalOf(assessMergeConfidence(input), 'spec.coverage')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, [])
})

// --- diff shape, ledger, drift, run --------------------------------------------------

test('the diff shape is green at both caps, amber one past either, and names the cap it applied', () => {
  const at = fixture('all-observable-green')
  at.diff = { changedLines: MERGE_BANDS.maxChangedLinesForMerge, changedFiles: MERGE_BANDS.maxChangedFilesForMerge }
  assert.equal(signalOf(assessMergeConfidence(at), 'diff.shape').band, 'green')

  const lines = fixture('all-observable-green')
  lines.diff = { changedLines: MERGE_BANDS.maxChangedLinesForMerge + 1, changedFiles: 1 }
  const overLines = signalOf(assessMergeConfidence(lines), 'diff.shape')
  assert.equal(overLines.band, 'amber')
  assert.ok(overLines.reason.includes('MERGE_BANDS.maxChangedLinesForMerge'), overLines.reason)

  const files = fixture('all-observable-green')
  files.diff = { changedLines: 1, changedFiles: MERGE_BANDS.maxChangedFilesForMerge + 1 }
  const overFiles = signalOf(assessMergeConfidence(files), 'diff.shape')
  assert.equal(overFiles.band, 'amber')
  assert.ok(overFiles.reason.includes('MERGE_BANDS.maxChangedFilesForMerge'), overFiles.reason)
})

test('no base to diff against is unobserved, saying so', () => {
  assert.match(signalOf(assessMergeConfidence(fixture('no-base')), 'diff.shape').reason, /no base/i)
})

test('a base with nothing to diff is unobserved with its reason, never an empty diff read as small', () => {
  const input = fixture('all-observable-green')
  input.diff = { base: 'HEAD', paths: [], nothingToDiff: '--base HEAD is HEAD or a descendant of it' }
  const entry = signalOf(assessMergeConfidence(input), 'diff.shape')
  assert.equal(entry.band, 'unobserved')
  assert.match(entry.reason, /descendant/)
})

// --- the dependency signal (spec: review/merge-confidence, the five dependency requirements) ---

const depEntry = (name, spec, over = {}) => ({ name, spec, exact: true, local: false, indirect: false, ...over })
const depFacts = (manifests, overBound = null) => ({ base: 'origin/main', manifests, overBound })
const depRead = (path, format, added) => ({ path, format, state: 'read', added })

/** The all-green input with the given paths added to its changed paths, and its dependency fact and design set. */
function dependencyInput({ paths = [], dependencies, design } = {}) {
  const input = fixture('all-observable-green')
  input.changedPaths.push(...paths)
  if (dependencies === undefined) delete input.dependencies
  else input.dependencies = dependencies
  if (design === null) delete input.artifacts['design.md']
  else if (design !== undefined) input.artifacts['design.md'] = design
  return input
}

/** One expectation: the input, the band, the kind, the flags, the text the reading must hold and the text it must not. */
const DEPENDENCY_CASES = [
  // The ten fixtures.
  {
    name: 'fixture: an added name declared at its exact version',
    input: () => fixture('dependencies-declared-exact'),
    band: 'green', kind: null, flags: [],
    holds: [/package\.json/, /zod/, /3\.23\.8/]
  },
  {
    name: 'fixture: an added name the design does not declare',
    input: () => fixture('dependencies-undeclared'),
    band: 'amber', kind: 'person', flags: [],
    holds: [/package\.json/, /zod/]
  },
  {
    name: 'fixture: a version range is not one exact version, even when the design names the package',
    input: () => fixture('dependencies-range'),
    band: 'amber', kind: 'person', flags: [],
    holds: [/left-pad/, /\^1\.3\.0/, /exact/]
  },
  {
    name: 'fixture: a name declared at another version names both versions',
    input: () => fixture('dependencies-other-version'),
    band: 'amber', kind: 'person', flags: [],
    holds: [/example\.com\/lib/, /1\.4\.0/, /1\.2\.0/]
  },
  {
    name: 'fixture: a format named and not read is amber and does not say nothing was added',
    input: () => fixture('dependencies-unread-format'),
    band: 'amber', kind: 'person', flags: [],
    holds: [/Cargo\.toml/, /not read/i],
    absent: [/no name was added/i]
  },
  {
    name: 'fixture: a manifest that did not parse is named',
    input: () => fixture('dependencies-unparsed'),
    band: 'amber', kind: 'person', flags: [],
    holds: [/package\.json/, /pars/i]
  },
  {
    name: 'fixture: a lockfile alone is green with the lockfile-only flag and names the lockfile',
    input: () => fixture('dependencies-lockfile-only'),
    band: 'green', kind: null, flags: ['lockfile-only'],
    holds: [/package-lock\.json/]
  },
  {
    name: 'fixture: names added and no design.md to compare is unobserved, naming the file and the name',
    input: () => fixture('dependencies-no-design'),
    band: 'unobserved', kind: 'evidence', flags: [],
    holds: [/design\.md/, /zod/]
  },
  {
    name: 'fixture: a manifest changed and its contents were not gathered is unobserved',
    input: () => fixture('dependencies-not-gathered'),
    band: 'unobserved', kind: 'evidence', flags: [],
    holds: [/not gathered/i]
  },
  {
    name: 'fixture: a local and an indirect name need no declaration and are listed as such',
    input: () => fixture('dependencies-local-and-indirect'),
    band: 'green', kind: null, flags: [],
    holds: [/no added name needs a declaration/i, /@app\/shared[^\n]*local|local[^\n]*@app\/shared/i, /example\.com\/transitive[^\n]*indirect|indirect[^\n]*example\.com\/transitive/i]
  },
  // The cases with no fixture, each built here.
  {
    name: 'a manifest over the read bound is amber, naming the file and the bound by its published name',
    input: () =>
      dependencyInput({
        paths: ['package.json'],
        dependencies: depFacts([{ path: 'package.json', format: 'npm', state: 'too-large', added: [] }])
      }),
    band: 'amber', kind: 'person', flags: [],
    holds: [/package\.json/, /maxManifestBytes/]
  },
  {
    name: 'more manifests than the bound is amber, naming how many were touched and the bound by its published name',
    input: () =>
      dependencyInput({
        paths: Array.from({ length: 61 }, (_, i) => `pkg${i}/package.json`),
        dependencies: depFacts([], 61)
      }),
    band: 'amber', kind: 'person', flags: [],
    holds: [/61/, /maxManifestsRead/]
  },
  {
    name: 'a vendored manifest is green, is not read and is counted in the evidence',
    input: () => dependencyInput({ paths: ['vendor/github.com/x/y/go.mod'], dependencies: depFacts([]) }),
    band: 'green', kind: null, flags: [],
    holds: [/vendored/i, /\b(1|one)\b/i]
  },
  {
    name: 'a changed version of a name the base already holds is green and says no name was added',
    input: () => dependencyInput({ paths: ['package.json'], dependencies: depFacts([depRead('package.json', 'npm', [])]) }),
    band: 'green', kind: null, flags: [],
    holds: [/no name was added/i]
  },
  {
    name: 'a lockfile beside its manifest carries no flag when the added name is declared',
    input: () =>
      dependencyInput({
        paths: ['package.json', 'package-lock.json'],
        dependencies: depFacts([depRead('package.json', 'npm', [depEntry('zod', '3.23.8')])]),
        design: '## Decisions\n\n| zod | 3.23.8 | validation |\n'
      }),
    band: 'green', kind: null, flags: [],
    holds: [/zod/]
  },
  {
    name: 'an input with a diff, no dependency fact and no manifest path is green and does not say a fact was not gathered',
    input: () => dependencyInput({ dependencies: undefined }),
    band: 'green', kind: null, flags: [],
    holds: [/none of the dependency manifests or lockfiles/i],
    absent: [/not gathered/i]
  },
  {
    name: 'a range with no design to compare is amber, because no design can declare a range exact',
    input: () =>
      dependencyInput({
        paths: ['package.json'],
        dependencies: depFacts([depRead('package.json', 'npm', [depEntry('left-pad', '^1.3.0', { exact: false })])]),
        design: null
      }),
    band: 'amber', kind: 'person', flags: [],
    holds: [/left-pad/, /\^1\.3\.0/]
  },
  {
    name: 'a manifest among the changed paths that the dependency facts do not list is unobserved, naming it',
    input: () =>
      dependencyInput({
        paths: ['package.json', 'api/package.json'],
        dependencies: depFacts([depRead('package.json', 'npm', [])])
      }),
    band: 'unobserved', kind: 'evidence', flags: [],
    holds: [/api\/package\.json/]
  },
  {
    name: 'an unread format beside an undeclared name is amber and the evidence names both',
    input: () =>
      dependencyInput({
        paths: ['Cargo.toml', 'package.json'],
        dependencies: depFacts([depRead('package.json', 'npm', [depEntry('zod', '3.23.8')])])
      }),
    band: 'amber', kind: 'person', flags: [],
    holds: [/Cargo\.toml/, /zod/]
  },
  {
    name: 'no base is unobserved, and the reason names the --base input as not given',
    input: () => fixture('no-base'),
    band: 'unobserved', kind: 'evidence', flags: [],
    holds: [/--base/, /not given/]
  }
]

test('diff.dependencies: each state the ten fixtures hold, and each case built here, reads its band, kind, flags and evidence', () => {
  for (const c of DEPENDENCY_CASES) {
    const result = assessMergeConfidence(c.input())
    const entry = signalOf(result, 'diff.dependencies')
    assert.equal(entry.gating, true, `${c.name}: the signal gates`)
    assert.equal(entry.band, c.band, `${c.name}: band (${entry.reason})`)
    assert.equal(entry.kind, c.kind, `${c.name}: kind`)
    assert.deepEqual(entry.flags, c.flags, `${c.name}: flags`)
    const text = said(entry)
    for (const token of c.holds) assert.match(text, token, `${c.name}: the reading does not hold ${token}`)
    for (const token of c.absent || []) assert.doesNotMatch(text, token, `${c.name}: the reading holds ${token}`)
    if (c.band === 'amber') assert.notEqual(result.verdict, 'MERGE', `${c.name}: an amber signal leaves MERGE`)
  }
})

test('diff.dependencies: the signal sits directly after diff.shape and a fixture changes no other signal', () => {
  const ids = assessMergeConfidence(fixture('dependencies-undeclared')).signals.map(s => s.id)
  assert.equal(ids[ids.indexOf('diff.shape') + 1], 'diff.dependencies')
  for (const name of Object.keys(EXPECT).filter(n => n.startsWith('dependencies-'))) {
    const result = assessMergeConfidence(fixture(name))
    for (const id of GATING_IDS.filter(g => g !== 'diff.dependencies')) {
      assert.deepEqual(
        { band: signalOf(result, id).band, flags: signalOf(result, id).flags },
        { band: 'green', flags: [] },
        `${name}: ${id} moved off the baseline`
      )
    }
  }
})

// --- the test signal (spec: review/merge-confidence, the test-signal requirements) ---------------

const TEST_PATH_UNDER_TEST = 'test/widgets/catalogue.test.ts'
const SOURCE_PATH = 'src/widgets/catalogue.ts'

/** One test file's facts, as the gather's parser records them (design §3). */
const testFile = (path, over = {}) => ({
  path,
  from: null,
  state: 'modified',
  binary: false,
  added: 0,
  removed: 0,
  removedLines: [],
  markers: [],
  ext: path.slice(path.lastIndexOf('.')),
  markerTable: 'js',
  unread: null,
  ...over
})

const testFacts = (files, over = {}) => ({
  base: 'origin/main',
  files,
  listed: files.reduce((n, f) => n + f.removedLines.length, 0),
  unlisted: 0,
  overBound: null,
  read: true,
  ...over
})

/** The all-green input with the given changed paths, test facts (absent when undefined) and counts-as-source list. */
function testSignalInput({ paths, testDiff, sourcePaths } = {}) {
  const input = fixture('all-observable-green')
  input.changedPaths = paths
  if (testDiff === undefined) delete input.testDiff
  else input.testDiff = testDiff
  if (sourcePaths) input.reviewPolicy = { ...input.reviewPolicy, sourcePaths }
  return input
}

const testsEntry = input => signalOf(assessMergeConfidence(input), 'diff.tests')

// The fixture rule, restated: a `fixtures`, `__mocks__` or `__snapshots__` segment, or a `.snap` or
// `.snapshot` extension (design §3). The count check below must not read it from the module under test.
const FIXTURE_RULE = /(^|\/)(fixtures|__mocks__|__snapshots__)\/|\.(snap|snapshot)$/

/** The changed paths a test signal judges: the verdict's path rule says test, and the fixture rule does not match (design §4 step 2). */
const judgedTestPaths = input => {
  const sourcePaths = input.reviewPolicy?.sourcePaths || []
  return [...new Set((input.changedPaths || []).map(p => p.replace(/^(?:\.\/)+/, '')))].filter(
    p => readingClassOf(p, sourcePaths).class === 'test' && !FIXTURE_RULE.test(p)
  )
}

const TEST_CASES = [
  {
    name: 'a deleted test file',
    fixture: 'tests-deleted',
    band: 'amber', kind: 'person', flags: [],
    holds: [/test\/widgets\/catalogue\.test\.ts/, /deleted/i]
  },
  {
    name: 'a net loss of lines names the file with its removed and added counts',
    fixture: 'tests-net-loss',
    band: 'amber', kind: 'person', flags: [],
    holds: [/test\/widgets\/catalogue\.test\.ts/, /net loss/i, /\b6\b/, /\b2\b/]
  },
  {
    name: 'an added it.skip names the file, the marker and the added line',
    fixture: 'tests-marker-js',
    band: 'amber', kind: 'person', flags: [],
    holds: [/test\/widgets\/catalogue\.test\.ts/, /\.skip\(/, /it\.skip\('renders the list'/]
  },
  {
    name: 'an added pytest skip names the marker',
    fixture: 'tests-marker-py',
    band: 'amber', kind: 'person', flags: [],
    holds: [/tests\/test_catalogue\.py/, /@pytest\.mark\.skip/]
  },
  {
    name: 'an edited assertion is a flag on a green reading and lists the removed line with its file',
    fixture: 'tests-lines-removed',
    band: 'green', kind: null, flags: ['test-lines-removed'],
    holds: [/test\/widgets\/catalogue\.test\.ts: -\s*expect\(items\)\.toHaveLength\(3\)/]
  },
  {
    name: 'a new test file alone is green with no flag and is counted as added',
    fixture: 'tests-added-only',
    band: 'green', kind: null, flags: [],
    holds: [/added/i, /\b1\b/]
  },
  {
    name: 'a pure move reads green and nothing is read as removed',
    fixture: 'tests-moved',
    band: 'green', kind: null, flags: [],
    holds: [],
    absent: [/deleted/i, /net loss/i]
  },
  {
    name: 'a move out of the test class reads as deleted, naming both paths',
    fixture: 'tests-moved-out',
    band: 'amber', kind: 'person', flags: [],
    holds: [/test\/a\.test\.ts/, /deleted/i, /lib\/a-checks\.ts/]
  },
  {
    name: 'a fixture-only diff is green with no test facts, and its reason does not say a fact was not gathered',
    fixture: 'tests-fixture-only',
    band: 'green', kind: null, flags: [],
    holds: [/outside fixtures/i, /fixture/i],
    absent: [/not gathered/i, /could not be read/i]
  },
  {
    name: 'an extension the marker table does not hold raises skip-markers-unread and names the extension',
    fixture: 'tests-unread-extension',
    band: 'green', kind: null, flags: ['skip-markers-unread'],
    holds: [/\.rb/]
  },
  {
    name: 'a test diff over the byte bound is amber, naming the bound by its published name and the size',
    fixture: 'tests-over-bound',
    band: 'amber', kind: 'person', flags: [],
    holds: [/maxTestPatchBytes/, /2000000/]
  },
  {
    name: 'a test path with no test facts is unobserved, saying the test diff was not gathered and naming the path',
    fixture: 'tests-not-gathered',
    band: 'unobserved', kind: 'evidence', flags: [],
    holds: [/not gathered/i, /test\/widgets\/catalogue\.test\.ts/]
  },
  {
    name: 'test facts that are null are unobserved, saying the test diff could not be read and naming the path',
    fixture: 'tests-not-read',
    band: 'unobserved', kind: 'evidence', flags: [],
    holds: [/could not be read/i, /test\/widgets\/catalogue\.test\.ts/]
  },
  {
    name: 'no base is unobserved, and the reason names the --base input as not given',
    fixture: 'no-base',
    band: 'unobserved', kind: 'evidence', flags: [],
    holds: [/--base/, /not given/]
  }
]

test('test signal: each state the thirteen fixtures hold reads its band, kind, flags and evidence', () => {
  for (const c of TEST_CASES) {
    const result = assessMergeConfidence(fixture(c.fixture))
    const entry = signalOf(result, 'diff.tests')
    assert.equal(entry.gating, true, `${c.name}: the signal gates`)
    assert.equal(entry.band, c.band, `${c.name}: band (${entry.reason})`)
    assert.equal(entry.kind, c.kind, `${c.name}: kind`)
    assert.deepEqual(entry.flags, c.flags, `${c.name}: flags`)
    const text = said(entry)
    for (const token of c.holds) assert.match(text, token, `${c.name}: the reading does not hold ${token}`)
    for (const token of c.absent || []) assert.doesNotMatch(text, token, `${c.name}: the reading holds ${token}`)
    if (c.band === 'amber') assert.notEqual(result.verdict, 'MERGE', `${c.name}: an amber signal leaves MERGE`)
  }
})

test('test signal: a read stopped at the bound says the size is that or more, and stays amber for a person', () => {
  const input = fixture('tests-over-bound')
  const least = LIMITS.maxTestPatchBytes + 1
  input.testDiff = { ...input.testDiff, overBound: least, overBoundAtLeast: true }
  const result = assessMergeConfidence(input)
  const entry = signalOf(result, 'diff.tests')
  assert.equal(entry.band, 'amber', entry.reason)
  assert.equal(entry.kind, 'person')
  assert.match(entry.reason, /maxTestPatchBytes/)
  assert.ok(entry.reason.includes(`${least} bytes or more`), entry.reason)
  assert.match(entry.reason, /stopped at the bound/)
  assert.notEqual(result.verdict, 'MERGE')
  // A measured size is said as it was.
  assert.doesNotMatch(signalOf(assessMergeConfidence(fixture('tests-over-bound')), 'diff.tests').reason, /or more/)
})

test('test signal: the signal sits directly after diff.dependencies and a tests fixture changes no other signal', () => {
  const ids = assessMergeConfidence(fixture('tests-deleted')).signals.map(s => s.id)
  assert.equal(ids[ids.indexOf('diff.dependencies') + 1], 'diff.tests')
  for (const name of Object.keys(EXPECT).filter(n => n.startsWith('tests-'))) {
    const result = assessMergeConfidence(fixture(name))
    for (const id of GATING_IDS.filter(g => g !== 'diff.tests')) {
      assert.deepEqual(
        { band: signalOf(result, id).band, flags: signalOf(result, id).flags },
        { band: 'green', flags: [] },
        `${name}: ${id} moved off the baseline`
      )
    }
  }
})

test('test signal: every fixture whose changed paths hold a judged test path carries testDiff, and tests-fixture-only carries none', () => {
  const names = readdirSync(FIXTURES)
    .filter(f => f.endsWith('.json'))
    .map(f => f.replace(/\.json$/, ''))
  // `tests-not-gathered` names a judged path on purpose and carries no testDiff: it is the input
  // the "was not gathered" reading is pinned on, so the check leaves it out of both sides.
  const OMITS_ON_PURPOSE = ['tests-not-gathered']
  const owing = names.filter(name => !OMITS_ON_PURPOSE.includes(name) && judgedTestPaths(fixture(name)).length > 0)
  const carrying = names.filter(name => 'testDiff' in fixture(name))
  assert.ok(owing.length > 0, 'the count check found no fixture that names a judged test path')
  assert.deepEqual(carrying.sort(), owing.sort())
  assert.ok(judgedTestPaths(fixture('tests-not-gathered')).length > 0, 'tests-not-gathered names no judged test path')
  assert.ok(!('testDiff' in fixture('tests-not-gathered')), 'tests-not-gathered carries a testDiff')
  assert.ok(!('testDiff' in fixture('tests-fixture-only')), 'tests-fixture-only carries a testDiff')
  assert.deepEqual(judgedTestPaths(fixture('tests-fixture-only')), [], 'tests-fixture-only names a judged test path')
  // A fixture that carries testDiff lists each judged path it names, as the gather would.
  for (const name of owing) {
    const facts = fixture(name).testDiff
    if (facts === undefined || facts === null || facts.overBound !== null) continue
    const listed = new Set(facts.files.flatMap(f => [f.path, f.from].filter(Boolean)))
    for (const path of judgedTestPaths(fixture(name))) {
      assert.ok(listed.has(path), `${name}: testDiff does not list ${path}`)
    }
  }
})

test('test signal: the evidence lists removed lines up to LIMITS.maxRemovedTestLinesListed and counts the rest', () => {
  const bound = LIMITS.maxRemovedTestLinesListed
  assert.ok(Number.isInteger(bound) && bound > 0, 'LIMITS.maxRemovedTestLinesListed is a positive integer')
  const extra = 7
  const lines = Array.from({ length: bound }, (_, i) => `expect(row${i}).toBe(${i})`)
  const file = testFile(TEST_PATH_UNDER_TEST, { added: bound + extra, removed: bound + extra, removedLines: lines })
  const entry = testsEntry(
    testSignalInput({
      paths: [SOURCE_PATH, TEST_PATH_UNDER_TEST],
      testDiff: testFacts([file], { listed: bound, unlisted: extra })
    })
  )
  assert.equal(entry.band, 'green', entry.reason)
  assert.deepEqual(entry.flags, ['test-lines-removed'])
  const text = said(entry)
  const listed = text.split('\n').filter(line => line.includes(`${TEST_PATH_UNDER_TEST}: -`))
  assert.equal(listed.length, bound, 'the evidence lists exactly the bound')
  assert.match(text, new RegExp(`and ${extra} more removed line`))
})

test('test signal: a test path the base policy counts as source is not judged', () => {
  const server = 'test/support/server.ts'
  const entry = testsEntry(
    testSignalInput({
      paths: [SOURCE_PATH, server],
      sourcePaths: ['test/support/'],
      testDiff: testFacts([testFile(server, { removed: 5, removedLines: ['listen(0)'] })])
    })
  )
  assert.equal(entry.band, 'green', entry.reason)
  assert.deepEqual(entry.flags, [])
  assert.match(entry.reason, /no test file changed/i)
  assert.doesNotMatch(said(entry), /server\.ts: -|net loss/)
})

test('test signal: a deleted file git did not pair names the test files the diff added', () => {
  const entry = testsEntry(
    testSignalInput({
      paths: [SOURCE_PATH, 'test/a.test.ts', 'test/widgets/a.test.ts'],
      testDiff: testFacts([
        testFile('test/a.test.ts', { state: 'deleted', removed: 30 }),
        testFile('test/widgets/a.test.ts', { state: 'added', added: 30 })
      ])
    })
  )
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'person')
  const text = said(entry)
  assert.match(text, /test\/a\.test\.ts/)
  assert.match(text, /deleted/i)
  assert.match(text, /test\/widgets\/a\.test\.ts/, 'the evidence does not name the test file the diff added')
})

test('test signal: a judged path the facts do not list reads unobserved naming it, and an amber cause beats it', () => {
  const other = 'test/other.test.ts'
  const paths = [SOURCE_PATH, TEST_PATH_UNDER_TEST, other]
  const unlisted = testsEntry(
    testSignalInput({
      paths,
      testDiff: testFacts([testFile(TEST_PATH_UNDER_TEST, { added: 1, removed: 0 })])
    })
  )
  assert.equal(unlisted.band, 'unobserved', unlisted.reason)
  assert.equal(unlisted.kind, 'evidence')
  assert.match(said(unlisted), /test\/other\.test\.ts/)

  const beaten = testsEntry(
    testSignalInput({
      paths,
      testDiff: testFacts([testFile(TEST_PATH_UNDER_TEST, { state: 'deleted', removed: 9 })])
    })
  )
  assert.equal(beaten.band, 'amber', beaten.reason)
  assert.equal(beaten.kind, 'person')
  assert.match(said(beaten), /deleted/i)
})

test('test signal: a caller-given ./test path is the same file the facts list, and the evidence names no unlisted path', () => {
  const entry = testsEntry(
    testSignalInput({
      paths: [SOURCE_PATH, `./${TEST_PATH_UNDER_TEST}`],
      testDiff: testFacts([testFile(TEST_PATH_UNDER_TEST, { added: 1, removed: 0 })])
    })
  )
  assert.equal(entry.band, 'green', entry.reason)
  assert.deepEqual(entry.flags, [])
  assert.doesNotMatch(said(entry), /\.\/test\//, 'the ./ spelling reached the evidence')
})

test('test signal: a rename from a source path into a test path is green and counted as one added test file', () => {
  const entry = testsEntry(
    testSignalInput({
      paths: [SOURCE_PATH, 'lib/a-checks.ts', 'test/a.test.ts'],
      testDiff: testFacts([testFile('test/a.test.ts', { state: 'renamed', from: 'lib/a-checks.ts' })])
    })
  )
  assert.equal(entry.band, 'green', entry.reason)
  assert.deepEqual(entry.flags, [])
  assert.match(said(entry), /\b1\b[^\n]*added|added[^\n]*\b1\b/i)
})

test('test signal: a rename from a test path into a fixture directory is amber and names the old path as deleted', () => {
  const entry = testsEntry(
    testSignalInput({
      paths: [SOURCE_PATH, 'test/a.test.ts', 'test/fixtures/a.test.ts'],
      testDiff: testFacts([testFile('test/fixtures/a.test.ts', { state: 'renamed', from: 'test/a.test.ts' })])
    })
  )
  assert.equal(entry.band, 'amber', entry.reason)
  assert.equal(entry.kind, 'person')
  const text = said(entry)
  assert.match(text, /test\/a\.test\.ts/)
  assert.match(text, /deleted/i)
})

test('test signal: a snapshot file with lines removed and no other test file is green with no flag and one fixture counted', () => {
  const snapshot = 'test/__snapshots__/catalogue.test.ts.snap'
  // The gather's reading of a diff with no judged test path (design §2 step 3): nothing to compare, nothing read.
  const entry = testsEntry(
    testSignalInput({
      paths: [SOURCE_PATH, snapshot],
      testDiff: { base: 'origin/main', files: [], overBound: null, read: false }
    })
  )
  assert.equal(entry.band, 'green', entry.reason)
  assert.deepEqual(entry.flags, [])
  const text = said(entry)
  assert.match(text, /\b1\b[^\n]*fixture|fixture[^\n]*\b1\b/i)
  assert.doesNotMatch(text, /not gathered|could not be read/i)
})

test('test signal: fixture lines take no listing slot beside one replaced line of a test file', () => {
  const entry = testsEntry(
    testSignalInput({
      paths: [SOURCE_PATH, TEST_PATH_UNDER_TEST, 'test/fixtures/catalogue.json'],
      testDiff: testFacts([
        testFile(TEST_PATH_UNDER_TEST, { added: 1, removed: 1, removedLines: ['expect(total).toBe(2)'] })
      ])
    })
  )
  assert.equal(entry.band, 'green', entry.reason)
  assert.deepEqual(entry.flags, ['test-lines-removed'])
  const text = said(entry)
  const listed = text.split('\n').filter(line => /: -/.test(line))
  assert.equal(listed.length, 1, 'only the one removed test line is listed')
  assert.match(listed[0], /test\/widgets\/catalogue\.test\.ts: -\s*expect\(total\)\.toBe\(2\)/)
  assert.doesNotMatch(text, /fixtures\/catalogue\.json: -/)
  assert.match(text, /\b1\b[^\n]*fixture|fixture[^\n]*\b1\b/i)
})

test('test signal: each path and line in the evidence passes through the one-line rule', () => {
  const hostile = 'test/we`ird.test.ts'
  const line = 'expect(`x`)\u202e.toBe(1)'
  const edited = testsEntry(
    testSignalInput({
      paths: [SOURCE_PATH, hostile],
      testDiff: testFacts([testFile(hostile, { added: 1, removed: 1, removedLines: [line] })])
    })
  )
  assert.equal(edited.band, 'green', edited.reason)
  assert.deepEqual(edited.flags, ['test-lines-removed'])
  const editedText = said(edited)
  assert.doesNotMatch(editedText, /[`\u202e]/, 'a backtick or a bidi override reached the evidence')
  assert.match(editedText, /test\/weird\.test\.ts/)
  assert.match(editedText, /expect\(x\) \.toBe\(1\)/)

  const deleted = testsEntry(
    testSignalInput({
      paths: [SOURCE_PATH, hostile],
      testDiff: testFacts([testFile(hostile, { state: 'deleted', removed: 4, removedLines: [line] })])
    })
  )
  assert.equal(deleted.band, 'amber', deleted.reason)
  assert.doesNotMatch(said(deleted), /[`\u202e]/, 'a backtick or a bidi override reached the evidence of a deleted file')
})

test('a needs-human row is amber needing a person, carrying the row’s id and question', () => {
  const input = fixture('ledger-needs-human')
  const row = input.ledger.rows.find(r => r.class === 'needs_human')
  const entry = signalOf(assessMergeConfidence(input), 'decisions.open')
  assert.ok(said(entry).includes(row.id))
  assert.ok(said(entry).includes(row.question))
})

test('a missing ledger is amber, not unobserved, and says missing; an invalid row is amber too', () => {
  const missing = signalOf(assessMergeConfidence(fixture('ledger-missing')), 'decisions.open')
  assert.match(missing.reason, /missing/)

  const input = fixture('all-observable-green')
  input.ledger = { ...input.ledger, invalidCount: 1, invalid: 1, blocking: true }
  const invalid = signalOf(assessMergeConfidence(input), 'decisions.open')
  assert.equal(invalid.band, 'amber')
  assert.equal(invalid.kind, 'person')
})

test('a removed file a living spec cites is amber needing a fix, naming the spec and the file — and only this change’s', () => {
  const input = fixture('drift-broken-removed-file')
  const [mine, backlog] = input.drift.stale.broken
  const entry = signalOf(assessMergeConfidence(input), 'drift.stale')
  assert.ok(said(entry).includes(mine.spec))
  assert.ok(said(entry).includes(mine.file))
  assert.ok(!said(entry).includes(backlog.file), 'a broken citation elsewhere is the backlog, not this change')
})

test('another unarchived change on a shared capability is amber needing a person, naming the change and the capability', () => {
  const input = fixture('drift-unarchived-same-capability')
  const entry = signalOf(assessMergeConfidence(input), 'drift.stale')
  assert.ok(said(entry).includes('add-widget-search'))
  assert.ok(said(entry).includes('widgets/catalogue'))
})

test('with no change under assessment, every unarchived change counts', () => {
  const input = fixture('drift-unarchived-self')
  input.change = null
  assert.equal(signalOf(assessMergeConfidence(input), 'drift.stale').band, 'amber')
})

test('no graph is a flagged green carrying the reason the stale-citation check did not run', () => {
  const input = fixture('drift-no-graph')
  const entry = signalOf(assessMergeConfidence(input), 'drift.stale')
  assert.ok(said(entry).includes(input.drift.stale.reason))
})

test('a degraded run is amber, and no run record is unobserved with plan fidelity saying so', () => {
  for (const degradation of [
    { halted: true },
    { trajectoryComplete: false },
    { stageMarkerGaps: 1 },
    { rejectedReports: 1 },
    { permissionPrompts: 1 },
    { autoModeDenials: 1 }
  ]) {
    const input = fixture('all-observable-green')
    input.run = { ...input.run, ...degradation }
    assert.equal(signalOf(assessMergeConfidence(input), 'run.integrity').band, 'amber', JSON.stringify(degradation))
  }
  // A REVIEW.md that differs from the base ref is policy.humanPaths' question;
  // the run signal does not read it too (spec: review/merge-confidence, the
  // human-paths signal — a difference SHALL NOT move run integrity).
  const policy = fixture('all-observable-green')
  policy.run = { ...policy.run, policyDiffersFromBase: true }
  assert.equal(signalOf(assessMergeConfidence(policy), 'run.integrity').band, 'green')
  const edited = signalOf(assessMergeConfidence(fixture('policy-edited')), 'run.integrity')
  assert.equal(edited.band, 'green')
  assert.deepEqual(edited.flags, [])
  const input = fixture('all-observable-green')
  input.run = null
  const result = assessMergeConfidence(input)
  assert.equal(signalOf(result, 'run.integrity').band, 'unobserved')
  assert.match(signalOf(result, 'run.integrity').reason, /no run record/)
  assert.ok(signalOf(result, 'plan.fidelity').evidence.some(line => /no run record/.test(line)))
})

test('tasks left unticked hold the run at amber, need a person, and the reason states how many', () => {
  const input = fixture('run-tasks-unticked')
  assert.equal(input.run.leftoverTasks, 2)
  assert.equal(input.run.halted, false, 'precondition: no other degradation')
  assert.equal(input.run.trajectoryComplete, true)
  const entry = signalOf(assessMergeConfidence(input), 'run.integrity')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'person')
  assert.match(entry.reason, /2 tasks?/)
  assert.match(entry.reason, /unticked/)
  const result = assessMergeConfidence(input)
  assert.equal(result.verdict, 'HUMAN')
  assert.ok(result.driving.some(d => d.id === 'run.integrity' && d.kind === 'person'))
})

test('no task left unticked is not a degradation; a record that does not carry the count is unobserved, naming it', () => {
  const clean = fixture('all-observable-green')
  assert.equal(clean.run.leftoverTasks, 0)
  assert.equal(signalOf(assessMergeConfidence(clean), 'run.integrity').band, 'green')
  delete clean.run.leftoverTasks
  const entry = signalOf(assessMergeConfidence(clean), 'run.integrity')
  assert.equal(entry.band, 'unobserved')
  assert.equal(entry.kind, 'evidence')
  assert.ok(entry.reason.includes('leftoverTasks'), entry.reason)
})

// The seven observations a close records, by the keys the record uses for them
// (design D9). Two tests written apart assert the same strings.
const RUN_OBSERVATIONS = [
  'halted',
  'trajectoryComplete',
  'stageMarkerGaps',
  'rejectedReports',
  'permissionPrompts',
  'autoModeDenials',
  'leftoverTasks'
]

test('an empty run record is unobserved and names every observation it lacks; the verdict is not MERGE', () => {
  const input = fixture('run-record-empty')
  assert.deepEqual(input.run, {})
  const result = assessMergeConfidence(input)
  const entry = signalOf(result, 'run.integrity')
  assert.equal(entry.band, 'unobserved')
  for (const key of RUN_OBSERVATIONS) assert.ok(entry.reason.includes(key), `${entry.reason} does not name ${key}`)
  assert.notEqual(result.verdict, 'MERGE')
})

test('counts the host could not observe are unobserved, naming those two keys and no other', () => {
  const input = fixture('run-counts-unobserved')
  assert.equal(input.run.permissionPrompts, null)
  assert.equal(input.run.autoModeDenials, null)
  const entry = signalOf(assessMergeConfidence(input), 'run.integrity')
  assert.equal(entry.band, 'unobserved')
  const named = RUN_OBSERVATIONS.filter(key => entry.reason.includes(key))
  assert.deepEqual(named, ['permissionPrompts', 'autoModeDenials'], entry.reason)
})

test('a recorded degradation beside unobserved counts is still amber, needing a person, naming the unticked task', () => {
  const input = fixture('run-counts-unobserved-unticked')
  assert.equal(input.run.permissionPrompts, null)
  assert.equal(input.run.leftoverTasks, 1)
  const entry = signalOf(assessMergeConfidence(input), 'run.integrity')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'person')
  assert.match(entry.reason, /unticked/)
  // A halt beside nothing else at all is a degradation too, not a missing record.
  const halted = fixture('all-observable-green')
  halted.run = { halted: true }
  assert.equal(signalOf(assessMergeConfidence(halted), 'run.integrity').band, 'amber')
})

test('every observation, absent or null on its own, moves a clean record to unobserved', () => {
  for (const key of RUN_OBSERVATIONS) {
    for (const strip of ['absent', 'null']) {
      const input = fixture('all-observable-green')
      if (strip === 'absent') delete input.run[key]
      else input.run[key] = null
      const entry = signalOf(assessMergeConfidence(input), 'run.integrity')
      assert.equal(entry.band, 'unobserved', `${key} ${strip}: ${entry.reason}`)
      assert.deepEqual(RUN_OBSERVATIONS.filter(k => entry.reason.includes(k)), [key], `${key} ${strip}: ${entry.reason}`)
    }
  }
})

// --- the human-paths signal (spec: review/merge-confidence) -----------------------
//
// The list is read from the base, so the input carries `reviewPolicy`:
// { ref, humanPaths, problems, differsFromBase }. Each fixture is the green
// input with one policy state; the EXPECT table above pins that nothing but
// policy.humanPaths moved.

const withPolicy = (reviewPolicy, extra = {}) => {
  const input = fixture('all-observable-green')
  input.reviewPolicy = { ref: 'origin/main', humanPaths: [], problems: [], differsFromBase: false, ...reviewPolicy }
  return Object.assign(input, extra)
}
const humanPaths = input => signalOf(assessMergeConfidence(input), 'policy.humanPaths')

test('no listed path touched and an unchanged policy is green with no flag, naming the reference the list came from', () => {
  const input = fixture('all-observable-green')
  assert.deepEqual(input.reviewPolicy.humanPaths, ['lib/release'], 'the green input lists a path none of its changes touch')
  assert.ok(!input.changedPaths.some(p => p.startsWith('lib/release')))
  const entry = humanPaths(input)
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, [])
  assert.equal(entry.kind, null)
  assert.ok(said(entry).includes(input.reviewPolicy.ref), `the evidence does not name ${input.reviewPolicy.ref}: ${said(entry)}`)
})

test('a touched listed path is amber, needs a person, and names the changed path and the path it falls under', () => {
  const entry = humanPaths(fixture('policy-listed-path-touched'))
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'person')
  assert.ok(said(entry).includes('lib/release/publish.mjs'), said(entry))
  assert.ok(said(entry).includes('lib/release/'), 'the listed path is not named')
  const result = assessMergeConfidence(fixture('policy-listed-path-touched'))
  assert.equal(result.verdict, 'HUMAN')
  assert.ok(result.driving.some(d => d.id === 'policy.humanPaths' && d.kind === 'person'))
})

test('a policy edited in the working tree is amber naming REVIEW.md, and the listed path the base still holds', () => {
  const input = fixture('policy-edited')
  const entry = humanPaths(input)
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'person')
  assert.ok(said(entry).includes('REVIEW.md'), said(entry))
  assert.ok(said(entry).includes('lib/release/publish.mjs'), said(entry))
  assert.ok(said(entry).includes('lib/release'), said(entry))
})

test('an edited policy alone is amber even when no listed path is touched', () => {
  const entry = humanPaths(withPolicy({ humanPaths: ['lib/release'], differsFromBase: true }))
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'person')
  assert.ok(said(entry).includes('REVIEW.md'), said(entry))
})

test('an unreadable always-human-review section is amber, naming the problem', () => {
  const input = fixture('policy-unreadable')
  const entry = humanPaths(input)
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'person')
  assert.ok(said(entry).includes(input.reviewPolicy.problems[0]), said(entry))
})

test('listed paths match on the canonical form: ./lib/release matches lib/release/a.mjs and not lib/releasex/a.mjs', () => {
  const hit = humanPaths(withPolicy({ humanPaths: ['./lib/release'] }, { changedPaths: ['lib/release/a.mjs'] }))
  assert.equal(hit.band, 'amber')
  assert.equal(hit.kind, 'person')
  assert.ok(said(hit).includes('lib/release/a.mjs'), said(hit))
  for (const prefix of ['./lib/release', 'lib/release/', 'lib/release']) {
    const miss = humanPaths(withPolicy({ humanPaths: [prefix] }, { changedPaths: ['lib/releasex/a.mjs'] }))
    assert.equal(miss.band, 'green', `${prefix} matched lib/releasex/a.mjs`)
  }
  // The boundary is a path segment, and the changed path may be spelled the long way too.
  const spelled = humanPaths(withPolicy({ humanPaths: ['lib/release'] }, { changedPaths: ['./lib/release/a.mjs'] }))
  assert.equal(spelled.band, 'amber')
})

test('a base with no REVIEW.md is green; no reviewPolicy at all is unobserved, saying no base was given', () => {
  const absent = humanPaths(withPolicy({ humanPaths: [], problems: [], differsFromBase: false }))
  assert.equal(absent.band, 'green')
  assert.deepEqual(absent.flags, [])

  const input = fixture('all-observable-green')
  input.reviewPolicy = null
  const none = humanPaths(input)
  assert.equal(none.band, 'unobserved')
  assert.equal(none.kind, 'evidence')
  assert.match(none.reason, /--base/)
  assert.match(none.reason, /no base|not given/i)
  assert.equal(signalOf(assessMergeConfidence(fixture('no-base')), 'policy.humanPaths').band, 'unobserved')
})

test('every reason the human-paths signal holds is listed in one amber entry, never one per reason', () => {
  const input = withPolicy(
    {
      humanPaths: ['lib/release', 'docs/policy'],
      problems: ['## Always Human Review: a section it could not read'],
      differsFromBase: true
    },
    { changedPaths: ['lib/release/publish.mjs', 'docs/policy/a.md', 'src/widgets/catalogue.ts'] }
  )
  const result = assessMergeConfidence(input)
  assert.equal(result.signals.filter(s => s.id === 'policy.humanPaths').length, 1)
  const entry = signalOf(result, 'policy.humanPaths')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'person')
  for (const needle of ['lib/release/publish.mjs', 'docs/policy/a.md', 'REVIEW.md', 'a section it could not read']) {
    assert.ok(said(entry).includes(needle), `the evidence omits ${needle}: ${said(entry)}`)
  }
  assert.ok(!said(entry).includes('src/widgets/catalogue.ts'), 'an unlisted path is named')
})

test('a REVIEW.md difference moves only the human-paths signal: run integrity reads the run, not the policy', () => {
  const clean = assessMergeConfidence(withPolicy({ humanPaths: [], differsFromBase: false }))
  const edited = assessMergeConfidence(withPolicy({ humanPaths: [], differsFromBase: true }))
  for (const entry of edited.signals) {
    if (entry.id === 'policy.humanPaths') continue
    const before = signalOf(clean, entry.id)
    assert.equal(entry.band, before.band, `${entry.id} moved with the policy edit`)
    assert.deepEqual(entry.flags, before.flags, `${entry.id} flags moved with the policy edit`)
  }
  assert.equal(signalOf(edited, 'policy.humanPaths').band, 'amber')
})

// --- the domain-skipped flag (spec: review/merge-confidence, the review signals) ----

test('a skipped domain review is a flag on a green ran signal, and scores below the same review without the skip', () => {
  const skipped = assessMergeConfidence(fixture('review-domain-skipped'))
  const entry = signalOf(skipped, 'review.ran')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, ['domain-skipped'])
  assert.ok(FLAGS.includes('domain-skipped'))
  assert.match(said(entry), /domain/i, 'the skip is not reported beside the signal')

  const plain = assessMergeConfidence(fixture('all-observable-green'))
  assert.equal(skipped.verdict, plain.verdict)
  assert.equal(skipped.worstBand, plain.worstBand)
  assert.ok(skipped.score < plain.score, `${skipped.score} is not below ${plain.score}`)
  assert.equal(skipped.counts.clean, plain.counts.clean - 1)
})

test('a skipped domain review beside a dimension that could not run keeps the amber and the flag', () => {
  const input = fixture('review-domain-skipped')
  input.review.dimensions = { ...input.review.dimensions, ran: ['qa'], unavailable: ['typescript'] }
  const entry = signalOf(assessMergeConfidence(input), 'review.ran')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'evidence')
  assert.match(entry.reason, /typescript/)
  assert.deepEqual(entry.flags, ['domain-skipped'])
})

test('only a skipped domain dimension raises the flag: another skipped name, or an empty list, does not', () => {
  for (const skipped of [[], [{ name: 'security', reason: 'not selected' }]]) {
    const input = fixture('all-observable-green')
    input.review.dimensions = { ...input.review.dimensions, skipped }
    const entry = signalOf(assessMergeConfidence(input), 'review.ran')
    assert.equal(entry.band, 'green', JSON.stringify(skipped))
    assert.deepEqual(entry.flags, [], JSON.stringify(skipped))
  }
})

// --- the blast-radius-skipped flag (spec: review/merge-confidence, the review signals) ----

const BLAST_RADIUS_SKIP = Object.freeze({ name: 'blast-radius', reason: 'no graph at .claude/graph/graph.json — run /interlock:graph' })

/** The green input whose dimension record names `skipped` entries, every selected dimension still run. */
function withSkipped(...skipped) {
  const input = fixture('all-observable-green')
  input.review.dimensions = { ...input.review.dimensions, skipped: skipped.map(entry => ({ ...entry })) }
  return input
}

test('a skipped blast-radius review is a flag on a green ran signal, and scores below the same review without the skip', () => {
  assert.ok(FLAGS.includes('blast-radius-skipped'), 'FLAGS does not publish blast-radius-skipped')
  const skipped = assessMergeConfidence(withSkipped(BLAST_RADIUS_SKIP))
  const entry = signalOf(skipped, 'review.ran')
  assert.equal(entry.band, 'green', said(entry))
  assert.deepEqual(entry.flags, ['blast-radius-skipped'])
  assert.match(said(entry), /blast-radius/, 'the skip is not reported beside the signal')

  const plain = assessMergeConfidence(fixture('all-observable-green'))
  assert.equal(skipped.verdict, plain.verdict)
  assert.equal(skipped.worstBand, plain.worstBand)
  assert.ok(skipped.score < plain.score, `${skipped.score} is not below ${plain.score}`)
  assert.equal(skipped.counts.clean, plain.counts.clean - 1)
})

test('a review that skipped both domain and blast-radius is green on the ran signal and carries both flags', () => {
  const domain = fixture('review-domain-skipped').review.dimensions.skipped
  const both = assessMergeConfidence(withSkipped(...domain, BLAST_RADIUS_SKIP))
  const entry = signalOf(both, 'review.ran')
  assert.equal(entry.band, 'green', said(entry))
  assert.deepEqual([...entry.flags].sort(), ['blast-radius-skipped', 'domain-skipped'])
  assert.equal(both.verdict, assessMergeConfidence(fixture('all-observable-green')).verdict)
})

test('a skipped blast-radius review beside a dimension that could not run keeps the amber and the flag', () => {
  const input = withSkipped(BLAST_RADIUS_SKIP)
  input.review.dimensions = { ...input.review.dimensions, ran: ['qa'], unavailable: ['typescript'] }
  const entry = signalOf(assessMergeConfidence(input), 'review.ran')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'evidence')
  assert.match(entry.reason, /typescript/)
  assert.deepEqual(entry.flags, ['blast-radius-skipped'])
})

/** The dimension record review-code's skill tells the model to write, read from the skill itself. */
function skillDimensionRecord() {
  const skill = readFileSync(join(ROOT, 'skills', 'review-code', 'SKILL.md'), 'utf8')
  const fence = [...skill.matchAll(/```json\n([\s\S]*?)```/g)].map(m => m[1]).find(body => body.includes('"selected"'))
  assert.ok(fence, 'skills/review-code/SKILL.md carries no ```json fence naming "selected"')
  return JSON.parse(fence)
}

test('the dimension record review-code\'s skill prescribes reads green, its selected-and-skipped blast-radius accounted for', () => {
  const record = skillDimensionRecord()
  assert.ok(record.selected.includes('blast-radius') && !record.ran.includes('blast-radius'), 'the skill record no longer selects an unrun blast-radius')
  const input = fixture('all-observable-green')
  input.review.dimensions = record
  const entry = signalOf(assessMergeConfidence(input), 'review.ran')
  assert.equal(entry.band, 'green', said(entry))
  assert.deepEqual(entry.flags, ['blast-radius-skipped'])
  assert.match(said(entry), /blast-radius review skipped/)
})

test('a selected dimension recorded only as skipped, under a name other than domain or blast-radius, stays amber', () => {
  const input = fixture('all-observable-green')
  input.review.dimensions = {
    ...input.review.dimensions,
    selected: [...input.review.dimensions.selected, 'security'],
    skipped: [{ name: 'security', reason: 'ran out of time' }]
  }
  const entry = signalOf(assessMergeConfidence(input), 'review.ran')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'evidence')
  assert.match(entry.reason, /no record that they ran: security/)
  assert.deepEqual(entry.flags, [])
})

// --- the review depth on the ran signal (spec: review/merge-confidence) -----------

test('the ran signal names the depth in its evidence when the record carries one, and the band and flags do not move', () => {
  const withDepth = depth => {
    const input = fixture('all-observable-green')
    const { depth: _dropped, ...rest } = input.review.dimensions
    input.review.dimensions = depth === undefined ? rest : { ...rest, depth }
    return assessMergeConfidence(input)
  }
  const lean = withDepth('lean')
  const strict = withDepth('strict')
  const none = withDepth(undefined)
  const leanEntry = signalOf(lean, 'review.ran')
  const strictEntry = signalOf(strict, 'review.ran')
  const noneEntry = signalOf(none, 'review.ran')
  assert.ok(leanEntry.evidence.includes('depth: lean'), JSON.stringify(leanEntry.evidence))
  assert.ok(strictEntry.evidence.includes('depth: strict'), JSON.stringify(strictEntry.evidence))
  assert.ok(!noneEntry.evidence.some(line => line.startsWith('depth')), `a record with no depth names one: ${JSON.stringify(noneEntry.evidence)}`)
  // Evidence only: no depth is a lapse, and none is a better review than another.
  for (const entry of [leanEntry, strictEntry]) {
    assert.equal(entry.band, noneEntry.band)
    assert.deepEqual(entry.flags, noneEntry.flags)
    assert.equal(entry.kind, noneEntry.kind)
    assert.equal(entry.reason, noneEntry.reason)
  }
  assert.equal(lean.verdict, none.verdict)
  assert.equal(lean.worstBand, none.worstBand)
  assert.equal(lean.score, none.score)
  assert.equal(strict.score, none.score)
})

// --- the input contract -------------------------------------------------------------

test('every signal reading only a caller-supplied input is unobserved, saying the input was not given', () => {
  const result = assessMergeConfidence({
    change: null,
    changedPaths: ['src/widgets/catalogue.ts'],
    headSha: null,
    artifacts: {},
    review: null,
    verify: null,
    checklist: null,
    handoff: null,
    pipeline: null,
    coverage: null,
    diff: null,
    ledger: null,
    drift: null,
    run: null
  })
  const notGiven = {
    'review.blockers': /--review/,
    'review.warnings': /--review/,
    'review.adversarial': /--review/,
    'verify.suite': /--verify/,
    'verify.e2e': /--verify/,
    'verify.coverage': /--coverage/,
    'ci.pipeline': /--pipeline/,
    'diff.shape': /--base/
  }
  for (const [id, flag] of Object.entries(notGiven)) {
    const entry = signalOf(result, id)
    assert.equal(entry.band, 'unobserved', id)
    assert.match(entry.reason, flag, `${id}: ${entry.reason}`)
    assert.match(entry.reason, /not given/, `${id}: ${entry.reason}`)
  }
  // The human-paths signal reads a fact the CLI gathers from the base, so with
  // no base reference it is unobserved and says why.
  const policy = signalOf(result, 'policy.humanPaths')
  assert.equal(policy.band, 'unobserved')
  assert.match(policy.reason, /--base/)
  assert.match(policy.reason, /no base|not given/i)
  // So does the spec-coverage signal; the living list is a fact the CLI gathers,
  // and an input that carries none says it was not gathered.
  const coverage = signalOf(result, 'spec.coverage')
  assert.equal(coverage.band, 'unobserved')
  assert.match(coverage.reason, /no base|not given|--base/i)
  const living = signalOf(result, 'conformance.living')
  assert.equal(living.band, 'unobserved')
  assert.match(living.reason, /not gathered/)
  assert.match(signalOf(result, 'run.integrity').reason, /no run record/)
  assert.equal(result.verdict, 'HUMAN')
})

test('assessing never mutates its input', () => {
  for (const name of [
    'all-observable-green',
    'drift-broken-removed-file',
    'conformance-short-denominator',
    'policy-edited',
    'review-domain-skipped',
    'living-omitted',
    'spec-coverage-lost'
  ]) {
    const input = fixture(name)
    const before = JSON.stringify(input)
    assessMergeConfidence(input)
    assert.equal(JSON.stringify(input), before, name)
  }
})

// --- the printed form ----------------------------------------------------------------

test('formatMergeConfidence prints the verdict, the score with its range and clean count, driving by kind, flags, every signal in order', () => {
  const input = fixture('verify-skipped-no-profile')
  input.drift = fixture('drift-unarchived-same-capability').drift
  const result = assessMergeConfidence(input)
  const text = formatMergeConfidence(result)
  assert.match(text, new RegExp(`\\b${result.verdict}\\b`))
  assert.ok(text.includes(String(result.score)))
  assert.ok(text.includes(`${result.range.floor}`) && text.includes(`${result.range.ceiling}`))
  assert.ok(text.includes(`${result.counts.clean} of ${result.counts.gating}`))
  for (const heading of ['needs a person', 'needs more evidence']) assert.ok(text.includes(heading), heading)
  assert.ok(text.includes('no-e2e'))
  let last = -1
  for (const id of SPEC_ORDER) {
    const at = text.indexOf(id, last + 1)
    assert.ok(at > last, `${id} is missing or out of registry order`)
    last = at
  }
})

test('mergeConfidenceHeadline is the first line formatMergeConfidence prints, in the published form', () => {
  for (const name of ['all-observable-green', 'review-with-blocker', 'no-review', 'living-omitted', 'new-inputs-not-gathered']) {
    const result = assessMergeConfidence(fixture(name))
    const headline = mergeConfidenceHeadline(result)
    assert.equal(typeof headline, 'string')
    assert.equal(headline, formatMergeConfidence(result).split('\n')[0], name)
    assert.ok(!headline.includes('\n'), `${name}: the headline spans lines`)
    assert.equal(
      headline,
      `MERGE CONFIDENCE ${result.verdict} — score ${result.score} (${result.range.band} range ${result.range.floor}–${result.range.ceiling}; ` +
        `${result.counts.clean} of ${result.counts.gating} gating signals clean)`,
      name
    )
  }
})

// --- the labels (design D14) ----------------------------------------------------------

const HEX_COLOR = /^[0-9a-f]{6}$/i
const VERDICTS = ['MERGE', 'HUMAN', 'BLOCK']

test('MERGE_LABELS is frozen: one named, coloured, described label per verdict, a score prefix and the score label’s look', () => {
  assert.ok(Object.isFrozen(MERGE_LABELS))
  assert.ok(Object.isFrozen(MERGE_LABELS.verdicts))
  assert.ok(Object.isFrozen(MERGE_LABELS.score))
  assert.deepEqual(Object.keys(MERGE_LABELS).sort(), ['score', 'scorePrefix', 'verdicts'])
  assert.deepEqual(Object.keys(MERGE_LABELS.verdicts).sort(), [...VERDICTS].sort())
  for (const verdict of VERDICTS) {
    const label = MERGE_LABELS.verdicts[verdict]
    assert.ok(Object.isFrozen(label), `${verdict} label is not frozen`)
    assert.deepEqual(Object.keys(label).sort(), ['color', 'description', 'name'])
    assert.equal(typeof label.name, 'string')
    assert.match(label.color, HEX_COLOR, `${verdict} color`)
    assert.ok(typeof label.description === 'string' && label.description.length > 0)
  }
  assert.deepEqual(
    VERDICTS.map(v => MERGE_LABELS.verdicts[v].name),
    ['interlock/merge', 'interlock/human-review', 'interlock/blocked']
  )
  assert.equal(MERGE_LABELS.scorePrefix, 'interlock/score-')
  assert.deepEqual(Object.keys(MERGE_LABELS.score).sort(), ['color', 'description'])
  assert.match(MERGE_LABELS.score.color, HEX_COLOR)
  assert.ok(typeof MERGE_LABELS.score.description === 'string' && MERGE_LABELS.score.description.length > 0)
})

test('an assessment carries the labels for its verdict and score, read from the one list', () => {
  for (const name of ['all-observable-green', 'no-review', 'review-with-blocker']) {
    const result = assessMergeConfidence(fixture(name))
    const { labels } = result
    assert.deepEqual(Object.keys(labels).sort(), ['score', 'scorePrefix', 'verdict', 'verdictNames'], name)
    assert.deepEqual(labels.verdict, { ...MERGE_LABELS.verdicts[result.verdict] }, name)
    assert.equal(labels.verdict.name, MERGE_LABELS.verdicts[result.verdict].name)
    assert.deepEqual(Object.keys(labels.score).sort(), ['color', 'description', 'name'])
    assert.equal(labels.score.name, MERGE_LABELS.scorePrefix + String(result.score), name)
    assert.equal(labels.score.color, MERGE_LABELS.score.color)
    assert.equal(labels.score.description, MERGE_LABELS.score.description)
    assert.deepEqual(labels.verdictNames, VERDICTS.map(v => MERGE_LABELS.verdicts[v].name))
    assert.equal(labels.scorePrefix, MERGE_LABELS.scorePrefix)
  }
  // combineSignals is where the verdict and score are made, so it carries them too.
  const combined = combineSignals([sig('green'), sig('amber', { kind: 'person' })])
  assert.equal(combined.labels.verdict.name, MERGE_LABELS.verdicts.HUMAN.name)
})

test('the score label is the prefix and the decimal digits of the score, with no padding', () => {
  const unpadded = /-(0|[1-9]\d*)$/
  const three = assessMergeConfidence(fixture('all-observable-green'))
  const fewer = assessMergeConfidence(fixture('review-with-blocker'))
  assert.equal(String(three.score).length, 3, 'precondition: a three-digit score')
  assert.ok(String(fewer.score).length < 3, 'precondition: a score of fewer digits')
  for (const result of [three, fewer]) {
    assert.equal(result.labels.score.name, MERGE_LABELS.scorePrefix + String(result.score))
    assert.match(result.labels.score.name, unpadded)
  }
  // The floor of the red range, whatever the bands are.
  const zero = combineSignals([sig('red', { kind: 'finding' })], { bands: { ...MERGE_BANDS, ceiling: { green: 9, amber: 5, red: 0 } } })
  assert.equal(zero.labels.score.name, MERGE_LABELS.scorePrefix + String(zero.score))
  assert.match(zero.labels.score.name, unpadded)
})

test('formatMergeConfidence prints the two label names on one labels: line', () => {
  const result = assessMergeConfidence(fixture('no-review'))
  const lines = formatMergeConfidence(result).split('\n').filter(line => line.startsWith('labels:'))
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes(result.labels.verdict.name) && lines[0].includes(result.labels.score.name), lines[0])
})

test('formatMergeConfidence puts the reasons directly under the verdict line, before what drives it', () => {
  const result = assessMergeConfidence(fixture('no-review'))
  const lines = formatMergeConfidence(result).split('\n')
  assert.ok(result.reasons.length > 0)
  assert.deepEqual(lines.slice(1, 1 + result.reasons.length), result.reasons.map(r => `reason: ${r}`))
  assert.equal(lines.filter(l => l.startsWith('reason: ')).length, result.reasons.length, 'each reason prints once')
})

test('formatMergeConfidence folds the driving signals one absent input leaves unobserved into one row naming that input', () => {
  const result = assessMergeConfidence(fixture('no-review'))
  const text = formatMergeConfidence(result)
  const review = result.driving.filter(d => /the --review input was not given$/.test(d.reason))
  assert.ok(review.length > 1, 'the fixture leaves several signals waiting on --review')
  const row = text.split('\n').find(l => l.trim().startsWith('--review not given: '))
  assert.ok(row, text)
  for (const d of review) assert.ok(row.includes(d.id), `${d.id} is on the --review row`)
  assert.match(row, /review\.ran \[amber\]/, 'a signal that is not merely unobserved keeps its band')
  const signals = text.slice(text.indexOf('\nsignals:'))
  for (const d of review) assert.ok(signals.includes(d.reason), `${d.id} keeps its own reason in the signal list`)
})

test('formatMergeConfidence cuts a long evidence list to its first lines and says how many it left out', () => {
  const result = assessMergeConfidence(fixture('no-review'))
  const many = Array.from({ length: 20 }, (_, k) => `agent_resolved D${k + 1}`)
  const signals = result.signals.map(s => (s.id === 'decisions.open' ? { ...s, evidence: many } : s))
  const text = formatMergeConfidence({ ...result, signals })
  const printed = many.filter(line => text.split('\n').some(l => l.trim() === line))
  assert.ok(printed.length > 0 && printed.length < many.length, `printed ${printed.length} of ${many.length}`)
  assert.deepEqual(printed, many.slice(0, printed.length), 'the first lines, in order')
  assert.match(text, new RegExp(`and ${many.length - printed.length} more line\\(s\\) — --json carries every line`))
})

// --- the description block (design D15) ------------------------------------------------

const HEAD_GIVEN = { sha: 'abcdef0123456789abcdef0123456789abcdef01' }
const BASE_GIVEN = { ref: 'origin/trunk', sha: '0123456789abcdef0123456789abcdef01234567' }
const blockOf = (result, given = {}) =>
  formatMergeConfidenceMarkdown(result, { head: HEAD_GIVEN, base: BASE_GIVEN, excluded: [], ...given })
const count = (text, needle) => text.split(needle).length - 1
const CODE_SPAN = /`[^`\n]*`/g
const withoutSpans = text => text.replace(CODE_SPAN, '')
const spansOf = text => (text.match(CODE_SPAN) || []).map(span => span.slice(1, -1))
const groupAt = (text, label) => text.search(new RegExp(`^\\*\\*${label}\\*\\*`, 'im'))

/** One person, two evidence, one flag, nothing to fix. */
function humanInput() {
  const input = fixture('verify-skipped-no-profile')
  input.ledger = fixture('ledger-needs-human').ledger
  input.run = null
  return input
}

test('the block starts with its heading and carries the verdict line, the commit, the base, the groups in order, the flags and the labels', () => {
  const result = assessMergeConfidence(humanInput())
  assert.equal(result.verdict, 'HUMAN')
  assert.deepEqual(result.driving.map(d => d.kind).sort(), ['evidence', 'evidence', 'person'])
  assert.equal(result.flags.length, 1)

  const text = blockOf(result)
  assert.ok(text.startsWith('## Merge confidence\n'))
  assert.ok(text.endsWith('\n') && !text.endsWith('\n\n'))
  const verdictLine = text.split('\n').find(line => line.includes(result.verdict) && line.includes(`score ${result.score}`))
  assert.ok(verdictLine, 'no line carries both the verdict and the score')
  assert.ok(verdictLine.includes(`${result.range.floor}–${result.range.ceiling}`), verdictLine)
  assert.ok(text.includes(HEAD_GIVEN.sha))
  assert.ok(text.includes(BASE_GIVEN.ref) && text.includes(BASE_GIVEN.sha))

  // Only the groups that have entries, in the order fix, person, evidence.
  assert.equal(groupAt(text, 'needs a fix'), -1)
  const person = groupAt(text, 'needs a person')
  const evidence = groupAt(text, 'needs more evidence')
  assert.ok(person > -1 && evidence > person, `person at ${person}, evidence at ${evidence}`)
  const details = text.indexOf('<details>')
  for (const d of result.driving) {
    const at = text.indexOf(`\`${d.id}\``)
    assert.ok(at > -1 && at < details, `${d.id} is not listed above the table`)
    assert.ok(d.kind === 'person' ? at > person && at < evidence : at > evidence, `${d.id} is in the wrong group`)
  }

  for (const { id, flag } of result.flags) assert.ok(text.includes(flag) && text.includes(id))
  assert.ok(text.includes(result.labels.verdict.name))
  assert.ok(text.includes(result.labels.score.name))
  assert.doesNotMatch(text, /undefined|\[object Object\]/)
})

test('all three groups print in the order fix, person, evidence when each has an entry', () => {
  const input = humanInput()
  input.review = fixture('review-with-blocker').review
  const result = assessMergeConfidence(input)
  assert.equal(result.verdict, 'BLOCK')
  const text = blockOf(result)
  const fix = groupAt(text, 'needs a fix')
  const person = groupAt(text, 'needs a person')
  const evidence = groupAt(text, 'needs more evidence')
  assert.ok(fix > -1 && person > fix && evidence > person, `${fix}, ${person}, ${evidence}`)
})

test('a MERGE block has no group at all, and says nothing is driving', () => {
  const text = blockOf(assessMergeConfidence(fixture('all-observable-green')))
  for (const label of ['needs a fix', 'needs a person', 'needs more evidence']) assert.equal(groupAt(text, label), -1, label)
})

test('MERGE, HUMAN and BLOCK blocks each carry one identical legend line directly after the verdict line', () => {
  const human = humanInput()
  const blocked = humanInput()
  blocked.review = fixture('review-with-blocker').review
  const results = [
    assessMergeConfidence(fixture('all-observable-green')),
    assessMergeConfidence(human),
    assessMergeConfidence(blocked),
  ]
  assert.deepEqual(results.map(r => r.verdict), ['MERGE', 'HUMAN', 'BLOCK'])

  const legends = results.map(result => {
    const text = blockOf(result)
    assert.ok(text.startsWith('## Merge confidence\n'), result.verdict)
    const lines = text.split('\n')
    const at = lines.findIndex(line => line.includes(result.verdict) && line.includes(`score ${result.score}`))
    assert.ok(at > -1, `${result.verdict}: no verdict line`)
    const legend = lines[at + 1]
    for (const token of ['branch rules', 'approvals', 'code owners', 'draft', 'review threads', 'merge queue']) {
      assert.ok(legend.includes(token), `${result.verdict}: legend line lacks "${token}": ${legend}`)
    }
    return legend
  })
  assert.equal(legends[1], legends[0])
  assert.equal(legends[2], legends[0])
})

test('the signal table sits in exactly one collapsed section, one row per registered signal, in registry order', () => {
  const result = assessMergeConfidence(humanInput())
  const text = blockOf(result)
  assert.equal(count(text, '<details>'), 1)
  assert.equal(count(text, '</details>'), 1)
  assert.ok(text.indexOf('<details>') < text.indexOf('</details>'))
  const table = text.slice(text.indexOf('<details>'), text.indexOf('</details>'))
  let last = -1
  for (const id of SPEC_ORDER) {
    const rows = table.split('\n').filter(line => line.startsWith(`| \`${id}\` |`))
    assert.equal(rows.length, 1, `${id} has ${rows.length} table row(s)`)
    const at = table.indexOf(rows[0])
    assert.ok(at > last, `${id} is out of registry order`)
    last = at
  }
  const rows = table.split('\n').filter(line => line.startsWith('| `'))
  assert.equal(rows.length, SIGNALS.length)
  // The informational signal is in the table and is not given a band.
  for (const id of INFORMATIONAL) {
    const row = rows.find(line => line.startsWith(`| \`${id}\` |`))
    assert.ok(row, `${id} has no row`)
    assert.doesNotMatch(row.split('|')[2], /green|amber|red|unobserved/, id)
  }
})

test('a pipe in a reason never breaks a table row', () => {
  const result = assessMergeConfidence(fixture('review-malformed'))
  assert.ok(result.signals.some(s => s.reason.includes('|')), 'precondition: a reason carries a pipe')
  const text = blockOf(result)
  const table = text.slice(text.indexOf('<details>'), text.indexOf('</details>')).split('\n').filter(line => line.startsWith('|'))
  const cells = line => line.replace(/\\\|/g, '').split('|').length
  assert.ok(table.length > SIGNALS.length, 'a header, a rule and a row per signal')
  for (const line of table) assert.equal(cells(line), cells(table[0]), line)
})

test('the excluded checks are printed only when there are any', () => {
  const result = assessMergeConfidence(fixture('pipeline-excluded'))
  const none = blockOf(result)
  const some = blockOf(result, { excluded: ['merge-gate', 'label-gate'] })
  assert.doesNotMatch(none.slice(0, none.indexOf('<details>')), /excluded/i)
  const line = some.split('\n').find(l => /excluded/i.test(l) && l.includes('`merge-gate`'))
  assert.ok(line && line.includes('`label-gate`'), some)
  assert.ok(some.indexOf(line) < some.indexOf('<details>'))
})

test('a name that tries to be markup stays text: inside a code span, its backtick replaced, the section still closed once', () => {
  const hostile = 'x`@user [l](http://e) </details>'
  const input = fixture('pipeline-optional-fail')
  const failed = input.pipeline.checks.find(c => c.state === 'fail')
  failed.name = hostile
  const result = assessMergeConfidence(input)
  assert.ok(signalOf(result, 'ci.pipeline').reason.includes(hostile), 'precondition: the reason quotes the name')

  const text = blockOf(result, { excluded: [hostile] })
  const inert = hostile.replace(/`/g, "'")
  assert.ok(!text.includes(hostile), 'the raw name, backtick included, is in the block')
  assert.ok(spansOf(text).some(span => span.includes(inert)), 'no code span holds the name')
  const bare = withoutSpans(text)
  assert.ok(!bare.includes('@user') && !bare.includes('](http') && !bare.includes("x'"), bare)
  assert.equal(count(bare, '<details>'), 1)
  assert.equal(count(bare, '</details>'), 1)
})

test('a line break in a quoted string is folded, so one reason is one line', () => {
  const input = fixture('ledger-needs-human')
  const row = input.ledger.rows.find(r => r.class === 'needs_human')
  row.question = 'first line\n\n## A heading\n- [ ] a task'
  const text = blockOf(assessMergeConfidence(input))
  assert.doesNotMatch(text, /^## A heading/m)
  assert.doesNotMatch(text, /^- \[ \] a task/m)
  assert.equal(text.split('\n').filter(line => /^#{1,6} /.test(line)).length, 1, 'the block holds one heading, its own')
})

test('a very long name is cut: the span holding it is shorter than the name and ends with an ellipsis', () => {
  const long = 'k'.repeat(1000)
  const input = fixture('pipeline-optional-fail')
  input.pipeline.checks.find(c => c.state === 'fail').name = long
  const text = blockOf(assessMergeConfidence(input), { excluded: [long] })
  const holding = spansOf(text).filter(span => span.includes('k'.repeat(40)))
  assert.ok(holding.length >= 2, 'the name is quoted by a reason and by the excluded list')
  for (const span of holding) {
    assert.ok(span.length < long.length, `a span of ${span.length} characters`)
    assert.ok(span.endsWith('…'), span.slice(-12))
  }
  assert.ok(!text.includes(long))
})

test('an unreadable head and no base are said, not printed as null', () => {
  const result = assessMergeConfidence(fixture('no-base'))
  const text = formatMergeConfidenceMarkdown(result, { head: null, base: null, excluded: [] })
  assert.ok(text.startsWith('## Merge confidence\n'))
  assert.doesNotMatch(text, /\bnull\b|undefined/)
  // A base whose merge base could not be read still names the reference.
  const shallow = formatMergeConfidenceMarkdown(result, { head: HEAD_GIVEN, base: { ref: 'origin/trunk', sha: null }, excluded: [] })
  assert.ok(shallow.includes('origin/trunk'))
  assert.doesNotMatch(shallow, /\bnull\b|undefined/)
  // And the options are optional.
  assert.ok(formatMergeConfidenceMarkdown(result).startsWith('## Merge confidence\n'))
})

test('the block is a rendering: the same assessment and the same context give the same text, and nothing is mutated', () => {
  const result = assessMergeConfidence(humanInput())
  const before = JSON.stringify(result)
  assert.equal(blockOf(result), blockOf(result))
  assert.equal(JSON.stringify(result), before)
})

// --- the delivery documentation (design D17, D18) -------------------------------------
//
// Pinned by identifier, never by sentence: the page's tables must list exactly
// what the registry and the flag list publish, and each recipe must open with
// its three labelled lines.

const page = () => readFileSync(DELIVERY_PAGE, 'utf8')

/** The text under a `## ` heading, up to the next one. */
function sectionOf(text, heading) {
  const lines = text.split('\n')
  const start = lines.findIndex(line => line.trim() === heading)
  assert.ok(start > -1, `docs/15-merge-confidence.md has no "${heading}" heading`)
  const rest = lines.slice(start + 1)
  const end = rest.findIndex(line => /^## /.test(line))
  return (end === -1 ? rest : rest.slice(0, end)).join('\n')
}

/** The backticked first cell of every table row in a section. */
const firstCells = section =>
  section
    .split('\n')
    .map(line => line.match(/^\|\s*`([^`]+)`\s*\|/))
    .filter(Boolean)
    .map(m => m[1])

function assertSameSet(listed, published, what) {
  const missing = published.filter(id => !listed.includes(id))
  const extra = listed.filter(id => !published.includes(id))
  assert.deepEqual(missing, [], `docs/15 has no ${what} row for: ${missing.join(', ')}`)
  assert.deepEqual(extra, [], `docs/15 has a ${what} row the code does not publish: ${extra.join(', ')}`)
  assert.equal(listed.length, published.length, `docs/15 lists a ${what} more than one time`)
}

test('docs/15 has one signal row per registered signal, and marks the informational one as not gating', () => {
  const section = sectionOf(page(), '## The signals')
  assertSameSet(firstCells(section), SIGNALS.map(s => s.id), 'signal')
  for (const entry of SIGNALS.filter(s => !s.gating)) {
    const row = section.split('\n').find(line => line.startsWith(`| \`${entry.id}\``))
    assert.match(row, /not gating/i, `${entry.id} is not marked as not gating`)
  }
})

test('docs/15 has one flag row per published flag', () => {
  assertSameSet(firstCells(sectionOf(page(), '## The flags')), [...FLAGS], 'flag')
})

test('docs/15 has its row for the blast-radius-skipped flag', () => {
  // The row above covers it once FLAGS publishes it; this names the one row
  // the eighth review dimension added, so its absence reads as itself.
  assert.ok(firstCells(sectionOf(page(), '## The flags')).includes('blast-radius-skipped'), 'no blast-radius-skipped row')
})

test('dependency signal docs: docs/15 names the signal, the flag, the design, the registry and the limits command, and no bound as a digit string', () => {
  const text = page()
  for (const token of ['diff.dependencies', 'lockfile-only', 'design.md', 'registry', 'interlock limits']) {
    assert.ok(text.includes(token), `docs/15 does not name ${token}`)
  }
  // The two read bounds are rows of `interlock limits`; the page names that command and
  // never restates either value (1 MiB as bytes, fifty manifests).
  for (const digits of [/\b1048576\b/, /\b1,048,576\b/, /\b50\b/]) {
    assert.doesNotMatch(text, digits, `docs/15 restates a dependency read bound as ${digits}`)
  }
  assert.ok(readFileSync(join(ROOT, 'docs', '07-cli-and-configuration.md'), 'utf8').includes('lockfile-only'), 'docs/07 does not name lockfile-only')
})

test('the table check itself names a signal registered without a row', () => {
  const section = sectionOf('## The signals\n\n| Signal | Reads |\n|---|---|\n| `review.blockers` | x |\n\n## Next\n', '## The signals')
  assert.deepEqual(firstCells(section), ['review.blockers'])
  assert.throws(() => assertSameSet(firstCells(section), ['review.blockers', 'review.warnings'], 'signal'), /review\.warnings/)
})

test('docs/15 names every label the command can print', () => {
  const text = page()
  for (const verdict of VERDICTS) {
    const { name } = MERGE_LABELS.verdicts[verdict]
    assert.ok(text.includes(name), `docs/15 does not name the ${verdict} label ${name}`)
  }
  assert.ok(text.includes(MERGE_LABELS.scorePrefix), `docs/15 does not name the score prefix ${MERGE_LABELS.scorePrefix}`)
})

test('docs/15 carries at least three recipes, each opening with who merges, what clears the labels and whether it was exercised', () => {
  const text = page()
  const recipes = text.split(/^(?=### Recipe:)/m).filter(part => part.startsWith('### Recipe:'))
  assert.ok(recipes.length >= 3, `docs/15 carries ${recipes.length} recipe(s)`)
  for (const recipe of recipes) {
    const title = recipe.split('\n')[0]
    const body = recipe.split(/^#{2,3} /m)[1] ?? recipe
    for (const label of ['**Merges:**', '**Clears labels:**', '**Exercised:**']) {
      assert.ok(body.includes(label), `${title} has no ${label} line`)
    }
  }
  assert.ok(text.includes('--gate-check'), 'docs/15 does not mention --gate-check')
  assert.ok(text.includes('--require-merge'))
})

// --- thresholds are read, never restated (spec: thresholds published) -------------
//
// The module may not carry a literal that equals a published merge threshold in
// a position where a threshold is applied. Two rules: a band value of two or
// more digits may not appear in code at all, and any band value may not be an
// operand of a comparison. Comments and string contents are stripped first.
// Structural arithmetic (a band floor is "one above the next-worse ceiling") is
// not a threshold, which is why a lone `+ 1` is allowed.

function bandValues(bands = MERGE_BANDS) {
  const out = []
  for (const value of Object.values(bands)) {
    if (value && typeof value === 'object') out.push(...Object.values(value))
    else out.push(value)
  }
  return [...new Set(out)]
}

// Blank a span but keep its newlines, so a reported line number is the file's.
const blank = span => span.replace(/[^\n]/g, ' ')

function codeOf(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, blank)
    .replace(/(^|[^:])(\/\/.*)$/gm, (_, lead, comment) => lead + blank(comment))
    .replace(/`(?:\\[\s\S]|[^`\\])*`/g, blank)
    .replace(/'(?:\\.|[^'\\\n])*'/g, blank)
    .replace(/"(?:\\.|[^"\\\n])*"/g, blank)
}

function literalThresholds(source, values = bandValues()) {
  const code = codeOf(source)
  const sites = []
  const lines = code.split('\n')
  lines.forEach((line, i) => {
    for (const m of line.matchAll(/(?<![\w.])(\d+(?:\.\d+)?)(?![\w.])/g)) {
      const value = Number(m[1])
      if (!values.includes(value)) continue
      const before = line.slice(0, m.index)
      const after = line.slice(m.index + m[0].length)
      const compared = /(?:[<>]=?|[!=]==?)\s*$/.test(before) || /^\s*(?:[<>]=?|[!=]==?)/.test(after)
      if (m[1].length > 1 || compared) sites.push(`lib/merge-confidence.mjs:${i + 1}: ${m[1]}`)
    }
  })
  return sites
}

test('the decision module restates no published merge threshold as a literal', () => {
  // The check itself, first: it must name a planted site.
  assert.deepEqual(literalThresholds("const x = 1\nif (warnings > 2) {}\n// > 2 in a comment\nconst y = 'over 400'\n"), [
    'lib/merge-confidence.mjs:2: 2'
  ])
  assert.deepEqual(literalThresholds('const cap = 400\n'), ['lib/merge-confidence.mjs:1: 400'])
  assert.deepEqual(literalThresholds(readFileSync(MODULE, 'utf8')), [])
})

test('the module reads every merge band by its published name', () => {
  const source = readFileSync(MODULE, 'utf8')
  for (const key of Object.keys(MERGE_BANDS)) {
    assert.ok(source.includes(`MERGE_BANDS.${key}`), `lib/merge-confidence.mjs never names MERGE_BANDS.${key}`)
  }
  assert.ok(source.includes('MERGE_ALLOWED_CLASSES'))
})

test('no expected score in this file is written as a number', () => {
  const self = readFileSync(fileURLToPath(import.meta.url), 'utf8')
  assert.doesNotMatch(self, /\.score\s*,\s*-?\d/)
  assert.doesNotMatch(self, /\.score\s*[<>]=?\s*-?\d/)
})

test('the module is pure: no node: import, no fs, no child process, no clock', () => {
  const code = codeOf(readFileSync(MODULE, 'utf8'))
  const imports = [...readFileSync(MODULE, 'utf8').matchAll(/^import .* from '([^']+)'/gm)].map(m => m[1])
  for (const specifier of imports) assert.match(specifier, /^\.\/[\w-]+\.mjs$/, `impure import ${specifier}`)
  assert.doesNotMatch(code, /\bDate\b|\bperformance\b|\bprocess\b|\bMath\.random\b/)
})

// =============================================================================
// The command: a run's record carried to a descendant head, and records bound
// to a head (spec: review/merge-confidence — the run-file, descendant and
// head-bound record requirements; design D3, D8)
//
// Only the command can apply these rules: it reads git, and the module never
// does. So these drive the built CLI in temporary git repositories.
// =============================================================================

const CLI = join(ROOT, 'cli', 'interlock')
const CLI_CHANGE = 'add-widget-catalogue'
const CLI_SOURCE = 'src/widgets/catalogue.ts'
const CLI_SCENARIOS = 5
const CLI_GIT_IDENTITY = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}

let scratch
before(() => {
  scratch = mkdtempSync(join(tmpdir(), 'interlock-merge-confidence-'))
})
after(() => {
  if (scratch) rmSync(scratch, { recursive: true, force: true })
})

/** Run the real binary. Never throws on a non-zero exit: that is the assertion. */
function cli(args) {
  const r = spawnSync(process.execPath, [CLI, ...args], { cwd: scratch, encoding: 'utf8' })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

function scratchFile(name, contents) {
  const path = join(scratch, name)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, typeof contents === 'string' ? contents : JSON.stringify(contents))
  return path
}

function git(root, ...args) {
  const r = spawnSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...CLI_GIT_IDENTITY } })
  assert.equal(r.status, 0, `git ${args.join(' ')} failed: ${r.stderr}`)
  return r.stdout.trim()
}

function commit(root, files, message) {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), body)
  }
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}

/** The one change's files: a ledger with no open row, and delta specs whose scenarios name the source. */
function cliChangeFiles() {
  const scenarios = Array.from(
    { length: CLI_SCENARIOS },
    (_, i) => `#### Scenario: case ${i + 1}\n\n- **GIVEN** a catalogue\n- **WHEN** it renders\n- **THEN** it lists case ${i + 1}\n`
  ).join('\n')
  const base = `openspec/changes/${CLI_CHANGE}`
  return {
    [`${base}/proposal.md`]: '## Why\n\nList the widgets a shop sells in one catalogue view.\n',
    [`${base}/design.md`]: '## Decisions\n\nD1. The catalogue reads the existing widget store.\n',
    [`${base}/tasks.md`]: '- [ ] 1.1 Render the catalogue\n',
    [`${base}/decisions.md`]: [
      `# Decisions — ${CLI_CHANGE}`,
      '',
      '| id | question | class | resolution | evidence |',
      '|----|----|----|----|----|',
      '| D1 | Read the existing store or add one? | agent_resolved | read the existing store | design.md:3 |',
      ''
    ].join('\n'),
    [`${base}/specs/widgets/catalogue/spec.md`]:
      `## ADDED Requirements\n\n### Requirement: The catalogue lists widgets\n\n` +
      `The catalogue SHALL list every widget, rendered by \`${CLI_SOURCE}\`.\n\n${scenarios}`
  }
}

/**
 * A base commit on `target`; on `feature`, the run's commit (it adds the
 * source) and one fix commit on top of it. No REVIEW.md, so no changed path is
 * on an always-human list.
 */
function carryRepo(sub) {
  const root = join(scratch, sub)
  mkdirSync(root, { recursive: true })
  git(root, 'init', '-q', '-b', 'target')
  const base = commit(root, cliChangeFiles(), 'base')
  git(root, 'checkout', '-q', '-b', 'feature')
  const runSha = commit(root, { [CLI_SOURCE]: 'export const catalogue = () => []\n' }, 'the run’s commit')
  const head = commit(root, { [CLI_SOURCE]: 'export const catalogue = () => [] // answers the review\n' }, 'fix(review): round 1')
  return { root, base, runSha, head }
}

/** What a clean, reviewed run's close wrote for a run from `base` to `headSha`. */
function cliRunEvidence({ base, headSha }) {
  const green = fixture('all-observable-green')
  return {
    schema: 'interlock.merge-evidence/1',
    change: CLI_CHANGE,
    runId: 'run-fixture-1',
    base,
    headSha,
    committed: true,
    evidence: {
      review: green.review,
      verify: green.verify,
      handoff: { scenariosChecked: CLI_SCENARIOS, scenariosUnconfirmed: 0 },
      coverage: green.coverage,
      run: {
        halted: false,
        trajectoryComplete: true,
        stageMarkerGaps: 0,
        rejectedReports: 0,
        permissionPrompts: 0,
        autoModeDenials: 0,
        leftoverTasks: 0
      }
    },
    result: null
  }
}

/** A final verdict whose coverage step was skipped because the profile configures none. */
function verdictSkippingCoverage() {
  const { verify } = fixture('all-observable-green')
  return { ...verify, coverage: null, skipped: [...verify.skipped, { kind: 'coverage', reason: 'coverage-not-configured' }] }
}

/**
 * The review, verification and handoff records as files, each carrying `head`
 * when one is given and no `head` key at all otherwise.
 */
function records(tag, head, { verify = verdictSkippingCoverage() } = {}) {
  const bind = record => (head === undefined ? record : { ...record, head })
  return {
    review: scratchFile(`${tag}-review.json`, bind(fixture('all-observable-green').review)),
    verify: scratchFile(`${tag}-verify.json`, bind(verify)),
    handoff: scratchFile(`${tag}-handoff.json`, bind({ scenariosChecked: CLI_SCENARIOS, scenariosUnconfirmed: 0 }))
  }
}

const recordArgs = files => ['--review', files.review, '--verify', files.verify, '--handoff', files.handoff]

const passingPipelineFor = (tag, sha) =>
  scratchFile(`${tag}-pipeline.json`, {
    sha,
    checks: [
      { name: 'unit', state: 'pass', required: true },
      { name: 'lint', state: 'pass', required: false }
    ],
    excluded: []
  })

const assessAt = (repo, ...extra) => ['merge-confidence', CLI_CHANGE, '--root', repo.root, ...extra, '--json']

function assessed(repo, ...extra) {
  const r = cli(assessAt(repo, ...extra))
  assert.ok(r.code === 0 || r.code === 1, `exit ${r.code}: ${r.stderr}`)
  let out
  assert.doesNotThrow(() => {
    out = JSON.parse(r.stdout)
  }, `no verdict on stdout: ${r.stdout}\n${r.stderr}`)
  return { ...r, out }
}

const stderrLines = r => r.stderr.split('\n').filter(Boolean)
const runLine = r => stderrLines(r).filter(line => line.includes('--run'))
const short = sha => sha.slice(0, 7)
const drivingOf = out => JSON.stringify(out.driving.map(d => [d.id, d.band, d.reason]), null, 2)

// --- a run's record carried to a descendant head --------------------------------------

const DROPPED_KEYS = ['review', 'verify', 'handoff', 'coverage']

/** The one carried-from line, and one dropped line per tree-bound key, each naming the run's commit. */
function assertCarried(r, runSha) {
  const carried = stderrLines(r).filter(line => line.includes('carried from'))
  assert.equal(carried.length, 1, `one carried-from line expected:\n${r.stderr}`)
  assert.ok(carried[0].includes(short(runSha)), `the carried-from line does not name the run's commit: ${carried[0]}`)
  const dropped = stderrLines(r).filter(line => line.includes(short(runSha)) && !line.includes('carried from'))
  assert.equal(dropped.length, DROPPED_KEYS.length, `one line per dropped entry expected:\n${r.stderr}`)
  for (const key of DROPPED_KEYS) {
    assert.ok(
      dropped.some(line => new RegExp(`\\b${key}\\b`).test(line)),
      `no dropped-entry line names ${key}:\n${dropped.join('\n')}`
    )
  }
  assert.doesNotMatch(r.stderr, /is not used/, 'a carried file is not refused')
}

test('one fix commit on top of the run’s: the run record is carried, four entries are dropped out loud, and the verdict is MERGE', () => {
  const repo = carryRepo('carry-one-fix')
  const evidence = scratchFile('carry-one-fix-evidence.json', cliRunEvidence({ base: repo.base, headSha: repo.runSha }))
  const inputs = ['--base', 'target', '--pipeline', passingPipelineFor('carry-one-fix', repo.head), ...recordArgs(records('carry-one-fix', repo.head))]

  const r = assessed(repo, ...inputs, '--run', evidence)
  assert.equal(r.code, 0, r.stderr)
  assert.equal(r.out.verdict, 'MERGE', drivingOf(r.out))
  assert.equal(signalOf(r.out, 'run.integrity').band, 'green', signalOf(r.out, 'run.integrity').reason)
  assert.equal(signalOf(r.out, 'verify.coverage').band, 'green', 'the verdict’s coverage skip greens the signal')
  assert.deepEqual(signalOf(r.out, 'verify.coverage').flags, ['no-coverage'])
  assertCarried(r, repo.runSha)

  // The run record came from the file: without it, run integrity has nothing to read.
  const bare = assessed(repo, ...inputs)
  assert.equal(signalOf(bare.out, 'run.integrity').band, 'unobserved', signalOf(bare.out, 'run.integrity').reason)
  assert.notEqual(bare.out.verdict, 'MERGE')
})

test('the same branch with coverage figures for the head in place of the skip also reads MERGE', () => {
  const repo = carryRepo('carry-coverage')
  const evidence = scratchFile('carry-coverage-evidence.json', cliRunEvidence({ base: repo.base, headSha: repo.runSha }))
  const files = records('carry-coverage', repo.head, { verify: fixture('all-observable-green').verify })
  const coverage = scratchFile('carry-coverage-coverage.json', fixture('all-observable-green').coverage)

  const r = assessed(
    repo,
    '--base', 'target',
    '--pipeline', passingPipelineFor('carry-coverage', repo.head),
    ...recordArgs(files),
    '--coverage', coverage,
    '--run', evidence
  )
  assert.equal(r.code, 0, r.stderr)
  assert.equal(r.out.verdict, 'MERGE', drivingOf(r.out))
  assert.equal(signalOf(r.out, 'run.integrity').band, 'green')
  assertCarried(r, repo.runSha)
})

test('the same branch with no --base takes nothing from the file and says the ancestry cannot be judged without a base', () => {
  const repo = carryRepo('carry-no-base')
  const evidence = scratchFile('carry-no-base-evidence.json', cliRunEvidence({ base: repo.base, headSha: repo.runSha }))
  const r = assessed(repo, '--pipeline', passingPipelineFor('carry-no-base', repo.head), ...recordArgs(records('carry-no-base', repo.head)), '--run', evidence)
  assert.equal(r.code, 0, r.stderr)
  const [line, ...more] = runLine(r)
  assert.ok(line, `nothing said about --run:\n${r.stderr}`)
  assert.equal(more.length, 0, r.stderr)
  assert.match(line, /is not used/)
  assert.match(line, /\bbase\b/, line)
  assert.match(line, /ancest|descend/i, line)
  assert.doesNotMatch(r.stderr, /carried from/)
  assert.equal(signalOf(r.out, 'run.integrity').band, 'unobserved', signalOf(r.out, 'run.integrity').reason)
  assert.notEqual(r.out.verdict, 'MERGE')
})

test('a branch whose merge base moved away from the run’s base takes nothing from the file and names both bases', () => {
  const repo = carryRepo('carry-moved-base')
  git(repo.root, 'checkout', '-q', 'target')
  const moved = commit(repo.root, { 'docs/elsewhere.md': 'someone else merged this\n' }, 'an unrelated merge')
  git(repo.root, 'checkout', '-q', 'feature')
  // Bringing the moved target into the branch keeps the run's commit an
  // ancestor of the head and moves the merge base to the target's new tip. (A
  // rebase that rewrites the run's commit is the sibling case below.)
  git(repo.root, 'merge', '-q', '--no-edit', 'target')
  const head = git(repo.root, 'rev-parse', 'HEAD')
  assert.equal(git(repo.root, 'merge-base', 'target', 'HEAD'), moved, 'precondition: the merge base moved')

  const evidence = scratchFile('carry-moved-base-evidence.json', cliRunEvidence({ base: repo.base, headSha: repo.runSha }))
  const r = assessed(repo, '--base', 'target', '--pipeline', passingPipelineFor('carry-moved-base', head), ...recordArgs(records('carry-moved-base', head)), '--run', evidence)
  assert.equal(r.code, 0, r.stderr)
  const [line] = runLine(r)
  assert.ok(line, `nothing said about --run:\n${r.stderr}`)
  assert.match(line, /is not used/)
  assert.ok(line.includes(short(repo.base)), `the run's base is not named: ${line}`)
  assert.ok(line.includes(short(moved)), `the merge base is not named: ${line}`)
  assert.doesNotMatch(r.stderr, /carried from/)
  assert.equal(signalOf(r.out, 'run.integrity').band, 'unobserved')
  assert.notEqual(r.out.verdict, 'MERGE')
})

test('a sibling commit, neither the head nor an ancestor of it, is refused whole as another commit', () => {
  const repo = carryRepo('carry-sibling')
  git(repo.root, 'checkout', '-q', '-b', 'side', repo.base)
  const sibling = commit(repo.root, { [CLI_SOURCE]: 'export const catalogue = () => [\'side\']\n' }, 'a sibling of the run’s commit')
  git(repo.root, 'checkout', '-q', 'feature')

  const evidence = scratchFile('carry-sibling-evidence.json', cliRunEvidence({ base: repo.base, headSha: sibling }))
  const r = assessed(repo, '--base', 'target', '--pipeline', passingPipelineFor('carry-sibling', repo.head), ...recordArgs(records('carry-sibling', repo.head)), '--run', evidence)
  assert.equal(r.code, 0, r.stderr)
  const [line] = runLine(r)
  assert.ok(line, `nothing said about --run:\n${r.stderr}`)
  assert.match(line, /is not used/)
  assert.match(line, /another commit/)
  assert.ok(line.includes(short(sibling)) && line.includes(short(repo.head)), line)
  assert.doesNotMatch(r.stderr, /carried from/)
  assert.doesNotMatch(r.stderr, /could not\b.*decid/i)
  for (const id of ['run.integrity']) assert.equal(signalOf(r.out, id).band, 'unobserved', signalOf(r.out, id).reason)
  assert.notEqual(r.out.verdict, 'MERGE')
})

test('a recorded commit the repository does not hold is refused as undecided, with git’s failure, and never as another commit', () => {
  const repo = carryRepo('carry-undecided')
  const missing = 'deadbeef'.repeat(5)
  const evidence = scratchFile('carry-undecided-evidence.json', cliRunEvidence({ base: repo.base, headSha: missing }))
  const r = assessed(repo, '--base', 'target', '--pipeline', passingPipelineFor('carry-undecided', repo.head), ...recordArgs(records('carry-undecided', repo.head)), '--run', evidence)
  assert.equal(r.code, 0, r.stderr)
  const line = runLine(r).find(l => /is not used/.test(l))
  assert.ok(line, `the file is not refused:\n${r.stderr}`)
  assert.match(line, /could not\b.*decid/i, line)
  assert.ok(line.includes(short(missing)), `the recorded commit is not named: ${line}`)
  assert.match(r.stderr, /fatal:|not a valid/i, `git's own failure is not on stderr:\n${r.stderr}`)
  assert.doesNotMatch(r.stderr, /another commit/, 'an undecided ancestry is not another commit')
  assert.doesNotMatch(r.stderr, /carried from/)
  assert.equal(signalOf(r.out, 'run.integrity').band, 'unobserved')
  assert.notEqual(r.out.verdict, 'MERGE')
})

// --- review, verification and handoff records bound to a head --------------------------

const BOUND_INPUTS = ['review', 'verify', 'handoff']
// The signals each record feeds, read as the command reads them with no such record.
const BOUND_SIGNALS = ['review.blockers', 'review.warnings', 'review.ran', 'review.adversarial', 'verify.suite', 'verify.e2e', 'conformance.delta', 'conformance.living']

test('a --review, --verify and --handoff record each bound to the head are read, and nothing about a head is said', () => {
  const repo = carryRepo('bound-head')
  const pipeline = passingPipelineFor('bound-head', repo.head)
  const bound = assessed(repo, '--base', 'target', '--pipeline', pipeline, ...recordArgs(records('bound-head', repo.head)))
  assert.equal(signalOf(bound.out, 'review.ran').band, 'green', signalOf(bound.out, 'review.ran').reason)
  assert.equal(signalOf(bound.out, 'verify.suite').band, 'green', signalOf(bound.out, 'verify.suite').reason)
  assert.equal(signalOf(bound.out, 'conformance.delta').band, 'green', signalOf(bound.out, 'conformance.delta').reason)
  assert.doesNotMatch(bound.stderr, /another commit/, bound.stderr)

  // A record with no head is read as it was before the key existed, and alike.
  const unbound = assessed(repo, '--base', 'target', '--pipeline', pipeline, ...recordArgs(records('bound-none', undefined)))
  assert.doesNotMatch(unbound.stderr, /another commit/, unbound.stderr)
  for (const id of BOUND_SIGNALS) {
    assert.equal(signalOf(bound.out, id).band, signalOf(unbound.out, id).band, id)
    assert.equal(signalOf(bound.out, id).reason, signalOf(unbound.out, id).reason, id)
  }
  assert.equal(bound.out.verdict, unbound.out.verdict)
  assert.equal(bound.out.score, unbound.out.score)
})

test('the same three records bound to the head’s parent are each refused by name, and read as with no record', () => {
  const repo = carryRepo('bound-parent')
  const parent = git(repo.root, 'rev-parse', 'HEAD^')
  assert.equal(parent, repo.runSha, 'precondition')
  const pipeline = passingPipelineFor('bound-parent', repo.head)

  const stale = assessed(repo, '--base', 'target', '--pipeline', pipeline, ...recordArgs(records('bound-parent', parent)))
  const refusals = stderrLines(stale).filter(line => /describes another commit/.test(line))
  assert.equal(refusals.length, BOUND_INPUTS.length, `one refusal per record expected:\n${stale.stderr}`)
  for (const name of BOUND_INPUTS) {
    const line = refusals.find(l => new RegExp(`\\b${name}\\b`).test(l))
    assert.ok(line, `no refusal names ${name}:\n${refusals.join('\n')}`)
    assert.ok(line.includes(short(parent)) && line.includes(short(repo.head)), `${name}: both commits are not named: ${line}`)
  }

  assert.equal(signalOf(stale.out, 'review.ran').band, 'amber')
  assert.match(signalOf(stale.out, 'review.ran').reason, /no review ran/i)
  assert.equal(signalOf(stale.out, 'verify.suite').band, 'unobserved', signalOf(stale.out, 'verify.suite').reason)
  assert.equal(signalOf(stale.out, 'conformance.delta').band, 'unobserved', signalOf(stale.out, 'conformance.delta').reason)
  assert.notEqual(stale.out.verdict, 'MERGE')

  // As with no such inputs at all.
  const none = assessed(repo, '--base', 'target', '--pipeline', pipeline)
  for (const id of BOUND_SIGNALS) assert.equal(signalOf(stale.out, id).band, signalOf(none.out, id).band, id)
})

test('verify judge --head records the head on the verdict, and without it the verdict carries no head', () => {
  const profile = scratchFile('judge-head-profile.json', {
    version: 1,
    unit: { command: 'npm test', timeout_ms: 120000 },
    coverage: { enabled: false },
    e2e: { enabled: false }
  })
  const results = scratchFile('judge-head-results.json', [
    { kind: 'typecheck', exitCode: 0 },
    { kind: 'unit', exitCode: 0, total: 10, passed: 10, failed: 0 }
  ])
  const planned = cli(['verify', 'plan', '--profile', profile, '--typecheck-command', 'npx tsc --noEmit', '--json'])
  assert.equal(planned.code, 0, planned.stderr)
  const plan = scratchFile('judge-head-plan.json', planned.stdout)
  const head = 'c0ffee'.padEnd(40, '0')

  const judged = cli(['verify', 'judge', '--plan', plan, '--results', results, '--head', head, '--json'])
  assert.equal(judged.code, 0, judged.stderr)
  assert.equal(JSON.parse(judged.stdout).head, head)

  const plain = cli(['verify', 'judge', '--plan', plan, '--results', results, '--json'])
  assert.equal(plain.code, 0, plain.stderr)
  assert.equal(Object.hasOwn(JSON.parse(plain.stdout), 'head'), false)
})

// --- the size signal reads what a person reads (change judge-size-by-what-a-person-reads) ---
//
// With per-file counts `diff.shape` places each changed file in one class by
// its path (source, test or prose) and applies the published caps to the source
// class alone. When the classes cannot be established it counts everything, as
// before, and says why. Every cap is read from MERGE_BANDS.

const LINE_CAP = MERGE_BANDS.maxChangedLinesForMerge
const FILE_CAP = MERGE_BANDS.maxChangedFilesForMerge

const row = (path, lines, binary = false) => ({ path, lines: binary ? 0 : lines, binary })
const rowsOf = (prefix, count, lines, suffix = '.mjs') =>
  Array.from({ length: count }, (_, i) => row(`${prefix}${i}${suffix}`, lines))

/** The green input with `files` as its diff and `policy` over the green review policy. */
function sizedInput(files, policy = {}) {
  const input = fixture('all-observable-green')
  input.diff = {
    base: 'origin/main',
    changedLines: files.reduce((sum, f) => sum + f.lines, 0),
    changedFiles: files.length,
    binaryFiles: files.filter(f => f.binary).length,
    paths: files.map(f => f.path),
    renamedFrom: [],
    files
  }
  input.reviewPolicy =
    policy === null ? null : { ...input.reviewPolicy, sourcePaths: [], sourceProblems: [], ...policy }
  return input
}
const sizeOf = (files, policy) => signalOf(assessMergeConfidence(sizedInput(files, policy)), 'diff.shape')
const lineOf = (entry, cls) => (entry.evidence || []).find(line => line.startsWith(`${cls}:`))
const FELL_BACK = 'every changed line and file was counted'

test('size: a change that is mostly tests and prose is green on its source, naming both caps with their values', () => {
  const files = [
    row('lib/a.mjs', 3),
    row('test/spine/a.test.mjs', LINE_CAP + 1),
    ...rowsOf('docs/note-', FILE_CAP + 1, 1, '.md')
  ]
  const entry = sizeOf(files)
  assert.equal(entry.band, 'green', said(entry))
  assert.match(entry.reason, /source/)
  assert.ok(entry.reason.includes('3 '), entry.reason)
  assert.ok(entry.reason.includes(`MERGE_BANDS.maxChangedLinesForMerge = ${LINE_CAP}`), entry.reason)
  assert.ok(entry.reason.includes(`MERGE_BANDS.maxChangedFilesForMerge = ${FILE_CAP}`), entry.reason)
  assert.doesNotMatch(said(entry), new RegExp(FELL_BACK))
})

test('size: source one past either cap is amber for a person, naming the cap it exceeded', () => {
  const lines = sizeOf([row('lib/a.mjs', LINE_CAP + 1)])
  assert.equal(lines.band, 'amber', said(lines))
  assert.equal(lines.kind, 'person')
  assert.ok(lines.reason.includes(`MERGE_BANDS.maxChangedLinesForMerge = ${LINE_CAP}`), lines.reason)
  assert.ok(!lines.reason.includes('maxChangedFilesForMerge'), lines.reason)

  const files = sizeOf(rowsOf('lib/f', FILE_CAP + 1, 1))
  assert.equal(files.band, 'amber', said(files))
  assert.equal(files.kind, 'person')
  assert.ok(files.reason.includes(`MERGE_BANDS.maxChangedFilesForMerge = ${FILE_CAP}`), files.reason)
  assert.ok(!files.reason.includes('maxChangedLinesForMerge'), files.reason)
})

test('size: source at both caps is green beside test and prose files', () => {
  assert.ok(LINE_CAP >= FILE_CAP, 'precondition: the line cap fills the file cap with a line a file')
  const source = [row('lib/first.mjs', LINE_CAP - (FILE_CAP - 1)), ...rowsOf('lib/f', FILE_CAP - 1, 1)]
  const entry = sizeOf([...source, row('test/a.test.mjs', LINE_CAP), row('docs/a.md', LINE_CAP)])
  assert.equal(entry.band, 'green', said(entry))
})

test('size: a green and an amber reading both carry the source, test, prose and total figures', () => {
  const green = sizeOf([
    row('lib/a.mjs', 3),
    row('test/a.test.mjs', LINE_CAP),
    row('test/b.test.mjs', 1),
    row('docs/a.md', 2),
    row('openspec/changes/c/design.md', 3)
  ])
  assert.equal(green.band, 'green', said(green))
  assert.ok(lineOf(green, 'source').includes('3 changed line(s)'), said(green))
  assert.ok(lineOf(green, 'source').includes('1 file(s)'), said(green))
  assert.ok(lineOf(green, 'test').includes(`${LINE_CAP + 1} changed line(s)`), said(green))
  assert.ok(lineOf(green, 'test').includes('2 file(s)'), said(green))
  assert.ok(lineOf(green, 'prose').includes('5 changed line(s)'), said(green))
  assert.ok(lineOf(green, 'prose').includes('2 file(s)'), said(green))
  assert.ok(lineOf(green, 'total').includes(`${LINE_CAP + 9} changed line(s)`), said(green))
  assert.ok(lineOf(green, 'total').includes('5 changed file(s)'), said(green))
  for (const cls of ['test', 'prose']) assert.ok(lineOf(green, cls).includes('not counted toward the caps'), cls)
  assert.ok(!lineOf(green, 'source').includes('not counted toward the caps'))

  const amber = sizeOf([
    row('lib/a.mjs', LINE_CAP + 1),
    row('test/a.test.mjs', 1),
    row('test/b.test.mjs', 1),
    row('docs/a.md', 1),
    row('docs/b.md', 1)
  ])
  assert.equal(amber.band, 'amber', said(amber))
  for (const cls of ['source', 'test', 'prose', 'total']) assert.ok(lineOf(amber, cls), `${cls}: ${said(amber)}`)
})

test('size: a binary file is one source file and no lines', () => {
  const entry = sizeOf([row('assets/logo.png', 0, true), row('lib/a.mjs', 2)])
  assert.ok(lineOf(entry, 'source').includes('2 changed line(s)'), said(entry))
  assert.ok(lineOf(entry, 'source').includes('2 file(s)'), said(entry))
  assert.ok(entry.evidence.some(line => /binary/.test(line)), said(entry))
})

test('size: a listed path that placed files is named with its files, lines and reference, and an unused one is not', () => {
  const entry = sizeOf(
    [row('skills/settle/SKILL.md', 3), row('skills/spec/SKILL.md', 4), row('lib/a.mjs', 1)],
    { ref: 'origin/main', sourcePaths: ['skills', 'agents'] }
  )
  assert.equal(entry.band, 'green', said(entry))
  const named = entry.evidence.find(line => line.includes('Counts as Source'))
  assert.ok(named, said(entry))
  assert.ok(named.includes('skills'), named)
  assert.ok(named.includes('2 file(s)'), named)
  assert.ok(named.includes('7 line(s)'), named)
  assert.ok(named.includes('origin/main'), named)
  assert.ok(lineOf(entry, 'source').includes('8 changed line(s)'), said(entry))
  assert.doesNotMatch(said(entry), /agents/)
})

test('size: a diff with totals and no usable per-file counts is judged on its totals, saying so', () => {
  const at = fixture('all-observable-green')
  at.diff = { changedLines: LINE_CAP + 1, changedFiles: 1 }
  const none = signalOf(assessMergeConfidence(at), 'diff.shape')
  assert.equal(none.band, 'amber', said(none))
  assert.ok(none.reason.includes('MERGE_BANDS.maxChangedLinesForMerge'), none.reason)
  assert.ok(said(none).includes(FELL_BACK), said(none))
  assert.match(said(none), /no per-file counts/)

  const under = fixture('all-observable-green')
  under.diff = { changedLines: 1, changedFiles: 1 }
  const small = signalOf(assessMergeConfidence(under), 'diff.shape')
  assert.equal(small.band, 'green', said(small))
  assert.ok(said(small).includes(FELL_BACK), said(small))

  // A row that is not a usable count is the same case: the totals decide.
  const bad = sizedInput([row('test/a.test.mjs', LINE_CAP + 1), row('lib/a.mjs', 1)])
  bad.diff.files[1] = { path: 'lib/a.mjs', lines: -1 }
  const broken = signalOf(assessMergeConfidence(bad), 'diff.shape')
  assert.equal(broken.band, 'amber', said(broken))
  assert.ok(said(broken).includes(FELL_BACK), said(broken))
  assert.match(said(broken), /no per-file counts/)
})

test('size: a base policy that could not be read counts everything, naming the line cap', () => {
  const files = [row('lib/a.mjs', 1), row('test/a.test.mjs', LINE_CAP + 1)]
  assert.equal(sizeOf(files).band, 'green', 'precondition: with a policy the split is green')
  const entry = sizeOf(files, null)
  assert.equal(entry.band, 'amber', said(entry))
  assert.equal(entry.kind, 'person')
  assert.ok(entry.reason.includes('MERGE_BANDS.maxChangedLinesForMerge'), entry.reason)
  assert.ok(said(entry).includes(FELL_BACK), said(entry))
  assert.match(said(entry), /review policy at the base could not be read/)
})

test('size: a counts-as-source section that could not be read in full counts everything and names the problem', () => {
  const files = [row('lib/a.mjs', 1), row('test/a.test.mjs', LINE_CAP + 1)]
  const problem = '"Counts as Source" item "skills/**" is a pattern, and only a path or a directory prefix is read here'
  const entry = sizeOf(files, { sourcePaths: [], sourceProblems: [problem] })
  assert.equal(entry.band, 'amber', said(entry))
  assert.ok(said(entry).includes(FELL_BACK), said(entry))
  assert.ok(said(entry).includes('skills/**'), said(entry))

  const fine = sizeOf(files, { sourcePaths: ['skills'], sourceProblems: [] })
  assert.equal(fine.band, 'green', said(fine))

  // The section's problem is the size signal's alone: the human-paths signal reads policy.problems.
  const humanOf = policy => signalOf(assessMergeConfidence(sizedInput(files, policy)), 'policy.humanPaths')
  const withProblem = humanOf({ sourcePaths: [], sourceProblems: [problem] })
  const without = humanOf({ sourcePaths: ['skills'], sourceProblems: [] })
  assert.deepEqual(withProblem, without)
  assert.ok(!said(withProblem).includes('skills/**'), said(withProblem))
})

test('size: the counts-as-source list moves the size signal and no other', () => {
  const files = [row('skills/a/SKILL.md', LINE_CAP + 1), row('lib/a.mjs', 1)]
  const listed = assessMergeConfidence(sizedInput(files, { sourcePaths: ['skills'] }))
  const unlisted = assessMergeConfidence(sizedInput(files, { sourcePaths: [] }))
  assert.notEqual(
    signalOf(listed, 'diff.shape').band,
    signalOf(unlisted, 'diff.shape').band,
    'precondition: the list decides the size band of this diff'
  )
  const others = result => result.signals.filter(s => s.id !== 'diff.shape')
  assert.ok(others(listed).length > 0)
  assert.deepEqual(others(listed), others(unlisted))
})

test('size: another section’s problem, and an absent policy, leave the classes alone', () => {
  const files = [row('lib/a.mjs', 1), row('test/a.test.mjs', LINE_CAP + 1)]
  const other = sizeOf(files, {
    problems: ['"Always Human Review" block has content but no path list items (`- path`); no paths declared'],
    sourceProblems: []
  })
  assert.equal(other.band, 'green', said(other))
  assert.doesNotMatch(said(other), new RegExp(FELL_BACK))

  // A base with no REVIEW.md: the empty list, no problem.
  const absentFile = sizeOf(files, { humanPaths: [], problems: [], sourcePaths: [], sourceProblems: [] })
  assert.equal(absentFile.band, 'green', said(absentFile))
  assert.doesNotMatch(said(absentFile), new RegExp(FELL_BACK))

  // A hand-built policy of the older shape, with neither key, is the empty list.
  const input = sizedInput(files)
  delete input.reviewPolicy.sourcePaths
  delete input.reviewPolicy.sourceProblems
  assert.equal(signalOf(assessMergeConfidence(input), 'diff.shape').band, 'green')
})

// --- the block's table rows (design D16, D17) ---------------------------------------

const rowOf = (text, id) => text.split('\n').find(line => line.startsWith(`| \`${id}\` |`))
const cellSpansOf = rowText => rowText.split(' | ').slice(-1)[0].replace(/ \|$/, '').split('<br>')

test('block rows: a signal with many evidence lines keeps fewer, ending with how many it left out and --json', () => {
  const result = assessMergeConfidence(fixture('all-observable-green'))
  const target = result.signals.find(s => s.id === 'conformance.living')
  const many = Array.from({ length: 200 }, (_, i) => `living line ${i}`)
  target.evidence = [...many]

  const text = blockOf(result)
  const spans = cellSpansOf(rowOf(text, 'conformance.living'))
  assert.ok(!/living line/.test(spans[0]), `the reason is kept first: ${spans[0]}`)
  const kept = spans.filter(span => /living line \d+/.test(span))
  const cut = spans[spans.length - 1]
  assert.ok(cut.includes('left out') && cut.includes('--json'), cut)
  assert.ok(kept.length < many.length, 'the row kept every line')
  assert.ok(kept.length > 0, 'the row kept no evidence line')
  const stated = Number(cut.match(/(\d+)/)[1])
  assert.equal(kept.length + stated, many.length, cut)
  // Kept in the signal's own order: the first lines.
  kept.forEach((span, i) => assert.equal(span, `\`living line ${i}\``))

  assert.equal(target.evidence.length, many.length, 'the assessment still holds every line')
  assert.equal(count(text, '<details>'), 1)
  assert.equal(count(text, '</details>'), 1)
})

test('block rows: a signal with two evidence lines is printed whole, with no left-out line', () => {
  const result = assessMergeConfidence(fixture('all-observable-green'))
  const target = result.signals.find(s => s.id === 'drift.stale')
  target.evidence = ['first drift line', 'second drift line']
  const spans = cellSpansOf(rowOf(blockOf(result), 'drift.stale'))
  assert.ok(spans.some(span => span.includes('first drift line')))
  assert.ok(spans.some(span => span.includes('second drift line')))
  assert.ok(!spans.some(span => span.includes('left out')), spans.join(' / '))
})

// --- the docs say what the size signal reads ----------------------------------------

const docAt = rel => readFileSync(join(ROOT, rel), 'utf8')

test('size docs: docs/15 names the three classes in the diff.shape row and the Counts as Source list', () => {
  const row15 = page().split('\n').find(line => line.startsWith('| `diff.shape`'))
  assert.ok(row15, 'docs/15 has no diff.shape row')
  for (const token of ['source', 'test', 'prose']) assert.ok(row15.includes(token), `the diff.shape row lacks "${token}"`)
  assert.ok(page().includes('Counts as Source'), 'docs/15 does not name Counts as Source')
})

test('size docs: docs/12, docs/07 and docs/04 name the third list', () => {
  const twelve = docAt('docs/12-repository-review-policy.md')
  assert.ok(twelve.includes('## Counts as Source'), 'docs/12 does not name ## Counts as Source')
  assert.ok(twelve.includes('diff.shape'), 'docs/12 does not name diff.shape')
  const seven = docAt('docs/07-cli-and-configuration.md')
  const policyRow = seven.split('\n').find(line => line.startsWith('| `interlock review-policy`'))
  assert.ok(policyRow && policyRow.includes('Counts as Source'), 'the docs/07 review-policy row does not name Counts as Source')
  assert.ok(docAt('docs/04-when-it-stops.md').includes('Counts as Source'), 'docs/04 does not name Counts as Source')
})

// --- prose unread: prose a reviewer left unread is a flag on review.ran (spec: review/merge-confidence) ---

const proseEntry = (input, reason, paths) => ({ input, reason, paths })
const DOCS_PROSE = [{ dimension: 'technical-lead', entries: [proseEntry('docs edits', 'prose-only edits, not opened', ['docs/04-when-it-stops.md'])] }]

/** The all-green review input with `proof` changed by `over`, and the dimensions it names. */
function proseReviewed(over, dimensions = ['qa', 'typescript']) {
  const input = fixture('all-observable-green')
  input.review.dimensions = { ...input.review.dimensions, selected: dimensions, ran: dimensions }
  input.review.proof = { ...input.review.proof, dimensions, ...over }
  return input
}
const ranOf = input => signalOf(assessMergeConfidence(input), 'review.ran')

test('prose unread: a proven review with prose left unread is green and flagged, and scores below the same input without', () => {
  const result = assessMergeConfidence(proseReviewed({ proseUnread: DOCS_PROSE }))
  const entry = signalOf(result, 'review.ran')
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, ['prose-unread'])
  assert.ok(FLAGS.includes('prose-unread'))
  assert.ok(said(entry).includes('prose left unread: technical-lead: docs/04-when-it-stops.md (prose-only edits, not opened)'), said(entry))
  assert.match(entry.reason, /technical-lead/)
  assert.doesNotMatch(entry.reason, /recorded domain or blast-radius skip/, 'a prose skip is not read as a recorded skip')
  const plain = assessMergeConfidence(proseReviewed({}))
  assert.equal(result.verdict, plain.verdict)
  assert.equal(result.worstBand, plain.worstBand)
  assert.ok(result.score < plain.score, `${result.score} is not below ${plain.score}`)
})

test('prose unread: an unread input beside it still reads amber, and the flag stays', () => {
  const entry = ranOf(
    proseReviewed({
      proven: false,
      reason: 'gaps in coverage',
      unread: [{ dimension: 'technical-lead', entries: [{ input: 'delta specs', reason: 'not opened' }] }],
      proseUnread: DOCS_PROSE
    })
  )
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'evidence')
  assert.deepEqual(entry.flags, ['prose-unread'])
  assert.ok(said(entry).includes('unread: technical-lead: delta specs (not opened)'), said(entry))
  assert.ok(said(entry).includes('prose left unread: technical-lead: docs/04-when-it-stops.md'), said(entry))
})

test('prose unread: several dimensions and entries are joined in a fixed order', () => {
  const entry = ranOf(
    proseReviewed(
      {
        proseUnread: [
          { dimension: 'language', entries: [proseEntry('README', 'not opened', ['README.md'])] },
          {
            dimension: 'technical-lead',
            entries: [
              proseEntry('docs a and b', 'prose-only edits, not opened', ['docs/a.md', 'docs/b.md']),
              proseEntry('docs c', 'not opened', ['docs/c.md'])
            ]
          }
        ]
      },
      ['language', 'technical-lead']
    )
  )
  assert.deepEqual(entry.evidence.filter(line => line.startsWith('prose left unread:')), [
    'prose left unread: language: README.md (not opened)',
    'prose left unread: technical-lead: docs/a.md, docs/b.md (prose-only edits, not opened); docs/c.md (not opened)'
  ])
  assert.ok(entry.reason.endsWith('; prose left unread by language, technical-lead'), entry.reason)
})

test('prose unread: guard: a record with no such list, or one that is not a list, raises no flag', () => {
  for (const over of [{}, { proseUnread: 'docs/a.md' }, { proseUnread: null }, { proseUnread: [] }]) {
    const entry = ranOf(proseReviewed(over))
    assert.equal(entry.band, 'green', JSON.stringify(over))
    assert.deepEqual(entry.flags, [], JSON.stringify(over))
  }
})

test('prose unread: guard: a carried dimension\'s prose-only entry reaches neither list, so the ran signal carries no flag', () => {
  const entry = ranOf(proseReviewed({ carried: ['technical-lead'], unread: [], proseUnread: [] }, ['language']))
  assert.equal(entry.band, 'green')
  assert.deepEqual(entry.flags, [])
})

test('prose unread: a file that is prose by its extension alone is green with the flag until the base lists it, then amber with none', () => {
  const req = proseEntry('the requirements', 'not opened', ['requirements.txt'])
  const apart = ranOf(proseReviewed({ proseUnread: [{ dimension: 'technical-lead', entries: [req] }] }))
  assert.equal(apart.band, 'green')
  assert.deepEqual(apart.flags, ['prose-unread'])
  const listed = ranOf(
    proseReviewed({ proven: false, reason: 'gaps in coverage', unread: [{ dimension: 'technical-lead', entries: [req] }], proseUnread: [] })
  )
  assert.equal(listed.band, 'amber')
  assert.deepEqual(listed.flags, [])
})

test('prose unread: the flag has its row under the flags table, naming review.ran', () => {
  assert.ok(FLAGS.includes('prose-unread'))
  const row = readFileSync(DELIVERY_PAGE, 'utf8').split('\n').find(line => line.startsWith('| `prose-unread` |'))
  assert.ok(row, 'docs/15 has no flag row for prose-unread')
  assert.ok(row.includes('`review.ran`'), row)
})

// --- prose unread docs: the three pages that name the rule ------------------------------

const proseDoc = name => readFileSync(join(ROOT, 'docs', name), 'utf8')
/** The lines from the heading that starts with `head` up to the next heading of the same or a higher level. */
function proseDocSection(text, head) {
  const lines = text.split('\n')
  const start = lines.findIndex(line => line.startsWith(head))
  assert.ok(start > -1, `no heading starts with ${head}`)
  const level = head.match(/^#+/)[0].length
  const rest = lines.slice(start + 1)
  const end = rest.findIndex(line => new RegExp(`^#{1,${level}} `).test(line))
  return rest.slice(0, end === -1 ? rest.length : end).join('\n')
}

test('prose unread docs: docs/15 names the flag on the review.ran row and the rule in the proof section', () => {
  const text = proseDoc('15-merge-confidence.md')
  const row = text.split('\n').find(line => line.startsWith('| `review.ran` |'))
  assert.ok(row, 'docs/15 has no review.ran row')
  assert.ok(row.includes('prose-unread'), 'the review.ran row does not name prose-unread')
  const section = proseDocSection(text, '### The proof of coverage')
  for (const token of ['proseUnread', '`paths`', '`openspec/`', '`.claude/`', 'Counts as Source']) {
    assert.ok(section.includes(token), `the proof section of docs/15 does not name ${token}`)
  }
})

test('prose unread docs: docs/07 names paths, proseUnread and the prose left unread line', () => {
  const section = proseDocSection(proseDoc('07-cli-and-configuration.md'), '### The proof of coverage: ')
  for (const token of ['`paths`', 'proseUnread', 'prose left unread']) {
    assert.ok(section.includes(token), `the proof section of docs/07 does not name ${token}`)
  }
})

test('prose unread docs: docs/12 names the proof of coverage in its Counts as Source row', () => {
  const row = proseDoc('12-repository-review-policy.md').split('\n').find(line => line.startsWith('| **`## Counts as Source` paths**'))
  assert.ok(row, 'docs/12 has no Counts as Source row')
  assert.ok(row.includes('proof of coverage'), row)
})

// --- suite four: the lint and the build join the suite signal (spec: review/merge-confidence) ---

test('suite four: a failed lint is amber, needing a fix, never red, and its reason names the lint', () => {
  for (const name of ['lint-failed', 'lint-not-run']) {
    const result = assessMergeConfidence(fixture(name))
    const entry = signalOf(result, 'verify.suite')
    assert.equal(entry.band, 'amber', name)
    assert.equal(entry.kind, 'finding', `${name}: a fix clears it`)
    assert.match(said(entry), /lint/, name)
    assert.equal(result.verdict, 'HUMAN', name)
  }
  assert.match(signalOf(assessMergeConfidence(fixture('lint-failed')), 'verify.suite').reason, /lint failed/)
})

test('suite four: a failed build is red, needing a fix, BLOCK, and the evidence names the build and its exit code', () => {
  const input = fixture('build-failed')
  assert.equal(input.verify.halt, true, 'precondition: the final gate halted on the build')
  const result = assessMergeConfidence(input)
  const entry = signalOf(result, 'verify.suite')
  assert.equal(entry.band, 'red')
  assert.equal(entry.kind, 'finding')
  assert.equal(result.verdict, 'BLOCK')
  assert.match(said(entry), /build failed/)
  assert.match(said(entry), /exit 2/)
})

test('suite four: a project with no lint command or no build command reads MERGE, flagged, and scores strictly below the all-green input', () => {
  const green = assessMergeConfidence(fixture('all-observable-green'))
  assert.equal(green.score, MERGE_BANDS.ceiling.green)
  for (const [name, flag] of [['lint-no-command', 'no-lint'], ['build-no-command', 'no-build']]) {
    const result = assessMergeConfidence(fixture(name))
    const entry = signalOf(result, 'verify.suite')
    assert.equal(result.verdict, 'MERGE', name)
    assert.equal(entry.band, 'green', name)
    assert.deepEqual(entry.flags, [flag], name)
    assert.ok(result.score < green.score, `${name}: ${result.score} is not below ${green.score}`)
    assert.equal(result.score, expectedScore('green', GATING_IDS.length - 1, GATING_IDS.length), `${name} score`)
    assert.match(said(entry), new RegExp(flag === 'no-lint' ? 'lint' : 'build'), name)
  }
})

test('suite four: a build planned and not reported, and a verdict that predates the two results, each read unobserved and name the build', () => {
  const planned = assessMergeConfidence(fixture('build-no-result'))
  const plannedEntry = signalOf(planned, 'verify.suite')
  assert.equal(plannedEntry.band, 'unobserved')
  assert.match(plannedEntry.reason, /build/)
  assert.match(plannedEntry.reason, /no result was reported/)
  assert.equal(planned.verdict, 'HUMAN')

  const older = fixture('verdict-before-lint-and-build')
  assert.ok(!('lint' in older.verify) && !('build' in older.verify), 'precondition: neither field is present')
  assert.ok(!older.verify.skipped.some(s => s.kind === 'build'), 'precondition: no build skip entry')
  const olderResult = assessMergeConfidence(older)
  const olderEntry = signalOf(olderResult, 'verify.suite')
  assert.equal(olderEntry.band, 'unobserved')
  assert.match(olderEntry.reason, /build/)
  assert.match(olderEntry.reason, /records neither a result nor a skip/)
  assert.equal(olderResult.verdict, 'HUMAN')
  assert.notEqual(olderEntry.band, 'green', 'an older verdict cannot say whether there was a build to run')
})

test('suite four: a verdict that predates the two results tells the reader to verify the head again (PR #46 review, F-0cba4cf8)', () => {
  const entry = signalOf(assessMergeConfidence(fixture('verdict-before-lint-and-build')), 'verify.suite')
  assert.equal(entry.band, 'unobserved')
  assert.match(entry.reason, /verify the head again/)
  assert.doesNotMatch(signalOf(assessMergeConfidence(fixture('build-no-result')), 'verify.suite').reason, /verify the head again/)
})

test('suite four: the worst of four holds the signal and every flag is still reported', () => {
  const entry = signalOf(assessMergeConfidence(fixture('lint-failed-no-typecheck-no-build')), 'verify.suite')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'finding')
  assert.match(entry.reason, /lint/)
  assert.deepEqual(entry.flags, ['no-typecheck', 'no-build'])
})

test('suite four: a lint the caller turned off is amber, needing more evidence, and carries no flag', () => {
  const result = assessMergeConfidence(fixture('lint-disabled-by-caller'))
  const entry = signalOf(result, 'verify.suite')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'evidence')
  assert.deepEqual(entry.flags, [])
  assert.match(entry.reason, /lint/)
  assert.match(entry.reason, /disabled-by-caller/)
  assert.equal(result.verdict, 'HUMAN')
})

test('suite four: docs/15 names the lint and the build on the verify.suite row and has a row for each flag', () => {
  const text = proseDoc('15-merge-confidence.md')
  const lines = text.split('\n')
  const row = lines.find(line => line.startsWith('| `verify.suite` |'))
  assert.ok(row, 'docs/15 has no verify.suite row')
  for (const token of ['lint', 'build', 'no-lint', 'no-build']) assert.ok(row.includes(token), `the verify.suite row does not name ${token}`)
  for (const flag of ['no-lint', 'no-build']) {
    const flagRow = lines.find(line => line.startsWith(`| \`${flag}\` |`))
    assert.ok(flagRow, `docs/15 has no row for ${flag}`)
    assert.ok(flagRow.includes('verify.suite'), `the ${flag} row does not name verify.suite`)
  }
})

test('suite four: docs/07 names both flags in its flags sentence and both results on its --verify row', () => {
  const text = proseDoc('07-cli-and-configuration.md')
  const flags = text.split('\n').find(line => line.startsWith('**Flags.** The published list is'))
  assert.ok(flags, 'docs/07 has no flags sentence')
  for (const flag of FLAGS) assert.ok(flags.includes(`\`${flag}\``), `the flags sentence does not name ${flag}`)
  const verifyRow = text.split('\n').find(line => line.startsWith('| `--verify <file>` |'))
  assert.ok(verifyRow, 'docs/07 has no --verify row')
  for (const field of ['lint', 'build']) assert.ok(verifyRow.includes(`\`${field}\``), `the --verify row does not name the ${field} field`)
})

// --- a misnamed artifact heading at the base leaves policy.humanPaths as it was -------

/** A base commit on `target` holding `policy` as REVIEW.md; `feature` adds one source file. */
function policyBaseRepo(sub, policy) {
  const root = join(scratch, sub)
  mkdirSync(root, { recursive: true })
  git(root, 'init', '-q', '-b', 'target')
  commit(root, { ...cliChangeFiles(), 'REVIEW.md': policy }, 'base')
  git(root, 'checkout', '-q', '-b', 'feature')
  commit(root, { [CLI_SOURCE]: 'export const catalogue = () => []\n' }, 'the run’s commit')
  return { root }
}

test('a base REVIEW.md with a misnamed artifact heading gives policy.humanPaths the band it gives without it, and its problems do not name the heading', () => {
  const human = '## Always Human Review\n- lib/release/\n'
  const plain = policyBaseRepo('artifact-heading-plain', human)
  const misnamed = policyBaseRepo('artifact-heading-misnamed', `${human}\n## Artifact Lenses\n- agentic-harness\n`)

  const without = signalOf(assessed(plain, '--base', 'target').out, 'policy.humanPaths')
  const withHeading = signalOf(assessed(misnamed, '--base', 'target').out, 'policy.humanPaths')
  assert.equal(without.band, 'green', said(without))
  assert.equal(withHeading.band, without.band, said(withHeading))
  assert.deepEqual(withHeading.flags, without.flags)
  assert.doesNotMatch(said(withHeading), /Artifact Lenses/, said(withHeading))

  // The policy parsed at that base does report the heading.
  const parsed = JSON.parse(cli(['review-policy', '--root', misnamed.root, '--base', 'target', '--json']).stdout)
  assert.ok(parsed.problems.some(problem => problem.includes('Artifact Lenses')), parsed.problems.join(' | '))
})

// =============================================================================
// PR #54 review fixes to the dependency signal (change
// declare-new-dependencies-in-the-design, tasks §4): the vendored local target
// (M11), test-path manifests (B4), the cap on names judged (M4), one-line
// evidence (M12), a `./` changed path (B10), a renamed manifest (M14) and the
// base side read at the merge base (M13).
// =============================================================================

const DEP_TIME_BOUND_MS = 1000

test('diff.dependencies: a local entry whose target is under vendor/ is amber, naming the entry and the vendored path (M11)', () => {
  const result = assessMergeConfidence(fixture('dependencies-local-vendored'))
  const entry = signalOf(result, 'diff.dependencies')
  assert.equal(entry.band, 'amber', entry.reason)
  assert.equal(entry.kind, 'person')
  assert.deepEqual(entry.flags, [])
  for (const token of [/wrapper/, /file:vendor\/wrapper/, /points into a vendored path/, /does not read/]) {
    assert.match(entry.reason, token)
  }
  assert.doesNotMatch(said(entry), /is local/)
  assert.notEqual(result.verdict, 'MERGE')
})

test('diff.dependencies: a fixture project’s manifest under a test path is green, counted and not read (B4)', () => {
  const entry = signalOf(assessMergeConfidence(fixture('dependencies-test-path')), 'diff.dependencies')
  assert.equal(entry.band, 'green', entry.reason)
  assert.deepEqual(entry.flags, [])
  assert.ok(entry.evidence.includes('1 dependency file(s) under a test or fixture path, not read'), said(entry))
})

test('diff.dependencies: a lockfile under a test path is counted and raises no lockfile-only flag (B4)', () => {
  const entry = signalOf(
    assessMergeConfidence(dependencyInput({ paths: ['test/fixtures/app/package-lock.json'], dependencies: depFacts([]) })),
    'diff.dependencies'
  )
  assert.equal(entry.band, 'green', entry.reason)
  assert.deepEqual(entry.flags, [])
  assert.match(said(entry), /under a test or fixture path, not read/)
})

test('diff.dependencies: more added names in one manifest than LIMITS.maxDependencyNamesJudged judges none and reads amber with the count (M4)', () => {
  const count = LIMITS.maxDependencyNamesJudged + 1
  const added = Array.from({ length: count }, (_, i) => depEntry(`pkg-${i}`, '1.0.0'))
  const entry = signalOf(
    assessMergeConfidence(dependencyInput({ paths: ['package.json'], dependencies: depFacts([depRead('package.json', 'npm', added)]) })),
    'diff.dependencies'
  )
  assert.equal(entry.band, 'amber', entry.reason)
  assert.equal(entry.kind, 'person')
  assert.ok(entry.reason.includes(String(count)), entry.reason)
  assert.match(entry.reason, /LIMITS\.maxDependencyNamesJudged/)
  assert.match(entry.reason, /none were judged/)
  assert.doesNotMatch(said(entry), /is not declared/)
})

test('diff.dependencies: LIMITS.maxDependencyNamesJudged names against a 300 KB design are each judged, under the time bound (M4)', () => {
  const count = LIMITS.maxDependencyNamesJudged
  const rows = ['## Decisions', '']
  for (let i = 0, size = 0; size < 300_000; i++) {
    const row = `| pkg-${i % count} | 1.${i % count}.0 | filler for the declaration table, row ${i} |`
    rows.push(row)
    size += row.length + 1
  }
  const added = Array.from({ length: count }, (_, i) => depEntry(`pkg-${i}`, `1.${i}.0`))
  const input = dependencyInput({
    paths: ['package.json'],
    dependencies: depFacts([depRead('package.json', 'npm', added)]),
    design: rows.join('\n')
  })
  const started = performance.now()
  const entry = signalOf(assessMergeConfidence(input), 'diff.dependencies')
  const took = performance.now() - started
  assert.ok(took < DEP_TIME_BOUND_MS, `the assessment took ${Math.round(took)} ms, over ${DEP_TIME_BOUND_MS} ms`)
  assert.equal(entry.band, 'green', entry.reason)
  assert.match(entry.reason, /every added name is declared at its exact version/)
})

test('diff.dependencies: a name holding a line break, an ESC and a bidi override prints on one line, in the text and the markdown (M12)', () => {
  const forged = 'evil\nMERGE CONFIDENCE MERGE \u001b[31mred\u202ex'
  const result = assessMergeConfidence(
    dependencyInput({ paths: ['package.json'], dependencies: depFacts([depRead('package.json', 'npm', [depEntry(forged, '3.23.8')])]) })
  )
  const entry = signalOf(result, 'diff.dependencies')
  assert.equal(entry.band, 'amber', entry.reason)
  for (const line of [entry.reason, ...entry.evidence]) {
    assert.doesNotMatch(line, /[\u0000-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/, JSON.stringify(line))
  }
  const text = formatMergeConfidence(result)
  assert.doesNotMatch(text, /\u001b/)
  assert.doesNotMatch(text, /\u202e/)
  assert.ok(!text.split('\n').some(line => line.startsWith('MERGE CONFIDENCE MERGE')), 'the name forged a line of the text form')
  const markdown = formatMergeConfidenceMarkdown(result, { head: { sha: 'a'.repeat(40) }, base: { ref: 'origin/main', sha: 'b'.repeat(40) }, excluded: [] })
  assert.doesNotMatch(markdown, /[\u001b\u202e]/)
  assert.ok(!markdown.split('\n').some(line => line.startsWith('MERGE CONFIDENCE MERGE')), 'the name forged a line of the markdown')
})

test('inertSpan folds C0 and C1 controls and bidi marks into spaces (M12)', () => {
  assert.equal(inertSpan('a\u001bb\u0085c\u202ed\u2066e\u200ff\tg'), '`a b c d e f g`')
})

test('diff.dependencies: a changed path written with a leading ./ is the manifest the gather read (B10)', () => {
  const entry = signalOf(
    assessMergeConfidence(dependencyInput({ paths: ['./package.json'], dependencies: depFacts([depRead('package.json', 'npm', [])]) })),
    'diff.dependencies'
  )
  assert.equal(entry.band, 'green', entry.reason)
  assert.match(entry.reason, /no name was added/)
})

test('diff.dependencies: a renamed manifest stands for its old path too, and the evidence says so (M14)', () => {
  const moved = { ...depRead('app/package.json', 'npm', []), from: 'svc/package.json' }
  const entry = signalOf(
    assessMergeConfidence(dependencyInput({ paths: ['svc/package.json', 'app/package.json'], dependencies: depFacts([moved]) })),
    'diff.dependencies'
  )
  assert.equal(entry.band, 'green', entry.reason)
  assert.match(said(entry), /renamed from svc\/package\.json/)
  assert.doesNotMatch(said(entry), /did not read/)
})

// --- the command, in a real repository (M13, M14) ---------------------------------------

const npmText = deps => `${JSON.stringify({ name: 'app', dependencies: deps }, null, 2)}\n`

/** A target with the change and a package.json, and a feature branch off it. */
function dependencyRepo(sub, manifest) {
  const root = join(scratch, sub)
  mkdirSync(root, { recursive: true })
  git(root, 'init', '-q', '-b', 'target')
  commit(root, { ...cliChangeFiles(), ...manifest }, 'base')
  git(root, 'checkout', '-q', '-b', 'feature')
  return { root }
}

test('merge-confidence --base reads a manifest’s base side at the merge base, so a name the target dropped after the fork is not added (M13)', () => {
  const repo = dependencyRepo('deps-moved-target', { 'package.json': npmText({ left: '1.0.0', old: '2.0.0' }) })
  commit(repo.root, { 'package.json': npmText({ left: '1.0.1', old: '2.0.0' }) }, 'bump left')
  git(repo.root, 'checkout', '-q', 'target')
  commit(repo.root, { 'package.json': npmText({ left: '1.0.0' }) }, 'the target drops old')
  git(repo.root, 'checkout', '-q', 'feature')
  const entry = signalOf(assessed(repo, '--base', 'target').out, 'diff.dependencies')
  assert.equal(entry.band, 'green', `${entry.reason}\n${entry.evidence.join('\n')}`)
  assert.match(entry.reason, /no name was added/)
})

test('merge-confidence --base reads a moved package.json against its old path, so no name it already held is added (M14)', () => {
  const repo = dependencyRepo('deps-renamed', { 'svc/package.json': npmText({ left: '1.0.0', right: '2.0.0' }) })
  mkdirSync(join(repo.root, 'app'), { recursive: true })
  git(repo.root, 'mv', 'svc/package.json', 'app/package.json')
  git(repo.root, 'commit', '-q', '-m', 'move the manifest')
  const entry = signalOf(assessed(repo, '--base', 'target').out, 'diff.dependencies')
  assert.equal(entry.band, 'green', `${entry.reason}\n${entry.evidence.join('\n')}`)
  assert.match(said(entry), /app\/package\.json: renamed from svc\/package\.json/)
})

// --- one reading of size, shared by the signals and the change tier (change record-the-tier-and-lane-a-change-would-take, task 1.6) ---
//
// The count of the source class and the always-human prefix test move out of `diff.shape` and
// `policy.humanPaths` into two exported helpers, so the change tier reads what the signals read.
// The helpers are read through a namespace import, so a missing export fails its own test by name.
//
//   sourceCountOf(diff, policy) -> { lines, files, reason }
//     the source class's changed lines and files; `{ lines: null, files: null, reason }` when the
//     classes cannot be told apart (no per-file counts, no policy, or a Counts as Source problem).
//   touchedHumanPaths(policy, changedPaths) -> [{ path, under }]
//     each changed path that falls under a prefix the policy lists, with the canonical prefix.
//
// The guard tests pin that the two signals' results are what they are today.

import * as sharedReading from '../../lib/merge-confidence.mjs'

const helper = name => {
  assert.equal(typeof sharedReading[name], 'function', `lib/merge-confidence.mjs exports ${name}`)
  return sharedReading[name]
}

test('shared size reading — the source count helper returns the lines and files the diff-shape evidence states', () => {
  const sourceCountOf = helper('sourceCountOf')
  const files = [
    row('lib/a.mjs', 3),
    row('lib/b.mjs', 4),
    row('test/spine/a.test.mjs', LINE_CAP + 1),
    row('docs/note.md', 7)
  ]
  const input = sizedInput(files)
  const counted = sourceCountOf(input.diff, input.reviewPolicy)
  assert.equal(counted.lines, 7)
  assert.equal(counted.files, 2)
  assert.equal(counted.reason, null)
  // The same figures, as the signal's own evidence line states them.
  const entry = signalOf(assessMergeConfidence(input), 'diff.shape')
  assert.ok(lineOf(entry, 'source').includes(`${counted.lines} changed line(s) in ${counted.files} file(s)`), said(entry))
})

test('shared size reading — the source count helper follows the policy counts-as-source list', () => {
  const sourceCountOf = helper('sourceCountOf')
  const files = [row('scripts/build.sh', 5), row('lib/a.mjs', 2), row('docs/a.md', 9)]
  const plain = sizedInput(files)
  const listed = sizedInput(files, { sourcePaths: ['docs'] })
  const a = sourceCountOf(plain.diff, plain.reviewPolicy)
  const b = sourceCountOf(listed.diff, listed.reviewPolicy)
  assert.ok(b.lines > a.lines, 'a listed prefix moves its files into the source class')
  const entry = signalOf(assessMergeConfidence(listed), 'diff.shape')
  assert.ok(lineOf(entry, 'source').includes(`${b.lines} changed line(s) in ${b.files} file(s)`), said(entry))
})

test('shared size reading — the source count helper gives a reason and no counts when the classes cannot be told apart', () => {
  const sourceCountOf = helper('sourceCountOf')
  const noRows = sizedInput([row('lib/a.mjs', 3)])
  delete noRows.diff.files
  const noRowsRead = sourceCountOf(noRows.diff, noRows.reviewPolicy)
  assert.equal(noRowsRead.lines, null)
  assert.equal(noRowsRead.files, null)
  assert.match(noRowsRead.reason, /per-file counts/)

  const noPolicy = sizedInput([row('lib/a.mjs', 3)], null)
  const noPolicyRead = sourceCountOf(noPolicy.diff, noPolicy.reviewPolicy)
  assert.equal(noPolicyRead.lines, null)
  assert.ok(noPolicyRead.reason, 'a missing policy carries a reason')

  const problem = sizedInput([row('lib/a.mjs', 3)], { sourceProblems: ['the section is malformed'] })
  const problemRead = sourceCountOf(problem.diff, problem.reviewPolicy)
  assert.equal(problemRead.lines, null)
  assert.equal(problemRead.files, null)
  assert.ok(problemRead.reason.includes('the section is malformed'), problemRead.reason)
  // The signal over the same input keeps its fallback to the totals.
  assert.ok(said(signalOf(assessMergeConfidence(problem), 'diff.shape')).includes(FELL_BACK))
})

test('shared size reading — the always-human helper returns the paths and prefixes the signal evidence states', () => {
  const touchedHumanPaths = helper('touchedHumanPaths')
  const input = fixture('policy-listed-path-touched')
  const hits = touchedHumanPaths(input.reviewPolicy, input.changedPaths)
  assert.deepEqual(hits, [{ path: 'lib/release/publish.mjs', under: 'lib/release' }])
  const entry = signalOf(assessMergeConfidence(input), 'policy.humanPaths')
  assert.ok(said(entry).includes(hits[0].path), said(entry))
  assert.ok(said(entry).includes(`${hits[0].under}/`), said(entry))

  const green = fixture('all-observable-green')
  assert.deepEqual(touchedHumanPaths(green.reviewPolicy, green.changedPaths), [])
  assert.deepEqual(touchedHumanPaths({ humanPaths: [] }, ['lib/a.mjs']), [])
})

test('shared size reading — guard: the diff.shape result over the green fixture and the sized fixtures is what it is today', () => {
  const green = signalOf(assessMergeConfidence(fixture('all-observable-green')), 'diff.shape')
  assert.equal(green.band, 'green')
  assert.equal(
    green.reason,
    '120 changed line(s) and 2 changed file(s), at or under MERGE_BANDS.maxChangedLinesForMerge = 400 and MERGE_BANDS.maxChangedFilesForMerge = 20'
  )
  assert.deepEqual(green.evidence, [
    '120 changed line(s) (added plus deleted), 2 changed file(s)',
    'every changed line and file was counted: the diff carries no per-file counts'
  ])
  const over = sizeOf([row('lib/a.mjs', LINE_CAP + 1)])
  assert.equal(over.band, 'amber')
  assert.equal(over.kind, 'person')
  assert.ok(over.reason.includes(`${LINE_CAP + 1} source line(s) exceed MERGE_BANDS.maxChangedLinesForMerge = ${LINE_CAP}`), over.reason)
  assert.ok(lineOf(over, 'source').includes('counted toward the caps'))
})

test('shared size reading — guard: the policy.humanPaths result is what it is today', () => {
  const green = signalOf(assessMergeConfidence(fixture('all-observable-green')), 'policy.humanPaths')
  assert.equal(green.band, 'green')
  assert.equal(green.reason, 'no changed path falls under the 1 always-human-review path(s) listed at origin/main')
  assert.deepEqual(green.evidence, [
    'always-human-review paths read from origin/main: lib/release',
    '2 changed path(s), none under a listed path'
  ])
  const touched = signalOf(assessMergeConfidence(fixture('policy-listed-path-touched')), 'policy.humanPaths')
  assert.equal(touched.band, 'amber')
  assert.equal(touched.kind, 'person')
  assert.equal(
    touched.reason,
    'lib/release/publish.mjs falls under lib/release/, listed under Always Human Review in origin/main REVIEW.md'
  )
})


// =============================================================================
// informational signals — verify.probe and run.evidence
// (spec: review/merge-confidence, "The probe signal SHALL report ... and SHALL carry no band" and
// "The run-evidence signal SHALL report how many changed paths a record covers ...")
//
// Both are registered after plan.fidelity with `gating` false: each reports a reason and evidence
// lines, carries no band and no kind, and never enters the verdict, the score or the driving list.
// The fixtures are the all-observable-green input plus a `probe` or a `runEvidence`.
// =============================================================================

const GREEN_SCORE = () => assessMergeConfidence(fixture('all-observable-green')).score

// Pins "Every registered signal SHALL appear in the output in a fixed order".
test('informational signals — the registry ends plan.fidelity, verify.probe, run.evidence, verify.proof, and the gating count is what it was', () => {
  const ids = SIGNALS.map(s => s.id)
  assert.deepEqual(ids.slice(-4), ['plan.fidelity', 'verify.probe', 'run.evidence', 'verify.proof'])
  assert.deepEqual(ids, SPEC_ORDER)
  assert.deepEqual(SIGNALS.filter(s => !s.gating).map(s => s.id), INFORMATIONAL)
  assert.equal(SIGNALS.filter(s => s.gating).length, 19)
  assert.equal(assessMergeConfidence(fixture('all-observable-green')).counts.gating, 19)
})

test('informational signals — a probe that showed red reports a changed test failing at the start commit, naming each file', () => {
  const input = fixture('probe-red-shown')
  const entry = signalOf(assessMergeConfidence(input), 'verify.probe')
  assert.equal(entry.band, null)
  assert.equal(entry.gating, false)
  assert.match(entry.reason, /fail|red/i)
  assert.ok(said(entry).includes('test/widgets/catalogue.test.ts'), said(entry))
  assert.ok(said(entry).includes('test/widgets/control.test.ts'), 'the control is in the evidence')
})

test('informational signals — a probe where every changed test passes says so, names every file, and moves no verdict or score', () => {
  const input = fixture('probe-all-pass')
  const result = assessMergeConfidence(input)
  const entry = signalOf(result, 'verify.probe')
  assert.equal(entry.band, null)
  assert.match(entry.reason, /pass/i)
  assert.match(entry.reason, /without the change|start commit/i)
  for (const file of input.probe.files) assert.ok(said(entry).includes(file.path), `${file.path}: ${said(entry)}`)
  assert.equal(result.verdict, 'MERGE')
  assert.equal(result.score, GREEN_SCORE())
})

test('informational signals — a probe that left files out never says every changed test was run, and counts them in the reason', () => {
  const cause = 'past LIMITS.maxRedProofFiles (32)'
  const all = fixture('probe-all-pass')
  assert.match(signalOf(assessMergeConfidence(all), 'verify.probe').reason, /every test file/, 'nothing left out: every file was run')
  all.probe.leftOut = [{ path: 'test/a.test.ts', cause }, { path: 'test/b.test.ts', cause }]
  const passing = signalOf(assessMergeConfidence(all), 'verify.probe')
  assert.doesNotMatch(passing.reason, /every test file/)
  assert.match(passing.reason, /\b1 changed test file\(s\) that were run all pass\b/)
  assert.match(passing.reason, /\b2 more changed test file\(s\) left out/)
  assert.ok(said(passing).includes('test/b.test.ts'), said(passing))

  const red = fixture('probe-red-shown')
  red.probe.leftOut = [{ path: 'test/a.test.ts', cause }]
  assert.match(signalOf(assessMergeConfidence(red), 'verify.probe').reason, /\b1 more changed test file\(s\) left out/)
})

test('informational signals — what verified means is shown in the text and in the description block, however many paths are not verified', () => {
  const input = fixture('evidence-changed-since')
  input.runEvidence.notVerified = Array.from({ length: 60 }, (_, i) => ({ path: `src/f${i}.ts`, state: 'unrecorded', runId: null }))
  input.runEvidence.counts = { verified: 1, changedSince: 0, unrecorded: 60 }
  const result = assessMergeConfidence(input)
  for (const [name, text] of [['text', formatMergeConfidence(result)], ['markdown', formatMergeConfidenceMarkdown(result)]]) {
    assert.ok(!text.includes('src/f59.ts'), `${name}: the list is past its display bound`)
    assert.match(text, /not that a suite passed/, name)
  }
})

test('informational signals — a probe with no command carries the result’s own reason and says nothing was read', () => {
  const input = fixture('probe-no-command')
  const entry = signalOf(assessMergeConfidence(input), 'verify.probe')
  assert.equal(entry.band, null)
  assert.ok(entry.reason.includes(input.probe.reason), entry.reason)
  assert.match(entry.reason, /nothing/i)
})

test('informational signals — a probe for another head is reported as not for this assessment, naming both, with no reading carried', () => {
  const input = fixture('probe-other-head')
  const entry = signalOf(assessMergeConfidence(input), 'verify.probe')
  assert.equal(entry.band, null)
  assert.match(entry.reason, /another commit|not for this/i)
  assert.ok(said(entry).includes(input.probe.head.slice(0, 7)), said(entry))
  assert.ok(said(entry).includes(input.headSha.slice(0, 7)), said(entry))
  assert.ok(!said(entry).includes('test/widgets/catalogue.test.ts'), 'no file reading is reported')
  // A probe for another change is not for this assessment either.
  const otherChange = fixture('probe-red-shown')
  otherChange.probe.change = 'some-other-change'
  const other = signalOf(assessMergeConfidence(otherChange), 'verify.probe')
  assert.match(other.reason, /another|not for this/i)
  assert.ok(said(other).includes('some-other-change'), said(other))
})

test('informational signals — with no probe the reason says the change was not probed', () => {
  const entry = signalOf(assessMergeConfidence(fixture('all-observable-green')), 'verify.probe')
  assert.equal(entry.band, null)
  assert.equal(entry.kind, null)
  assert.match(entry.reason, /not probed/i)
  assert.ok(entry.evidence.length > 0)
})

test('informational signals — run evidence all verified reports the counts and each counted run with its change', () => {
  const input = fixture('evidence-all-verified')
  const result = assessMergeConfidence(input)
  const entry = signalOf(result, 'run.evidence')
  assert.equal(entry.band, null)
  assert.equal(entry.gating, false)
  assert.equal(entry.kind, null)
  assert.match(said(entry), /verified/)
  assert.ok(said(entry).includes('run-evidence-1'), said(entry))
  assert.ok(said(entry).includes(input.change.name), said(entry))
  assert.ok(said(entry).includes(String(input.runEvidence.counts.verified)), said(entry))
  assert.equal(result.verdict, 'MERGE')
  assert.equal(result.score, GREEN_SCORE())
})

test('informational signals — run evidence with a path changed since names it, and a run whose unit status is not green says so', () => {
  const input = fixture('evidence-changed-since')
  const result = assessMergeConfidence(input)
  const entry = signalOf(result, 'run.evidence')
  assert.equal(entry.band, null)
  assert.match(said(entry), /changed since/)
  assert.ok(said(entry).includes('src/widgets/catalogue.ts'), said(entry))
  assert.ok(said(entry).includes('red-pre-existing'), said(entry))
  assert.equal(result.verdict, 'MERGE', 'an informational signal moves no verdict')
  assert.equal(result.score, GREEN_SCORE())
})

test('informational signals — run evidence with no record says so and reports no path as verified', () => {
  const input = fixture('evidence-none')
  const entry = signalOf(assessMergeConfidence(input), 'run.evidence')
  assert.equal(entry.band, null)
  assert.match(entry.reason, /no .*record/i)
  assert.ok(!/\b[1-9]\d* (?:path\(s\) )?verified/.test(said(entry)), said(entry))
})

test('informational signals — run evidence with a check that could not run says why, and with no base says there is no base', () => {
  const unchecked = fixture('evidence-all-verified')
  unchecked.runEvidence = {
    schema: 'interlock.evidence-check/1',
    base: 'origin/main',
    mergeBase: null,
    head: unchecked.headSha,
    checked: false,
    reason: 'fatal: no merge base on purpose',
    counts: null,
    notVerified: [],
    runs: [],
    unreadable: []
  }
  const notChecked = signalOf(assessMergeConfidence(unchecked), 'run.evidence')
  assert.equal(notChecked.band, null)
  assert.ok(said(notChecked).includes('no merge base on purpose'), said(notChecked))

  const noBase = signalOf(assessMergeConfidence(fixture('all-observable-green')), 'run.evidence')
  assert.equal(noBase.band, null)
  assert.match(noBase.reason, /no base/i)
  assert.ok(noBase.evidence.length > 0)
})

test('informational signals — neither signal enters the driving list, the worst band or the clean share, whatever it reads', () => {
  const base = assessMergeConfidence(fixture('all-observable-green'))
  for (const name of ['probe-red-shown', 'probe-all-pass', 'probe-other-head', 'probe-no-command', 'evidence-all-verified', 'evidence-changed-since', 'evidence-none']) {
    const result = assessMergeConfidence(fixture(name))
    assert.equal(result.verdict, base.verdict, name)
    assert.equal(result.score, base.score, name)
    assert.equal(result.worstBand, base.worstBand, name)
    assert.deepEqual(result.driving, base.driving, name)
    assert.equal(result.counts.clean, base.counts.clean, name)
  }
})

// An input that does not hold together is reported as not read, with why, and never as a reading
// (the Astra review of v1.26.0..HEAD, C1 and C3). `said` is the reason and every evidence line.

const START_PROBE_ID = 'interlock.start-probe/1'
const EVIDENCE_CHECK_ID = 'interlock.evidence-check/1'
const probeEntry = change => {
  const input = fixture(change.from)
  change.edit(input.probe)
  const result = assessMergeConfidence(input)
  return { input, result, entry: signalOf(result, 'verify.probe') }
}
const evidenceEntry = change => {
  const input = fixture(change.from)
  change.edit(input.runEvidence, input)
  const result = assessMergeConfidence(input)
  return { input, result, entry: signalOf(result, 'run.evidence') }
}
const sameVerdictAsGreen = (result, name) => {
  const base = assessMergeConfidence(fixture('all-observable-green'))
  assert.equal(result.verdict, base.verdict, name)
  assert.equal(result.score, base.score, name)
  assert.equal(result.counts.clean, base.counts.clean, name)
}

test('informational signals — the schema ids the two signals accept are the ids their producers write', async () => {
  const { START_PROBE_SCHEMA } = await import('../../lib/verify-probe.mjs')
  const { EVIDENCE_CHECK_SCHEMA } = await import('../../lib/run-evidence.mjs')
  assert.equal(START_PROBE_SCHEMA, START_PROBE_ID)
  assert.equal(EVIDENCE_CHECK_SCHEMA, EVIDENCE_CHECK_ID)
  // Each fixture carries its producer's id and is read: the id is the one the signal accepts.
  assert.match(signalOf(assessMergeConfidence(fixture('probe-all-pass')), 'verify.probe').reason, /every test file/)
  assert.match(signalOf(assessMergeConfidence(fixture('evidence-all-verified')), 'run.evidence').reason, /\b2 of 2 path\(s\) verified/)
})

test('informational signals — a probe that says red shown and ran no file is not read, and reports no failing test', () => {
  const { entry, result } = probeEntry({
    from: 'probe-red-shown',
    edit: p => {
      p.files = []
      p.counts = { red: 0, passes: 0, couldNotRun: 0 }
    }
  })
  assert.equal(entry.band, null)
  assert.match(entry.reason, /not read/i)
  assert.doesNotMatch(said(entry), /fails at the start commit/)
  assert.doesNotMatch(said(entry), /\b0 red of 0\b/)
  sameVerdictAsGreen(result, 'red shown, no file')
})

test('informational signals — a probe whose counts and file list disagree is not read, whichever state it claims', () => {
  const cases = [
    ['red shown, counts say none red', 'probe-red-shown', p => (p.counts = { red: 0, passes: 1, couldNotRun: 0 })],
    ['red shown, the red file is not listed', 'probe-red-shown', p => (p.files[0].reading = 'passes')],
    ['all pass, a listed file is red', 'probe-all-pass', p => (p.files[0].reading = 'red')],
    ['all pass, a file could not run', 'probe-all-pass', p => p.files.push({ path: 'test/b.test.ts', status: 'added', exitCode: null, reading: 'could not run' })],
    ['all pass, more counted than listed', 'probe-all-pass', p => (p.counts = { red: 0, passes: 5, couldNotRun: 0 })],
    ['all pass, no counts', 'probe-all-pass', p => delete p.counts],
    ['all pass, no file list', 'probe-all-pass', p => delete p.files],
    ['all pass, the control failed', 'probe-all-pass', p => (p.control.exitCode = 1)],
    ['all pass, no control', 'probe-all-pass', p => (p.control = null)],
    ['all pass, no head', 'probe-all-pass', p => (p.head = null)],
    ['all pass, no base', 'probe-all-pass', p => (p.base = null)]
  ]
  for (const [name, from, edit] of cases) {
    const { entry, result } = probeEntry({ from, edit })
    assert.equal(entry.band, null, name)
    assert.match(entry.reason, /not read/i, `${name}: ${entry.reason}`)
    assert.doesNotMatch(said(entry), /passes at the start commit|all pass at the start commit|fails at the start commit/, `${name}: ${said(entry)}`)
    assert.ok(!said(entry).includes('test/widgets/catalogue.test.ts'), `${name}: no file reading is carried`)
    sameVerdictAsGreen(result, name)
  }
})

test('informational signals — a probe with an unknown or missing schema is not read, and is never rendered as passing', () => {
  for (const schema of ['interlock.start-probe/2', 'something-else/1', undefined, null, 7]) {
    const { entry, result } = probeEntry({ from: 'probe-all-pass', edit: p => (schema === undefined ? delete p.schema : (p.schema = schema)) })
    const name = `schema ${JSON.stringify(schema)}`
    assert.equal(entry.band, null, name)
    assert.match(entry.reason, /not read/i, `${name}: ${entry.reason}`)
    assert.match(said(entry), /schema/, name)
    assert.ok(said(entry).includes(START_PROBE_ID), `${name}: the id that is read is named`)
    assert.doesNotMatch(said(entry), /passes at the start commit|every test file/, `${name}: ${said(entry)}`)
    sameVerdictAsGreen(result, name)
  }
})

test('informational signals — a probe that names no change is not read when the assessment is of one', () => {
  const { entry } = probeEntry({ from: 'probe-all-pass', edit: p => (p.change = null) })
  assert.match(entry.reason, /not read/i)
  assert.ok(said(entry).includes('add-widget-catalogue'), said(entry))
  assert.doesNotMatch(said(entry), /every test file/)
})

test('informational signals — a probe where some files passed and one could not run counts each reading and never says nothing passed', () => {
  const { entry, result } = probeEntry({
    from: 'probe-all-pass',
    edit: p => {
      p.state = 'could not run'
      p.reason = 'a test file could not be started at the merge base'
      p.files.push({ path: 'test/b.test.ts', status: 'added', exitCode: null, reading: 'could not run' })
      p.counts = { red: 0, passes: 1, couldNotRun: 1 }
    }
  })
  assert.equal(entry.band, null)
  assert.ok(said(entry).includes('test/widgets/catalogue.test.ts: passes'), 'the passing file is still an evidence line')
  assert.doesNotMatch(entry.reason, /nothing was read as red or as passing/, entry.reason)
  assert.match(entry.reason, /\b1 read passes\b/)
  assert.match(entry.reason, /\b1 read could not run\b/)
  assert.match(entry.reason, /no conclusion/)
  assert.doesNotMatch(entry.reason, /every test file|all pass at/)
  sameVerdictAsGreen(result, 'mixed')
})

test('informational signals — run evidence that counts every path verified and lists one that is not is not read', () => {
  const { entry, result } = evidenceEntry({
    from: 'evidence-all-verified',
    edit: e => {
      e.counts = { verified: 5, changedSince: 0, unrecorded: 0 }
      e.notVerified = [{ path: 'src/widgets/left-out.ts', state: 'unrecorded', runId: null }]
    }
  })
  assert.equal(entry.band, null)
  assert.match(entry.reason, /not read/i)
  assert.doesNotMatch(said(entry), /\b5 of 5\b/)
  assert.doesNotMatch(said(entry), /\b5 verified\b/)
  assert.match(said(entry), /\b0 path\(s\) not verified and lists 1\b/)
  sameVerdictAsGreen(result, 'five of five')
})

test('informational signals — run evidence with a wrong schema, another head, another merge base or broken counts is not read', () => {
  const cases = [
    ['unknown schema', e => (e.schema = 'interlock.evidence-check/9'), /schema/],
    ['no schema', e => delete e.schema, /schema/],
    ['another head', e => (e.head = 'dddddddddddddddddddddddddddddddddddddddd'), /ddddddd/],
    ['another merge base', (e, input) => (input.diff = { ...(input.diff || {}), mergeBase: 'bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb' }), /bbbbbbb/],
    ['no counts', e => delete e.counts, /counts/],
    ['a count that is not a number', e => (e.counts.verified = '2'), /counts/],
    ['a negative count', e => (e.counts.unrecorded = -1), /counts/],
    ['fewer listed than counted', e => (e.counts = { verified: 2, changedSince: 1, unrecorded: 0 }), /lists 0/],
    ['no list', e => delete e.notVerified, /list/],
    ['checked is not a boolean', e => (e.checked = 'yes'), /whether the check ran/]
  ]
  for (const [name, edit, why] of cases) {
    const { entry, result } = evidenceEntry({ from: 'evidence-all-verified', edit })
    assert.equal(entry.band, null, name)
    assert.match(entry.reason, /not read/i, `${name}: ${entry.reason}`)
    assert.match(said(entry), why, `${name}: ${said(entry)}`)
    assert.doesNotMatch(said(entry), /\b\d+ of \d+ path\(s\) verified/, `${name}: ${said(entry)}`)
    assert.ok(!said(entry).includes('run-evidence-1'), `${name}: no run of that result is named`)
    sameVerdictAsGreen(result, name)
  }
})

test('informational signals — run evidence for the assessed head, by its abbreviation, is still read', () => {
  const { entry } = evidenceEntry({ from: 'evidence-all-verified', edit: (e, input) => (input.headSha = e.head.slice(0, 7)) })
  assert.match(entry.reason, /\b2 of 2 path\(s\) verified/)
})

test('informational signals — each informational signal has a row in the delivery page, marked not gating', () => {
  const lines = readFileSync(DELIVERY_PAGE, 'utf8').split('\n')
  for (const id of ['verify.probe', 'run.evidence']) {
    const row = lines.find(line => line.startsWith(`| \`${id}\` |`))
    assert.ok(row, `docs/15 has no row for ${id}`)
    assert.match(row, /not gating/i, `${id}: ${row}`)
    assert.match(row, /never banded|no band/i, `${id}: ${row}`)
  }
})

test('informational signals — the delivery page’s recipe runs interlock evidence check, with and without --require, and says what verified does not claim', () => {
  const page = readFileSync(DELIVERY_PAGE, 'utf8')
  assert.match(page, /^\s*interlock evidence check --base \S+ --head \S+/m, 'a recipe line runs the installed command')
  assert.match(page, /interlock evidence check [^\n]*--require/, 'the gating form is given too')
  assert.doesNotMatch(page, /node cli\/interlock evidence check/, 'the recipe is for a consumer, who has no cli/ directory')
  assert.match(page, /not (?:a claim|that) a suite passed|no claim that a suite passed|does not (?:claim|say) that a suite passed/i)
  assert.match(page, /merge base/i)
})

test('a headless build needs a person to read it, and a named run and an older record do not say so', () => {
  const input = fixture('all-observable-green')
  assert.equal(signalOf(assessMergeConfidence(input), 'run.integrity').band, 'green', 'precondition')
  input.run = { ...input.run, headless: true }
  const result = assessMergeConfidence(input)
  const entry = signalOf(result, 'run.integrity')
  assert.equal(entry.band, 'amber')
  assert.equal(entry.kind, 'person')
  assert.match(entry.reason, /nobody read it before its code was written/)
  assert.equal(result.verdict, 'HUMAN')
  // A recorded degradation is still named first.
  input.run = { ...input.run, leftoverTasks: 2 }
  assert.match(signalOf(assessMergeConfidence(input), 'run.integrity').reason, /^the run degraded: 2 task/)
  for (const headless of [false, undefined, 'yes']) {
    const other = fixture('all-observable-green')
    other.run = { ...other.run, headless }
    assert.equal(signalOf(assessMergeConfidence(other), 'run.integrity').band, 'green', String(headless))
  }
})
