import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import {
  assessReadiness,
  formatReadiness,
  STRICTNESS,
  WEASEL_PHRASES,
  ACCEPTANCE_MARKER,
  TEST_PROFILE_PATH
} from '../../lib/ready.mjs'
import { CONTINUITY_ALLOWED_CLASSES } from '../../lib/risk.mjs'
import { recordBase } from '../../lib/depends.mjs'

let tmp

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'interlock-ready-'))
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const CHANGE = 'add-widget'

// A change that passes every implemented check, so each test can break exactly
// one thing and watch that one blocker appear.
const CLEAN = {
  'proposal.md': '# Add widget list\n\nShow the stored widgets on the dashboard page.\n',
  'design.md':
    '# Design\n\nRender the widget list from the values already held in the dashboard store.\n\n' +
    'Assumption D1: the existing dashboard store is reused rather than replaced.\n',
  'tasks.md': [
    '# Tasks',
    '',
    '- [ ] 1.1 Add the widget renderer in lib/widget.mjs',
    '- [ ] 1.2 User opens the widget list',
    ''
  ].join('\n'),
  'specs/widget/spec.md': [
    '## ADDED Requirements',
    '',
    '### Requirement: Widget list',
    '',
    '#### Scenario: User opens the widget list',
    '',
    '- **WHEN** the dashboard page is shown',
    '- **THEN** every stored widget is listed',
    ''
  ].join('\n'),
  'decisions.md': [
    `# Decisions — ${CHANGE}`,
    '',
    '| id | question | class | resolution | evidence |',
    '|----|----|----|----|----|',
    '| D1 | Reuse the dashboard store? | agent_resolved | Reuse the existing store | explore brief §Critical Files |',
    ''
  ].join('\n')
}

// files: overrides merged over CLEAN; a null value deletes that file.
function makeChange(files = {}, { profile = '{"version": 1}' } = {}) {
  const dir = join(tmp, 'openspec', 'changes', CHANGE)
  mkdirSync(dir, { recursive: true })
  const merged = { ...CLEAN, ...files }
  for (const name of Object.keys(merged)) {
    if (merged[name] === null) continue
    const path = join(dir, name)
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(path, merged[name])
  }
  if (profile !== null) {
    const p = join(tmp, TEST_PROFILE_PATH)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, profile)
  }
  return dir
}

// The artifact review's own findings — the input the gate derives its blocker
// count from. An empty list is a review that ran and found nothing, which is
// what every test below that is not about the review itself needs.
const OPTS = { findings: [], changedPaths: ['lib/widget.mjs'] }

const assess = (opts = {}) => assessReadiness(tmp, CHANGE, { ...OPTS, ...opts })

const codes = (r) => r.blockers.map(b => b.code)
const checkFor = (r, id) => r.checks.find(c => c.id === id)

// --- the policy object ---------------------------------------------------

test('STRICTNESS encodes §4.14 balanced and nothing else', () => {
  assert.equal(STRICTNESS.name, 'balanced')
  assert.equal(STRICTNESS.maxArtifactBlockers, 0)
  assert.equal(STRICTNESS.artifactWarningsBlock, false)
  assert.equal(STRICTNESS.maxNeedsHuman, 0)
  assert.equal(STRICTNESS.maxInvalidDecisions, 0)
  assert.equal(STRICTNESS.requireLedger, true)
  assert.equal(STRICTNESS.requireTestProfile, true)
  assert.deepEqual([...STRICTNESS.allowedRiskClasses], ['low', 'medium'])
  // The allowlist is the risk module's, not a second copy that can drift.
  assert.equal(STRICTNESS.allowedRiskClasses, CONTINUITY_ALLOWED_CLASSES)
  assert.throws(() => {
    STRICTNESS.maxNeedsHuman = 3
  })
})

// --- the happy path ------------------------------------------------------

test('a fully clean change is ready, and every implemented check passed', () => {
  makeChange()
  const r = assess()
  assert.equal(r.ready, true, formatReadiness(r))
  assert.deepEqual(r.blockers, [])
  assert.equal(r.continuityAllowed, true)
  assert.equal(r.riskClass, 'medium')
  assert.deepEqual(r.decisions, { needsHuman: 0, agentResolved: 1, invalid: 0, exists: true })
  assert.equal(r.checks.filter(c => c.status === 'fail').length, 0)
  assert.ok(r.scores.checksPassed > 0)
  assert.equal(r.scores.checksTotal, r.checks.length)
})

test('a docs-only change classifies low and is still ready', () => {
  makeChange()
  const r = assess({ changedPaths: ['docs/01-first-hour.md'] })
  assert.equal(r.riskClass, 'low')
  assert.equal(r.ready, true, formatReadiness(r))
})

// --- B: the decision ledger ---------------------------------------------

test('one needs_human row blocks, and the blocker names the row', () => {
  makeChange({
    'decisions.md': [
      `# Decisions — ${CHANGE}`,
      '',
      '| id | question | class | resolution | evidence |',
      '|----|----|----|----|----|',
      '| D1 | Which currency rounding rule? | needs_human | — | — |',
      ''
    ].join('\n')
  })
  const r = assess()
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r), ['DECISIONS_NEED_HUMAN'])
  assert.equal(r.decisions.needsHuman, 1)
  assert.equal(checkFor(r, 'decisions.needs-human').status, 'fail')
  const evidence = r.blockers[0].evidence.join(' ')
  assert.match(evidence, /D1/)
  assert.match(evidence, /currency rounding/)
})

test('an absent ledger blocks — "no ledger" is unknown, not "nothing to decide"', () => {
  makeChange({ 'decisions.md': null })
  const r = assess()
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r), ['LEDGER_MISSING'])
  assert.equal(r.decisions.exists, false)
  // Every ledger check reads as failed, not as quietly passed.
  for (const id of ['decisions.ledger-present', 'decisions.needs-human', 'decisions.rows-valid']) {
    assert.equal(checkFor(r, id).status, 'fail')
  }
  // And the message tells the user what to do rather than leaving them guessing.
  assert.match(r.blockers[0].message, /spec/i)
  assert.match(r.blockers[0].message, /decisions\.md/)
})

test('an agent_resolved row with no evidence is invalid and blocks', () => {
  makeChange({
    'decisions.md': [
      `# Decisions — ${CHANGE}`,
      '',
      '| id | question | class | resolution | evidence |',
      '|----|----|----|----|----|',
      '| D1 | Reuse the dashboard store? | agent_resolved | Reuse it | — |',
      ''
    ].join('\n')
  })
  const r = assess()
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r), ['DECISIONS_INVALID'])
  assert.equal(r.decisions.invalid, 1)
  assert.match(r.blockers[0].evidence.join(' '), /evidence/)
})

// --- C: artifacts and the review that must have run ----------------------

test('incomplete artifacts block', () => {
  makeChange({ 'tasks.md': '# Tasks\n\nnothing checkable here\n' })
  const r = assess()
  assert.equal(r.ready, false)
  assert.ok(codes(r).includes('ARTIFACTS_INCOMPLETE'))
  assert.ok(r.blockers.find(b => b.code === 'ARTIFACTS_INCOMPLETE').evidence.length > 0)
})

// A finding as an artifact reviewer emits it. Quality 4 so the tolerance band
// keeps it and these tests measure the gate, not the band.
const reviewFinding = (over = {}) => ({
  severity: 'blocker',
  file: 'openspec/changes/add-widget/design.md',
  title: 'the design does not say where the store lives',
  description: 'unimplementable as written',
  qualityScore: 4,
  ...over
})

test('artifact-review blockers block', () => {
  makeChange()
  const r = assess({
    findings: [reviewFinding(), reviewFinding({ title: 'second blocker' })]
  })
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r), ['REVIEW_BLOCKERS'])
})

test('artifact-review warnings alone do NOT block under balanced', () => {
  makeChange()
  const r = assess({
    findings: [1, 2, 3].map(n => reviewFinding({ severity: 'warning', title: `warn ${n}` }))
  })
  assert.equal(r.ready, true, formatReadiness(r))
  assert.deepEqual(
    r.warnings.map(w => w.code),
    ['REVIEW_WARNINGS']
  )
  assert.equal(checkFor(r, 'artifacts.review-blockers').status, 'pass')
})

test('an omitted review result blocks — it is never read as zero blockers', () => {
  makeChange()
  const r = assessReadiness(tmp, CHANGE, { changedPaths: ['lib/widget.mjs'] })
  assert.equal(r.ready, false, formatReadiness(r))
  assert.deepEqual(codes(r), ['REVIEW_NOT_RUN'])
  assert.equal(checkFor(r, 'artifacts.review-blockers').status, 'fail')
})

test('every shape that is not usable findings counts as "the review did not run"', () => {
  makeChange()
  for (const findings of [undefined, null, true, 'clean', '', '   ', '{oops', 42]) {
    const r = assess({ findings })
    assert.equal(r.ready, false, `findings=${JSON.stringify(findings)} should not be ready`)
    assert.ok(codes(r).includes('REVIEW_NOT_RUN'), `findings=${JSON.stringify(findings)}`)
  }
})

test('findings may arrive per-dimension, as raw text, or as a bare array', () => {
  makeChange()
  const one = reviewFinding({ severity: 'warning', title: 'x' })
  for (const findings of [
    [one],
    { dimension: 'qa', findings: [one] },
    [{ dimension: 'qa', findings: [one] }],
    JSON.stringify([{ dimension: 'qa', findings: [one] }])
  ]) {
    const r = assess({ findings })
    assert.equal(r.ready, true, formatReadiness(r))
    assert.deepEqual(r.warnings.map(w => w.code), ['REVIEW_WARNINGS'])
  }
})

// --- C: scenario → task mapping -----------------------------------------

test('a scenario mapped to no task blocks, naming the scenario', () => {
  makeChange({
    'specs/widget/spec.md': [
      '### Requirement: Widget list',
      '',
      '#### Scenario: Stored widget is archived after ninety days',
      '',
      '- **WHEN** the widget ages out',
      ''
    ].join('\n')
  })
  const r = assess()
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r), ['SCENARIO_UNMAPPED'])
  const evidence = r.blockers[0].evidence.join(' ')
  assert.match(evidence, /archived after ninety days/)
  assert.match(evidence, /specs\/widget\/spec\.md/)
})

test('an explicit "covered by task N" maps a scenario no task names', () => {
  makeChange({
    'specs/widget/spec.md': [
      '### Requirement: Widget list',
      '',
      '#### Scenario: Stored widget is archived after ninety days',
      '',
      'Covered by task 1.1.',
      ''
    ].join('\n')
  })
  const r = assess()
  assert.equal(r.ready, true, formatReadiness(r))
  assert.equal(checkFor(r, 'specs.scenarios-mapped').status, 'pass')
})

test('no scenarios at all is a warning, not a blocker', () => {
  makeChange({ 'specs/widget/spec.md': '### Requirement: Widget list\n\nno scenarios here\n' })
  const r = assess()
  assert.equal(r.ready, true, formatReadiness(r))
  assert.deepEqual(r.warnings.map(w => w.code), ['NO_SCENARIOS'])
})

// --- C: weasel-phrase lint ----------------------------------------------

test('every listed weasel phrase blocks, with the offending task line as evidence', () => {
  for (const phrase of WEASEL_PHRASES) {
    makeChange({
      'tasks.md': [
        '# Tasks',
        '',
        '- [ ] 1.1 Add the widget renderer in lib/widget.mjs',
        '- [ ] 1.2 User opens the widget list',
        `- [ ] 1.3 Update the exports ${phrase}`,
        ''
      ].join('\n')
    })
    const r = assess()
    assert.equal(r.ready, false, `"${phrase}" should block`)
    assert.deepEqual(codes(r), ['TASK_UNSPECIFIC'], `"${phrase}"`)
    const evidence = r.blockers[0].evidence.join(' ')
    assert.match(evidence, /tasks\.md:5/, `"${phrase}" should cite the task line`)
    assert.match(evidence, /Update the exports/, `"${phrase}" should quote the task`)
  }
})

test('a vague phrase is allowed when the task states its acceptance', () => {
  makeChange({
    'tasks.md': [
      '# Tasks',
      '',
      '- [ ] 1.1 Add the widget renderer in lib/widget.mjs',
      '- [ ] 1.2 User opens the widget list',
      '- [ ] 1.3 Update the exports as needed — acceptance: `npm test` passes with no new failures',
      ''
    ].join('\n')
  })
  const r = assess()
  assert.equal(r.ready, true, formatReadiness(r))
  assert.ok(ACCEPTANCE_MARKER.test('acceptance: x'))
})

test('the lint does not fire inside a longer word', () => {
  makeChange({
    'tasks.md': [
      '# Tasks',
      '',
      '- [ ] 1.1 Add the widget renderer in lib/widget.mjs',
      '- [ ] 1.2 User opens the widget list',
      '- [ ] 1.3 Record the etcd endpoint and the appropriateness score',
      ''
    ].join('\n')
  })
  const r = assess()
  assert.equal(r.ready, true, formatReadiness(r))
})

// --- D: risk -------------------------------------------------------------

test('a high-risk change is not ready even when everything else is clean', () => {
  makeChange()
  const r = assess({ changedPaths: ['src/auth/session.ts'] })
  assert.equal(r.ready, false)
  assert.equal(r.riskClass, 'high')
  assert.deepEqual(codes(r), ['RISK_CLASS_BLOCKED'])
  assert.equal(r.continuityAllowed, false)
  assert.ok(r.blockers[0].evidence.length > 0)
})

test('a critical change is not ready', () => {
  makeChange()
  const r = assess({ changedPaths: ['src/billing/checkout.ts'] })
  assert.equal(r.riskClass, 'critical')
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r), ['RISK_CLASS_BLOCKED'])
})

// --- E: runtime readiness ------------------------------------------------

test('a missing test profile blocks', () => {
  makeChange({}, { profile: null })
  const r = assess()
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r), ['TEST_PROFILE_MISSING'])
  assert.match(r.blockers[0].message, /fix-tests/)
})

test('an unparseable test profile blocks rather than counting as present', () => {
  makeChange({}, { profile: '{ not json' })
  const r = assess()
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r), ['TEST_PROFILE_UNREADABLE'])
})

test('an empty test profile blocks', () => {
  makeChange({}, { profile: '' })
  const r = assess()
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r), ['TEST_PROFILE_UNREADABLE'])
})

// --- F: deliberately not implemented ------------------------------------

test('the learning gates are reported as skipped, never as passed', () => {
  makeChange()
  const r = assess()
  for (const id of ['learning.failure-streak', 'learning.path-autonomy']) {
    const c = checkFor(r, id)
    assert.equal(c.status, 'skip', `${id} must never be a pass`)
    assert.match(c.detail, /out of scope/i)
    assert.match(c.detail, /4\.15a|F6\.6/)
  }
})

test('the checks this release does not automate all say so', () => {
  makeChange()
  const r = assess()
  for (const id of [
    'intent.lock',
    'tasks.wave-classifiable',
    'invariants.consumers-enumerated',
    'runtime.agent-tool'
  ]) {
    const c = checkFor(r, id)
    assert.equal(c.status, 'skip', `${id} must never be a pass`)
    assert.ok(c.detail.length > 0)
  }
  // No implemented check is ever reported as skipped on a clean change.
  assert.deepEqual(
    r.checks.filter(c => c.status === 'skip').map(c => c.id).sort(),
    [
      'intent.lock',
      'invariants.consumers-enumerated',
      'learning.failure-streak',
      'learning.path-autonomy',
      'runtime.agent-tool',
      'tasks.wave-classifiable'
    ]
  )
})

// --- fail closed on internal error --------------------------------------

test('an error while gathering evidence becomes a blocker, never a pass', () => {
  const dir = makeChange({ 'decisions.md': null })
  // A directory where the ledger file must be: it exists, and reading it throws.
  mkdirSync(join(dir, 'decisions.md'), { recursive: true })
  const r = assess()
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r), ['LEDGER_UNREADABLE'])
  assert.deepEqual(r.decisions, { needsHuman: null, agentResolved: null, invalid: null, exists: null })
  for (const id of ['decisions.ledger-present', 'decisions.needs-human', 'decisions.rows-valid']) {
    assert.equal(checkFor(r, id).status, 'fail')
  }
})

test('unreadable artifacts fail every check that depended on them', () => {
  makeChange()
  // Artifact gathering throws part-way through. However it fails — EISDIR, a
  // permission error, this getter — the answer must be a blocker.
  const hostile = {}
  Object.defineProperty(hostile, 'tasks.md', {
    enumerable: true,
    get() {
      throw new Error('boom')
    }
  })
  const r = assess({ artifacts: hostile })
  assert.equal(r.ready, false)
  assert.ok(codes(r).includes('ARTIFACTS_UNREADABLE'))
  for (const id of [
    'artifacts.implementable',
    'specs.scenarios-mapped',
    'tasks.no-weasel-phrases',
    'risk.class-allowed'
  ]) {
    assert.equal(checkFor(r, id).status, 'fail')
  }
  assert.equal(r.riskClass, null)
  assert.equal(r.continuityAllowed, false)
})

test('several independent failures are all reported, not just the first', () => {
  makeChange({ 'decisions.md': null }, { profile: null })
  const r = assess({ findings: undefined, review: undefined, changedPaths: ['src/auth/login.ts'] })
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r).sort(), [
    'LEDGER_MISSING',
    'REVIEW_NOT_RUN',
    'RISK_CLASS_BLOCKED',
    'TEST_PROFILE_MISSING'
  ])
})

// --- argument handling ---------------------------------------------------

test('an unresolvable change is a user-facing error, not a readiness verdict', () => {
  makeChange()
  assert.throws(() => assessReadiness(tmp, 'no-such-change', OPTS), err => {
    assert.equal(err.userFacing, true)
    assert.match(err.message, /not found/)
    return true
  })
  assert.throws(() => assessReadiness('', CHANGE, OPTS), err => err.userFacing === true)
})

test('the change name may be omitted when only one change exists', () => {
  makeChange()
  const r = assessReadiness(tmp, undefined, OPTS)
  assert.equal(r.change, CHANGE)
  assert.equal(r.ready, true, formatReadiness(r))
})

test('caller-supplied artifact text replaces reading the change directory', () => {
  makeChange()
  const r = assess({
    artifacts: {
      'tasks.md': '- [ ] 1.1 Do the thing appropriately\n',
      'specs/x.md': '#### Scenario: Do the thing appropriately\n'
    }
  })
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r), ['TASK_UNSPECIFIC'])
})

// --- formatting ----------------------------------------------------------

test('formatReadiness prints the verdict, every check and every blocker', () => {
  makeChange({ 'decisions.md': null })
  const text = formatReadiness(assess())
  assert.match(text, /^NOT READY — add-widget: 1 blocker\(s\)/)
  assert.match(text, /LEDGER_MISSING/)
  assert.match(text, /\[skip\] learning\.failure-streak/)
  assert.match(text, /\[ok {2}\] runtime\.test-profile/)
})

test('formatReadiness names the risk class and strictness when ready', () => {
  makeChange()
  const text = formatReadiness(assess())
  assert.match(text, /^READY — add-widget may continue \(risk medium, strictness balanced\)/)
})

// --- the blocker count's provenance (spec: spec/continuity-provenance) -----
//
// This is the one number in the loop the *gated party* used to write down.
// skills/spec/continuity.md had the agent `printf` a blocker count into a file
// and `lib/ready.mjs` validated its shape but never its provenance, while
// lib/findings.mjs already computed the real count from the real findings and
// discarded it.

const finding = (over = {}) => ({
  severity: 'blocker',
  file: 'lib/widget.mjs',
  title: 'the renderer drops the last widget',
  description: 'off by one in the loop bound',
  qualityScore: 4,
  ...over
})

const withFindings = (findings, extra = {}) =>
  assessReadiness(tmp, CHANGE, {
    changedPaths: ['lib/widget.mjs'],
    findings,
    ...extra
  })

test('a findings file with no blockers passes the review-blockers check', () => {
  makeChange()
  const r = withFindings([{ dimension: 'language', findings: [finding({ severity: 'warning' })] }])
  const check = checkFor(r, 'artifacts.review-blockers')
  assert.equal(check.status, 'pass', formatReadiness(r))
  assert.match(check.detail, /findings/, 'the checklist must say where the count came from')
  assert.equal(r.ready, true, formatReadiness(r))
})

test('a findings file containing a surviving blocker blocks and names the count', () => {
  makeChange()
  const r = withFindings([{ dimension: 'language', findings: [finding()] }])
  assert.equal(r.ready, false)
  assert.ok(codes(r).includes('REVIEW_BLOCKERS'), codes(r).join(', '))
  assert.match(r.blockers.find(b => b.code === 'REVIEW_BLOCKERS').message, /1/)
})

test('absent, empty and unparseable findings all resolve to "the review did not run"', () => {
  makeChange()
  for (const findings of [undefined, null, '', '   ', 'not json at all', '{oops']) {
    const r = withFindings(findings)
    assert.equal(r.ready, false, `findings ${JSON.stringify(findings)} must not be ready`)
    assert.ok(
      codes(r).includes('REVIEW_NOT_RUN'),
      `findings ${JSON.stringify(findings)} resolved to something other than "did not run": ${codes(r)}`
    )
  }
})

test('an empty findings list is a review that ran and found nothing', () => {
  makeChange()
  const r = withFindings([])
  assert.equal(checkFor(r, 'artifacts.review-blockers').status, 'pass', formatReadiness(r))
})

test('a transcribed count alone no longer satisfies the review-blockers check', () => {
  makeChange()
  const r = assessReadiness(tmp, CHANGE, {
    changedPaths: ['lib/widget.mjs'],
    review: { blockers: 0, warnings: 0 }
  })
  assert.equal(r.ready, false, 'a count written by the gated agent is not the review result')
  assert.ok(codes(r).includes('REVIEW_SELF_REPORTED'), codes(r).join(', '))
  assert.match(
    r.blockers.find(b => b.code === 'REVIEW_SELF_REPORTED').message,
    /provenance|self-reported|agent/i
  )
})

test('when both inputs are supplied the findings decide, and the disagreement is reported', () => {
  makeChange()
  const r = assessReadiness(tmp, CHANGE, {
    changedPaths: ['lib/widget.mjs'],
    findings: [{ dimension: 'language', findings: [finding()] }],
    review: { blockers: 0, warnings: 0 }
  })
  assert.equal(r.ready, false, 'the findings say 1 blocker, so the gate blocks')
  assert.ok(codes(r).includes('REVIEW_BLOCKERS'))
  assert.ok(
    r.warnings.some(w => w.code === 'REVIEW_COUNT_DISAGREEMENT'),
    `the disagreement must be reported, not resolved silently: ${JSON.stringify(r.warnings)}`
  )
})

test('agreement between the two inputs is not reported as a disagreement', () => {
  makeChange()
  const r = assessReadiness(tmp, CHANGE, {
    changedPaths: ['lib/widget.mjs'],
    findings: [],
    review: { blockers: 0, warnings: 0 }
  })
  assert.ok(!r.warnings.some(w => w.code === 'REVIEW_COUNT_DISAGREEMENT'))
  assert.equal(r.ready, true, formatReadiness(r))
})

test('the quality band applies to the readiness count, exactly as it does at the gate', () => {
  // Reusing evaluateGate is the point: a second counting implementation would
  // let the readiness gate and the review gate disagree about one file.
  makeChange()
  const weak = withFindings([
    { dimension: 'language', findings: [finding({ qualityScore: 1 })] }
  ])
  assert.equal(checkFor(weak, 'artifacts.review-blockers').status, 'pass', formatReadiness(weak))
})

// --- a findings input that carries no findings list (design D10 of label-and-harden-the-merge-verdict) ---

test('an object with no findings list is an artifact review that has not run, and the change is not ready', () => {
  makeChange()
  for (const findings of [{}, { summary: 'clean' }, { counts: { blocker: 0 } }, { findings: 'none' }, '{}', '{"blockers":[]}']) {
    const r = withFindings(findings)
    assert.equal(r.ready, false, `findings ${JSON.stringify(findings)} must not be ready`)
    assert.deepEqual(
      codes(r).filter(code => code.startsWith('REVIEW_')),
      ['REVIEW_NOT_RUN'],
      `findings ${JSON.stringify(findings)}: ${codes(r)}`
    )
    const blocked = r.blockers.find(b => b.code === 'REVIEW_NOT_RUN')
    assert.ok(blocked.message.includes('no findings list'), blocked.message)
    assert.equal(checkFor(r, 'artifacts.review-blockers').status, 'fail')
  }
})

test('a review record is read from its surviving list: an empty one passes, a blocker in it blocks', () => {
  makeChange()
  const clean = withFindings({ surviving: [], dismissed: [finding()], counts: { raised: 1, surviving: 0 } })
  assert.equal(checkFor(clean, 'artifacts.review-blockers').status, 'pass', formatReadiness(clean))
  assert.equal(clean.ready, true, formatReadiness(clean))

  const blocked = withFindings({ surviving: [finding()], counts: { raised: 1, surviving: 1 } })
  assert.equal(blocked.ready, false)
  assert.ok(codes(blocked).includes('REVIEW_BLOCKERS'), codes(blocked).join(', '))
})

// --- scope-suggest-and-evaluate-the-artifact-gate: readiness names the missing citation (D29) ---
//
// Spec `review/evidence-gate`: findings holding only an uncited artifact blocker refuse
// readiness with REVIEW_FINDINGS_MALFORMED, and the reason names the missing citation and
// does not say a severity is outside the defined set. Fails until task 2.3 lands.

test('an uncited artifact blocker refuses readiness as malformed, naming the missing citation and not a severity', () => {
  makeChange()
  const r = withFindings({ dimension: 'artifacts', findings: [reviewFinding()] })
  assert.equal(r.ready, false, formatReadiness(r))
  assert.ok(codes(r).includes('REVIEW_FINDINGS_MALFORMED'), codes(r).join(','))
  const reason = r.blockers.find(b => b.code === 'REVIEW_FINDINGS_MALFORMED').reason
  assert.match(reason, /line/)
  assert.match(reason, /passage/)
  assert.doesNotMatch(reason, /severity/i)
  assert.doesNotMatch(reason, /outside the defined set/)
})

test('a malformed severity still says the severity is outside the defined set, and a mix names both causes', () => {
  makeChange()
  const sev = withFindings({ dimension: 'artifacts', findings: [reviewFinding({ severity: 'critical', line: 3 })] })
  const sevReason = sev.blockers.find(b => b.code === 'REVIEW_FINDINGS_MALFORMED').reason
  assert.match(sevReason, /severity/i)
  assert.doesNotMatch(sevReason, /neither a line nor a passage|cite/i)
  const mixed = withFindings({
    dimension: 'artifacts',
    findings: [reviewFinding({ severity: 'critical', line: 3 }), reviewFinding({ title: 'uncited' })]
  })
  const mixedReason = mixed.blockers.find(b => b.code === 'REVIEW_FINDINGS_MALFORMED').reason
  assert.match(mixedReason, /severity/i)
  assert.match(mixedReason, /passage/)
})

// Spec `change-dependencies/readiness`: the check `depends.bases-built` and its six blocker codes.

const SIBLING = 'alpha'
const DEPENDS_ID = 'depends.bases-built'

function makeSibling(name, { done = true, spec = null } = {}) {
  const dir = join(tmp, 'openspec', 'changes', name)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'tasks.md'), `# Tasks\n\n- [${done ? 'x' : ' '}] 1.1 Build it in lib/${name}.mjs\n`)
  if (spec !== null) {
    mkdirSync(join(dir, 'specs', 'gadget'), { recursive: true })
    writeFileSync(join(dir, 'specs', 'gadget', 'spec.md'), spec)
  }
  return dir
}

const record = (name, entries) =>
  writeFileSync(join(tmp, 'openspec', 'changes', name, 'depends-on.json'), `${JSON.stringify({ schema: 'interlock.depends-on/1', dependsOn: entries }, null, 2)}\n`)

const GADGET = '## ADDED Requirements\n\n### Requirement: Gadget colour\n\n#### Scenario: A gadget has a colour\n\n- **WHEN** a gadget is drawn\n- **THEN** it has a colour\n'

test('depends.bases-built passes and says no base is declared when there is no record', () => {
  makeChange()
  const r = assess()
  assert.equal(checkFor(r, DEPENDS_ID).status, 'pass')
  assert.match(checkFor(r, DEPENDS_ID).detail, /no base is declared/)
  assert.equal(r.ready, true, formatReadiness(r))
})

test('an open base blocks readiness with BASE_OPEN naming the base and its tasks remaining', () => {
  makeChange()
  makeSibling(SIBLING, { done: false, spec: GADGET })
  assert.equal(recordBase(tmp, CHANGE, SIBLING, 'builds on the gadget').written, true)
  const r = assess()
  assert.equal(r.ready, false)
  assert.deepEqual(codes(r), ['BASE_OPEN'])
  assert.match(r.blockers[0].message, /alpha/)
  assert.match(r.blockers[0].message, /1 task remaining/)
  assert.equal(checkFor(r, DEPENDS_ID).status, 'fail')
})

test('a built, unchanged base passes; the same base with a delta spec edited blocks with BASE_MOVED', () => {
  makeChange()
  const dir = makeSibling(SIBLING, { done: true, spec: GADGET })
  assert.equal(recordBase(tmp, CHANGE, SIBLING, 'builds on the gadget').written, true)
  const first = assess()
  assert.equal(checkFor(first, DEPENDS_ID).status, 'pass')
  assert.match(checkFor(first, DEPENDS_ID).detail, /1 base/)
  assert.equal(first.ready, true, formatReadiness(first))
  writeFileSync(join(dir, 'specs', 'gadget', 'spec.md'), `${GADGET}\n- **AND** it is round\n`)
  const second = assess()
  assert.deepEqual(codes(second), ['BASE_MOVED'])
  assert.match(second.blockers[0].message, /alpha/)
  assert.match(second.blockers[0].message, /specs\/gadget\/spec\.md/)
})

test('each other finding blocks depends.bases-built with one blocker under its own code', () => {
  const only = r => {
    assert.equal(r.ready, false)
    assert.equal(checkFor(r, DEPENDS_ID).status, 'fail')
    return codes(r)
  }
  const reset = () => {
    rmSync(tmp, { recursive: true, force: true })
    mkdirSync(tmp, { recursive: true })
  }
  const out = []

  // BASE_MISSING: the record names a base that is neither active nor archived.
  makeChange()
  record(CHANGE, [{ change: 'ghost', why: 'gone', recordedAt: '2026-12-01T00:00:00Z', specs: [] }])
  out.push(only(assess()))

  // BASE_UNDECLARED: a delta modifies a requirement only an active change adds.
  reset()
  makeChange({
    'specs/gadget/spec.md': '## MODIFIED Requirements\n\n### Requirement: Gadget colour\n\n#### Scenario: User opens the widget list\n\n- **WHEN** a gadget is drawn\n- **THEN** it has a colour\n'
  })
  makeSibling('gamma', { done: true, spec: GADGET })
  out.push(only(assess()))

  // DEPENDS_SELF: a hand-edited record names the change itself.
  reset()
  makeChange()
  record(CHANGE, [{ change: CHANGE, why: 'itself', recordedAt: '2026-12-01T00:00:00Z', specs: [] }])
  out.push(only(assess()))

  // DEPENDS_CYCLE: two built changes build on each other.
  reset()
  makeChange()
  makeSibling(SIBLING, { done: true })
  record(CHANGE, [{ change: SIBLING, why: 'first', recordedAt: '2026-12-01T00:00:00Z', specs: [] }])
  record(SIBLING, [{ change: CHANGE, why: 'second', recordedAt: '2026-12-01T00:00:00Z', specs: [] }])
  out.push(only(assess()))

  // DEPENDS_UNREADABLE: the record is not JSON.
  reset()
  makeChange()
  writeFileSync(join(tmp, 'openspec', 'changes', CHANGE, 'depends-on.json'), 'not json')
  out.push(only(assess()))

  // DEPENDS_INPUT_UNREAD: a sibling's record is off-schema, so a cycle through it is not established.
  reset()
  makeChange()
  makeSibling(SIBLING, { done: true })
  writeFileSync(join(tmp, 'openspec', 'changes', SIBLING, 'depends-on.json'), 'not json')
  record(CHANGE, [{ change: SIBLING, why: 'first', recordedAt: '2026-12-01T00:00:00Z', specs: [] }])
  out.push(only(assess()))

  assert.deepEqual(out.flat(), [
    'BASE_MISSING',
    'BASE_UNDECLARED',
    'DEPENDS_SELF',
    'DEPENDS_CYCLE',
    'DEPENDS_UNREADABLE',
    'DEPENDS_INPUT_UNREAD'
  ])
  assert.deepEqual(out.map(c => c.length), [1, 1, 1, 1, 1, 1])
})

// PR #49 review: an input that cannot change the answer does not block a change that declares nothing.

test('a backup file beside an ADDED-only delta leaves depends.bases-built passing (M1)', () => {
  makeChange()
  writeFileSync(join(tmp, 'openspec', 'changes', CHANGE, 'specs', 'widget', 'spec.md~'), 'an editor backup\n')
  writeFileSync(join(tmp, 'openspec', 'changes', CHANGE, 'specs', 'widget', 'notes 1.png'), 'an image\n')
  const r = assess()
  assert.equal(checkFor(r, DEPENDS_ID).status, 'pass', formatReadiness(r))
  assert.match(checkFor(r, DEPENDS_ID).detail, /no base is declared/)
  assert.equal(r.ready, true, formatReadiness(r))
})

test('a change with no record passes beside a sibling whose record cannot be read, and beside a directory with an odd name (M3)', () => {
  makeChange()
  makeSibling(SIBLING, { done: false })
  writeFileSync(join(tmp, 'openspec', 'changes', SIBLING, 'depends-on.json'), '<<<<<<< HEAD\nnot json\n')
  mkdirSync(join(tmp, 'openspec', 'changes', 'a copy of something'), { recursive: true })
  const r = assess()
  assert.equal(checkFor(r, DEPENDS_ID).status, 'pass', formatReadiness(r))
  assert.equal(r.ready, true, formatReadiness(r))
})

test('a landed base passes, and the detail does not call it built (F-50ee1104)', () => {
  makeChange()
  const dir = join(tmp, 'openspec', 'changes', 'archive', `2026-12-01-${SIBLING}`)
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'tasks.md'), '# Tasks\n\n- [x] 1.1 Build it in lib/alpha.mjs\n')
  assert.equal(recordBase(tmp, CHANGE, SIBLING, 'builds on what landed').written, true)
  const r = assess()
  assert.equal(checkFor(r, DEPENDS_ID).status, 'pass', formatReadiness(r))
  assert.match(checkFor(r, DEPENDS_ID).detail, /1 base read, each built or landed, and unchanged/)
})

test('a base whose tasks.md cannot be read blocks as an input not read, never as BASE_OPEN (M2)', () => {
  makeChange()
  const dir = makeSibling(SIBLING, { done: true })
  assert.equal(recordBase(tmp, CHANGE, SIBLING, 'builds on it').written, true)
  rmSync(join(dir, 'tasks.md'))
  mkdirSync(join(dir, 'tasks.md'))
  writeFileSync(join(dir, 'tasks.md', 'x'), 'x')
  const r = assess()
  assert.deepEqual(codes(r), ['DEPENDS_INPUT_UNREAD'])
  assert.match(r.blockers[0].message, /alpha\/tasks\.md/)
})

// --- journeys: a dangling cite blocks artifacts.implementable (change
// `check-journeys-against-living-requirements`, design §8) -------------------

test('artifacts.implementable blocks with the journey problem when a change orphans a cite', () => {
  const put = (path, body) => {
    mkdirSync(dirname(join(tmp, path)), { recursive: true })
    writeFileSync(join(tmp, path), body)
  }
  put(
    'openspec/specs/journeys/spec.md',
    '### Requirement: Journey — a person acts\nA person SHALL act.\n\n#### Scenario: Main flow\n- **GIVEN** a person\n- **WHEN** the person takes these steps in order\n  1. Uses a widget.\n     - **Cites:** widget › Widget list\n- **THEN** done\n'
  )
  put('openspec/specs/widget/spec.md', '### Requirement: Widget list\nThe system SHALL list.\n\n#### Scenario: One\n- **WHEN** x\n- **THEN** y\n')
  makeChange({ 'specs/widget/spec.md': '## REMOVED Requirements\n### Requirement: Widget list\n**Reason**: gone\n' })
  const r = assess()
  assert.equal(r.ready, false)
  const check = checkFor(r, 'artifacts.implementable')
  assert.equal(check.status, 'fail')
  assert.ok(codes(r).includes('ARTIFACTS_INCOMPLETE'))
  const blocker = r.blockers.find(b => b.code === 'ARTIFACTS_INCOMPLETE')
  assert.match(JSON.stringify(blocker), /journey cite orphaned:/)
  // Every artifact is there, so the message says what is in the way, and the
  // general wording stays for a change with a missing or empty artifact.
  assert.match(blocker.message, /every artifact is present/)
  assert.match(blocker.message, /1 journey cite problem/)
  assert.match(blocker.message, /interlock validate would fail/)

  makeChange({ 'tasks.md': '# Tasks\n\nnothing checkable here\n' })
  const mixed = assess().blockers.find(b => b.code === 'ARTIFACTS_INCOMPLETE')
  assert.match(mixed.message, /not implementable as written/)
  assert.ok(!/every artifact is present/.test(mixed.message), mixed.message)
})

test('a journeys check that could not read a source is a warning beside the verdict, never a blocker', () => {
  const put = (path, body) => {
    mkdirSync(dirname(join(tmp, path)), { recursive: true })
    writeFileSync(join(tmp, path), body)
  }
  put(
    'openspec/specs/journeys/spec.md',
    '### Requirement: Journey — a person acts\nA person SHALL act.\n\n#### Scenario: Main flow\n- **GIVEN** a person\n- **WHEN** the person takes these steps in order\n  1. Uses a gadget.\n     - **Cites:** gadget › Gadget list\n- **THEN** done\n'
  )
  // A directory where the cited capability's spec should be: its cite is not checked.
  mkdirSync(join(tmp, 'openspec', 'specs', 'gadget', 'spec.md'), { recursive: true })
  makeChange()
  const r = assess()
  assert.equal(r.ready, true, formatReadiness(r))
  assert.equal(checkFor(r, 'artifacts.implementable').status, 'pass')
  assert.deepEqual(r.warnings.map(w => w.code), ['JOURNEYS_CHECK_INCOMPLETE'])
  assert.ok(r.warnings[0].message.startsWith('JOURNEY UNREAD: openspec/specs/gadget/spec.md'), r.warnings[0].message)
  assert.match(formatReadiness(r), /warning JOURNEYS_CHECK_INCOMPLETE: JOURNEY UNREAD:/)
})

test('a repository whose journeys all read carries no journeys warning', () => {
  const put = (path, body) => {
    mkdirSync(dirname(join(tmp, path)), { recursive: true })
    writeFileSync(join(tmp, path), body)
  }
  put(
    'openspec/specs/journeys/spec.md',
    '### Requirement: Journey — a person acts\nA person SHALL act.\n\n#### Scenario: Main flow\n- **GIVEN** a person\n- **WHEN** the person takes these steps in order\n  1. Uses a gadget.\n     - **Cites:** gadget › Gadget list\n- **THEN** done\n'
  )
  put('openspec/specs/gadget/spec.md', '### Requirement: Gadget list\nThe system SHALL list.\n\n#### Scenario: One\n- **WHEN** x\n- **THEN** y\n')
  makeChange()
  const r = assess()
  assert.equal(r.ready, true, formatReadiness(r))
  assert.deepEqual(r.warnings, [])
})

// --- what a caller that maps scenarios reads, and where the profile is -----------

const scenarios = (n, body = '') =>
  ['## ADDED Requirements', '', '### Requirement: Widget list', '',
    ...Array.from({ length: n }, (_, i) => `#### Scenario: Case number ${i + 1}\n\n- **WHEN** x\n- **THEN** y\n${body}`)].join('\n')
const unmappedOf = r => r.blockers.find(b => b.code === 'SCENARIO_UNMAPPED')

test('a long list of unmapped scenarios says that it is cut, and the whole list is beside it', () => {
  makeChange({ 'specs/widget/spec.md': scenarios(12) })
  const b = unmappedOf(assessReadiness(tmp, CHANGE, { findings: [] }))
  assert.match(b.message, /^12 of 12 scenario/)
  assert.equal(b.evidence.length, 11)
  assert.equal(b.evidence[10], 'and 2 more')
  assert.equal(b.unmapped.length, 12)
  assert.match(b.unmapped[11], /Case number 12/)
  makeChange({ 'specs/widget/spec.md': scenarios(10) })
  const whole = unmappedOf(assessReadiness(tmp, CHANGE, { findings: [] }))
  assert.equal(whole.evidence.length, 10)
  assert.ok(!whole.evidence.some(line => /more$/.test(line)))
})

test('a scenario is covered by a task there is, a section there is, and by no other number', () => {
  const covered = line => {
    makeChange({ 'specs/widget/spec.md': scenarios(1, `\n${line}\n`) })
    return unmappedOf(assessReadiness(tmp, CHANGE, { findings: [] }))
  }
  for (const line of ['covered by task 1.1', 'Covered by tasks 1.1, 1.2.', 'covered by task 1', 'covered by task: 1.2', 'covered by task 99, 1.1']) {
    assert.equal(covered(line), undefined, line)
  }
  for (const line of ['covered by task 99', 'covered by task 1.3', 'covered by task 2', 'covered by task 1.10']) {
    const b = covered(line)
    assert.ok(b, line)
    assert.match(b.evidence[0], /— it says "covered by task [\d.]+", and tasks\.md has no such task$/, line)
  }
  // The marker's numbers end with its line: the list after it says nothing about tasks.
  const listed = covered('covered by task 99\n\n1. Open the page')
  assert.match(listed.evidence[0], /it says "covered by task 99", and tasks\.md has no such task$/)
  assert.equal(covered('covered by task\n1.1'), undefined, 'a marker that wraps before its number')
  // A section counts by its own number when its tasks repeat none, and only when it holds a task.
  const sections = '# Tasks\n\n## 1. Build\n\n- [ ] 1.1 Add it\n\n## 2. Verify\n\n- [ ] Run the tests\n\n## 3. Notes\n\nNothing here.\n'
  for (const [line, holds] of [['covered by task 2', true], ['covered by task 3', false]]) {
    makeChange({ 'tasks.md': sections, 'specs/widget/spec.md': scenarios(1, `\n${line}\n`) })
    assert.equal(unmappedOf(assessReadiness(tmp, CHANGE, { findings: [] })) === undefined, holds, line)
  }
  // A task list with no ids leaves nothing to judge a number by.
  makeChange({ 'tasks.md': '# Tasks\n\n- [ ] Add the widget renderer\n', 'specs/widget/spec.md': scenarios(1, '\ncovered by task 3\n') })
  assert.equal(unmappedOf(assessReadiness(tmp, CHANGE, { findings: [] })), undefined)
})

test('a linked worktree with no profile of its own is judged on the main checkout, as run start uses it', () => {
  const git = (cwd, ...args) => execFileSync('git', ['-c', 'commit.gpgsign=false', '-c', 'user.name=T', '-c', 'user.email=t@e.x', ...args], { cwd, stdio: 'pipe' })
  makeChange()
  writeFileSync(join(tmp, '.gitignore'), '.claude/\n')
  git(tmp, 'init', '-q')
  git(tmp, 'add', '-A')
  git(tmp, 'commit', '-qm', 'seed')
  const linked = join(tmp, 'linked')
  git(tmp, 'worktree', 'add', '-q', '--detach', linked)
  const check = () => assessReadiness(linked, CHANGE, { findings: [] }).checks.find(c => c.id === 'runtime.test-profile')
  assert.equal(check().status, 'pass')
  assert.match(check().detail, /in the main checkout/)
  writeFileSync(join(tmp, TEST_PROFILE_PATH), 'not json')
  assert.equal(check().status, 'fail')
  rmSync(join(tmp, TEST_PROFILE_PATH))
  assert.equal(check().status, 'fail')
})
