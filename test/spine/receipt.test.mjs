// The receipt module, called rather than grepped.
//
// `lib/receipt.mjs` was the only substantial non-graph module in `lib/` with no
// test of its own: what covered it was regex assertions against its SOURCE TEXT
// in `test/workflows.test.mjs` and `test/spine/prompt-integrity.test.mjs`. A
// source grep cannot catch a regression in any of the behaviours below, and
// every one of them silently converts "unknown" into a number the outcome
// corpus will then treat as measured — which is the one error this module's own
// header says it exists to prevent.
//
// So each case calls the function and reads the value back. The four most
// delicate behaviours have a case per branch: the `surviving - blockers` guard,
// the three-way `committed` tri-state, the two reason ladders, and the dedup in
// `degradationLines`.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LIMITS, formatLimits } from '../../lib/limits.mjs'
import {
  buildReceipt,
  capExhaustedSkipReason,
  closingFromWaveState,
  commitProblem,
  degradationLines,
  formatRunSummary,
  pickUpSteps,
  summaryHeadline,
  tailFromManifest
} from '../../lib/receipt.mjs'

// --- closingFromWaveState ---------------------------------------------------

test('closingFromWaveState reads the three conditions off a wave state', () => {
  const closing = closingFromWaveState({
    skippedVerifications: [
      { reason: capExhaustedSkipReason() },
      { reason: 'docs-only-wave' },
      { reason: capExhaustedSkipReason() }
    ],
    unresolved: [{ id: '1.1' }]
  })
  assert.deepEqual(closing.skippedVerificationReasons, [
    capExhaustedSkipReason(),
    'docs-only-wave',
    capExhaustedSkipReason()
  ])
  assert.equal(closing.capExhaustedVerifications, 2)
  assert.equal(closing.unresolvedErrors, 1)
})

test('a state with no skip list is no closing at all, not an empty one', () => {
  // `null` and `{skipped: []}` are different facts: one run never found out, the
  // other found out that nothing was skipped. `degradationLines` prints an
  // explicit banner for the first and silence for the second.
  assert.equal(closingFromWaveState(null), null)
  assert.equal(closingFromWaveState({}), null)
  const empty = closingFromWaveState({ skippedVerifications: [] })
  assert.deepEqual(empty.skippedVerificationReasons, [])
  assert.equal(empty.capExhaustedVerifications, 0)
  assert.equal(empty.unresolvedErrors, undefined, 'an unread unresolved list is unknown, never zero')
})

// --- tailFromManifest -------------------------------------------------------

test('tailFromManifest flattens the review counts out of their nesting', () => {
  const tail = tailFromManifest({
    review: { counts: { raised: 7, dismissed: 2, droppedByQuality: 1, surviving: 4, blockers: 1 } },
    remediation: { fixed: 1, deferred: 0 },
    fixRoundsRun: 2,
    handoff: { manualTestPlan: true },
    autonomy: { level: 3 }
  })
  assert.deepEqual(tail.review, {
    raised: 7,
    dismissed: 2,
    droppedByQuality: 1,
    surviving: 4,
    blockers: 1
  })
  assert.equal(tail.remediationRounds, 2)
  assert.deepEqual(tail.remediation, { fixed: 1, deferred: 0 })
  assert.deepEqual(tail.autonomy, { level: 3 })
})

test('remediationRounds is unobserved without a review and zero with one', () => {
  // A lean run never reviewed, so it never ran a round — "no rounds" and "we
  // never found out" are the distinction the corpus's control group rests on.
  assert.equal(tailFromManifest({}).remediationRounds, undefined)
  assert.equal(tailFromManifest(null).remediationRounds, undefined)
  assert.equal(tailFromManifest({ review: { counts: {} } }).remediationRounds, 0)
  assert.equal(tailFromManifest({ review: { counts: {} }, fixRoundsRun: 3 }).remediationRounds, 3)
})

// --- buildReceipt: the warnings guard ---------------------------------------

const withReview = review => buildReceipt({ change: 'add-thing', summary: { review } })

test('reviewWarnings is the difference only when both halves were observed', () => {
  assert.equal(withReview({ surviving: 5, blockers: 2 }).reviewWarnings, 3)
  assert.equal(withReview({ surviving: 2, blockers: 2 }).reviewWarnings, 0)
})

test('reviewWarnings is unknown when either half is absent', () => {
  assert.equal(withReview({ surviving: 5 }).reviewWarnings, undefined)
  assert.equal(withReview({ blockers: 2 }).reviewWarnings, undefined)
  assert.equal(withReview({}).reviewWarnings, undefined)
  assert.equal(buildReceipt({ summary: {} }).reviewWarnings, undefined)
})

test('a negative difference is unknown, never a number nobody measured', () => {
  // surviving counts blockers and warnings together, so surviving < blockers
  // means the two counts disagree. Reporting -1 warnings would put a value into
  // an indicator that was never measured.
  assert.equal(withReview({ surviving: 1, blockers: 4 }).reviewWarnings, undefined)
})

// --- buildReceipt: the committed tri-state ----------------------------------

test('committed is true, false and unknown for three different facts', () => {
  assert.equal(buildReceipt({ summary: { commit: { ok: true, sha: 'abc1234' } } }).committed, true)
  assert.equal(buildReceipt({ summary: { commit: { ok: false } } }).committed, false)
  assert.equal(buildReceipt({ summary: { commitSkipped: true } }).committed, false)
  assert.equal(
    buildReceipt({ summary: {} }).committed,
    undefined,
    'a run that halted before it reached a commit step never found out'
  )
})

test('the sha is carried only on a commit that succeeded', () => {
  assert.equal(buildReceipt({ summary: { commit: { ok: true, sha: 'abc1234' } } }).commit, 'abc1234')
  assert.equal(buildReceipt({ summary: { commit: { ok: false, sha: 'abc1234' } } }).commit, undefined)
})

// --- buildReceipt: the two reason ladders -----------------------------------

const reasonFor = summary => buildReceipt({ summary }).touchedPathsReason

test('touchedPathsReason: an observed set takes no reason', () => {
  const receipt = buildReceipt({ summary: { paths: { touchedPaths: ['README.md'] } } })
  assert.deepEqual(receipt.touchedPaths, ['README.md'])
  assert.equal(receipt.touchedPathsReason, undefined)
})

test('touchedPathsReason: a reason the reader supplied wins over every inference', () => {
  assert.equal(
    reasonFor({ paths: { touchedPathsReason: 'git was unreadable' }, commitSkipped: true }),
    'git was unreadable'
  )
})

test('touchedPathsReason: a failed commit, a skipped commit and a missing sha are three reasons', () => {
  assert.match(reasonFor({ paths: {}, commit: { ok: false } }), /the commit step reported failure/)
  assert.match(reasonFor({ paths: {}, commitSkipped: true }), /does not commit/)
  assert.match(reasonFor({ paths: {} }), /recorded no commit identifier/)
})

test('touchedPathsReason: no close at all is its own reason', () => {
  assert.match(reasonFor({}), /did not reach its close/)
})

test('predictedPathsReason: only a COMPLETE set takes no reason', () => {
  const complete = buildReceipt({
    summary: { paths: { predictedPaths: ['a.ts'], predictedPathsComplete: true } }
  })
  assert.equal(complete.predictedPathsComplete, true)
  assert.equal(complete.predictedPathsReason, undefined)

  // A set that was read but is known partial still owes the reader a reason:
  // this set is an indicator's denominator, and a partial one read as whole is
  // a silent, systematic error.
  const partial = buildReceipt({
    summary: { paths: { predictedPaths: ['a.ts'], predictedPathsComplete: false } }
  })
  assert.equal(partial.predictedPathsComplete, false)
  assert.match(partial.predictedPathsReason, /could not be read back at close/)
})

test('predictedPathsReason: a supplied reason wins, and no close is its own reason', () => {
  assert.equal(
    buildReceipt({ summary: { paths: { predictedPathsReason: 'the plan file was gone' } } })
      .predictedPathsReason,
    'the plan file was gone'
  )
  assert.match(buildReceipt({ summary: {} }).predictedPathsReason, /never read/)
})

// --- buildReceipt: passthrough ----------------------------------------------

test('the plan fingerprint passes through untouched', () => {
  assert.equal(buildReceipt({ planFingerprint: 'deadbeef' }).planFingerprint, 'deadbeef')
  assert.equal(buildReceipt({}).planFingerprint, undefined)
})

test('the closing counts are unknown without a closing, never zero', () => {
  const blind = buildReceipt({ summary: {} })
  assert.equal(blind.skippedVerifications, undefined)
  assert.equal(blind.capExhaustedVerifications, undefined)
  assert.equal(blind.unresolvedErrors, undefined)

  const seen = buildReceipt({
    summary: { closing: { skippedVerificationReasons: ['a', 'b'], capExhaustedVerifications: 1, unresolvedErrors: 0 } }
  })
  assert.equal(seen.skippedVerifications, 2)
  assert.equal(seen.capExhaustedVerifications, 1)
  assert.equal(seen.unresolvedErrors, 0)
})

// --- degradationLines -------------------------------------------------------

test('an absent closing is itself reported', () => {
  const lines = degradationLines({ closing: null })
  assert.equal(lines.length, 1)
  assert.match(lines[0], /^CLOSING STEP OUTCOME UNKNOWN:/)
})

test('cap exhaustion and unresolved errors are printed with their counts', () => {
  const lines = degradationLines({
    closing: {
      skippedVerificationReasons: [capExhaustedSkipReason()],
      capExhaustedVerifications: 2,
      unresolvedErrors: 3
    }
  })
  assert.ok(lines.some(l => l === `VERIFICATION SKIPPED: reason=${capExhaustedSkipReason()}`))
  assert.ok(lines.some(l => /^VERIFY CAP EXHAUSTED: 2 /.test(l)))
  assert.ok(lines.some(l => /^UNRESOLVED ERRORS CARRIED PAST A WAVE: 3 /.test(l)))
})

test('a zero count prints nothing — a clean run must not read as a degraded one', () => {
  const lines = degradationLines({
    closing: { skippedVerificationReasons: [], capExhaustedVerifications: 0, unresolvedErrors: 0 }
  })
  assert.deepEqual(lines, [])
})

test('a banner pushed as it happened and read back at the close is printed once', () => {
  const reason = `VERIFICATION SKIPPED: reason=${capExhaustedSkipReason()}`
  const lines = degradationLines({
    banners: [reason, 'NO TEST PROFILE: run /interlock:fix-tests --reconfigure once'],
    closing: { skippedVerificationReasons: [capExhaustedSkipReason()], capExhaustedVerifications: 0 }
  })
  assert.equal(lines.filter(l => l === reason).length, 1, 'printing it twice reads as two skips')
  assert.equal(lines.length, 2)
})

test('host banners join the run\'s own, in that order', () => {
  const lines = degradationLines({
    banners: ['A'],
    hostBanners: ['B'],
    closing: { skippedVerificationReasons: [] }
  })
  assert.deepEqual(lines, ['A', 'B'])
})

// --- summaryHeadline --------------------------------------------------------

test('the headline has three forms and a halt beats a leftover', () => {
  assert.equal(summaryHeadline({ change: 'add-thing' }), 'SHIP COMPLETE — add-thing')
  assert.equal(
    summaryHeadline({ change: 'add-thing', leftoverTaskIds: ['2.1'] }),
    'SHIP COMPLETE WITH LEFTOVERS — add-thing'
  )
  assert.equal(
    summaryHeadline({ change: 'add-thing', halted: 'the suite was red', leftoverTaskIds: ['2.1'] }),
    'SHIP HALTED — the suite was red'
  )
  // Callable with nothing at all: the close's push uses this before a change
  // name is necessarily resolved, and a throw there would cost the notification.
  assert.match(summaryHeadline(), /^SHIP COMPLETE — /)
})

// --- a commit that was owed and is not on record ----------------------------

test('a failed commit takes the headline from a completion and from leftovers, never from a halt', () => {
  const problem = commitProblem({ commit: { ok: false, detail: 'Author identity unknown' } })
  assert.equal(summaryHeadline({ change: 'add-thing', commitProblem: problem }), 'SHIP NOT COMMITTED — add-thing')
  assert.equal(
    summaryHeadline({ change: 'add-thing', commitProblem: problem, leftoverTaskIds: ['2.1'] }),
    'SHIP NOT COMMITTED — add-thing'
  )
  assert.equal(
    summaryHeadline({ change: 'add-thing', commitProblem: problem, halted: 'the suite was red' }),
    'SHIP HALTED — the suite was red'
  )
})

test('commitProblem: a refused commit, an unreported one, and the runs that owe none', () => {
  assert.deepEqual(commitProblem({ commit: { ok: false, detail: 'fatal:\n  unable to auto-detect\temail' } }), {
    word: 'NOT COMMITTED',
    reason: 'fatal: unable to auto-detect email'
  })
  assert.match(commitProblem({ commit: { ok: false } }).reason, /gave no reason/)
  assert.equal(commitProblem({ commitUnreported: true }).word, 'COMMIT UNKNOWN')
  for (const summary of [
    undefined,
    {},
    { commit: { ok: true, sha: 'abc1234' } },
    { commitSkipped: true, commitUnreported: true },
    { commitSkipped: true, commit: { ok: false } },
    { halted: 'the suite was red', commit: { ok: false } }
  ]) {
    assert.equal(commitProblem(summary), null, JSON.stringify(summary))
  }
})

test('commitProblem: a commit reported made with no sha is unknown, and never a completion', () => {
  for (const commit of [{ ok: true }, { ok: true, sha: '' }, { ok: true, sha: '  ' }, { ok: true, sha: null }]) {
    const problem = commitProblem({ commit })
    assert.equal(problem.word, 'COMMIT UNKNOWN', JSON.stringify(commit))
    assert.match(problem.reason, /named no commit/)
  }
  const text = formatRunSummary({ change: 'add-thing', summary: { commit: { ok: true } } })
  assert.match(text, /^SHIP COMMIT UNKNOWN — add-thing$/m)
  assert.doesNotMatch(text, /SHIP COMPLETE|^ {2}commit: |^NEXT — /m)
  assert.match(formatRunSummary({ change: 'x', summary: { halted: 'stopped', commit: { ok: true } } }), /^No commit is on record/m)
})

test('commitProblem: the stage-marker note is never git\'s reason', () => {
  for (const note of ['STAGE MARKER NOT PUBLISHED: EPERM', 'stage-marker write failed: EPERM']) {
    assert.match(commitProblem({ commit: { ok: false, note } }).reason, /gave no reason/, note)
    assert.equal(commitProblem({ commit: { ok: false, note, detail: 'hook refused' } }).reason, 'hook refused')
  }
  assert.equal(commitProblem({ commit: { ok: false, note: 'hook refused' } }).reason, 'hook refused')
})

test('commitProblem: the reason is one bounded line that cannot move the cursor', () => {
  const sly = commitProblem({ commit: { ok: false, detail: '\u001b[1A\u001b[2Kblocked\u0007 by\r\npolicy X' } }).reason
  assert.equal(sly, 'blocked by policy X')

  const long = commitProblem({ commit: { ok: false, detail: 'x'.repeat(5000) } }).reason
  assert.equal(long.length, LIMITS.commitReasonChars)
  assert.ok(long.endsWith('…'), 'the cut is marked')
  assert.match(formatLimits(), /commit refusal reason chars \(max\)/)
  assert.match(commitProblem({ commit: { ok: false, detail: '\u001b[0m \n' } }).reason, /gave no reason/)
})

test('the receipt says which of the three missing commits it is, and a run that committed says nothing new', () => {
  const of = summary => {
    const { committed, commitProblem: problem, commitProblemReason: reason } = buildReceipt({ summary })
    return { committed, problem, reason }
  }
  assert.deepEqual(of({ commit: { ok: false, detail: 'hook refused' } }), { committed: false, problem: 'refused', reason: 'hook refused' })
  const unreported = of({ commitUnreported: true })
  assert.deepEqual([unreported.committed, unreported.problem], [undefined, 'unknown'])
  const noSha = of({ commit: { ok: true } })
  assert.deepEqual([noSha.committed, noSha.problem], [undefined, 'unknown'], 'an agent that names no commit has not shown one')
  for (const summary of [
    { commitSkipped: true },
    { commit: { ok: true, sha: 'abc1234' } },
    { halted: 'red', commit: { ok: false } },
    {}
  ]) {
    assert.ok(!('commitProblem' in buildReceipt({ summary })), JSON.stringify(summary))
  }
})

test('the remedy names the evidence record the run wrote, so a commit made by hand takes it along', () => {
  const evidencePath = 'openspec/changes/add-thing/evidence/r-1.json'
  for (const summary of [{ commit: { ok: false, detail: 'x' } }, { commitUnreported: true }]) {
    const person = text => text.split('\n').find(l => l.startsWith('  person: '))
    assert.ok(person(formatRunSummary({ change: 'add-thing', summary, evidencePath })).includes(evidencePath), JSON.stringify(summary))
    assert.doesNotMatch(person(formatRunSummary({ change: 'add-thing', summary })), /evidence/, 'none was written')
  }
  const clean = formatRunSummary({ change: 'add-thing', summary: { commit: { ok: true, sha: 'abc1234' } }, evidencePath })
  assert.ok(!clean.includes(evidencePath))
})

test('the summary of a refused commit gives the reason and one remedy, and never says complete', () => {
  const text = formatRunSummary({
    change: 'add-thing',
    summary: { commit: { ok: false, detail: 'Author identity unknown' } },
    leftoverTaskIds: ['2.1']
  })
  const lines = text.split('\n')
  assert.equal(lines[0], 'SHIP NOT COMMITTED — add-thing')
  assert.equal(lines[1], '  no commit on record: Author identity unknown')
  assert.match(lines[2], /leftover tasks .*2\.1/, 'the leftover row still prints')
  assert.doesNotMatch(text, /SHIP COMPLETE/)
  assert.equal(lines.filter(l => l.startsWith('  person: ')).length, 1)
  assert.match(text, /^ {2}person: .*commit the files/m)
  assert.ok(lines.findIndex(l => l.startsWith('  person: ')) < lines.indexOf('Do not start another ship run unless the user asks.'))

  const unknown = formatRunSummary({ change: 'add-thing', summary: { commitUnreported: true } })
  assert.match(unknown, /^SHIP COMMIT UNKNOWN — add-thing$/m)
  assert.match(unknown, /^ {2}person: read `git log -1`/m)
})

// --- formatRunSummary -------------------------------------------------------

test('a lean run says which sections it skipped', () => {
  const text = formatRunSummary({ change: 'add-thing', summary: { plan: null }, flags: {} })
  assert.match(text, /^LEAN SHIP: skipped review, handoff, conformance/m)
  assert.match(text, /pass --review \/ --handoff \/ --strict to enable/)
})

test('a strict run prints no lean line', () => {
  const text = formatRunSummary({
    change: 'add-thing',
    flags: { review: true, handoff: true, conformance: true }
  })
  assert.doesNotMatch(text, /LEAN SHIP/)
})

test('a run with no banners says so rather than printing nothing', () => {
  // Silence and cleanliness must not look the same: an empty banner section is
  // indistinguishable from a run that degraded and hid it.
  const text = formatRunSummary({ change: 'add-thing', degradations: [] })
  assert.match(text, /^No degradation banners —/m)
})

test('a run with banners prints them and drops the clean sentence', () => {
  const text = formatRunSummary({ change: 'add-thing', degradations: ['PUSH FAILED: HTTP 403'] })
  assert.match(text, /^PUSH FAILED: HTTP 403$/m)
  assert.doesNotMatch(text, /No degradation banners/)
})

test('an unobserved plan is reported as unknown, not omitted', () => {
  assert.match(formatRunSummary({ change: 'x' }), /^ {2}PLAN UNKNOWN:/m)
  assert.match(
    formatRunSummary({ change: 'x', summary: { plan: { reused: true, status: 'match', reason: 'same' } } }),
    /^ {2}PLAN REUSED \(match\): same$/m
  )
  assert.match(
    formatRunSummary({ change: 'x', summary: { plan: { reused: false, status: 'edited', reason: 'specs changed' } } }),
    /^ {2}PLAN REBUILT \(edited\): specs changed$/m
  )
})

test('a run with no id says why rather than printing a blank row', () => {
  assert.match(formatRunSummary({ change: 'x' }), /^ {2}run: none — the run halted before a plan was adopted$/m)
  assert.match(formatRunSummary({ change: 'x', runId: 'run-9' }), /^ {2}run: run-9$/m)
})

test('the archive reminder appears only on a clean, leftover-free close', () => {
  const clean = formatRunSummary({
    change: 'add-thing',
    unarchived: { thisChange: true, others: 2 }
  })
  assert.match(clean, /^ARCHIVE PENDING — add-thing: after merge, run openspec archive add-thing$/m)
  assert.match(clean, /also unarchived: 2 completed change\(s\)/)

  for (const summary of [{ halted: 'stopped' }, {}]) {
    const leftover = summary.halted ? [] : ['2.1']
    const text = formatRunSummary({
      change: 'add-thing',
      summary,
      leftoverTaskIds: leftover,
      unarchived: { thisChange: true, others: 0 }
    })
    assert.doesNotMatch(text, /ARCHIVE PENDING/, 'an incomplete change must not be reported as ready to archive')
  }
})

test('the resume card row prints only when a card was actually written', () => {
  // A row naming a file that is not there is worse than no row: the close that
  // could not write one reports that in the degradation block instead.
  assert.match(
    formatRunSummary({
      change: 'add-thing',
      summary: { halted: 'stopped' },
      resumeCard: '.claude/handoff/ship-add-thing-run-9.md'
    }),
    /^ {2}resume card: \.claude\/handoff\/ship-add-thing-run-9\.md$/m
  )
  assert.doesNotMatch(formatRunSummary({ change: 'add-thing' }), /resume card:/)
  assert.doesNotMatch(
    formatRunSummary({
      change: 'add-thing',
      summary: { halted: 'stopped' },
      degradations: ['RESUME CARD NOT WRITTEN: EACCES']
    }),
    /resume card:/
  )
})

const CLOSING = 'Do not start another ship run unless the user asks.'

test('a halt with no commit says so, before the closing line and after the resume card', () => {
  const out = formatRunSummary({
    change: 'add-thing',
    summary: { halted: 'stopped' },
    resumeCard: '.claude/handoff/ship-add-thing-run-9.md'
  })
  assert.match(out, /^No commit is on record for this run\.$/m)
  const lines = out.split('\n')
  assert.ok(lines.indexOf('No commit is on record for this run.') > lines.findIndex(l => l.includes('resume card:')))
  assert.ok(lines.indexOf('No commit is on record for this run.') < lines.indexOf(CLOSING))
})

test('a halt after a recorded commit prints the commit row, not the denial', () => {
  const out = formatRunSummary({
    change: 'add-thing',
    summary: { halted: 'stopped', commit: { ok: true, sha: 'abc1234' } }
  })
  assert.match(out, /^ {2}commit: abc1234$/m)
  assert.doesNotMatch(out, /No commit is on record/)
})

test('a clean close carries neither the no-commit line nor the pick-up steps', () => {
  const out = formatRunSummary({ change: 'add-thing', summary: {} })
  assert.doesNotMatch(out, /No commit is on record/)
  assert.doesNotMatch(out, /^ {2}(agent|person): /m)
  assert.doesNotMatch(out, /\/interlock:ship add-thing/)
})

test('pick-up steps keep --ids a placeholder and never name a leftover id', () => {
  const out = formatRunSummary({
    change: 'add-thing',
    summary: { halted: 'stopped' },
    leftoverTaskIds: ['2.1', '2.2']
  })
  const tick = out.split('\n').find(l => l.includes('interlock tasks tick add-thing --ids'))
  assert.ok(tick, 'the tick step prints when tasks are unticked')
  assert.match(tick, /--ids <the ids you verified are done>/)
  assert.doesNotMatch(tick, /2\.1|2\.2/)
  // Each numbered step leads with its command, the condition after it.
  assert.match(tick, /^ {4}1\. interlock tasks tick add-thing --ids /)
  assert.match(out, /^ {4}2\. \/interlock:ship add-thing — in a new session$/m)
  assert.ok(out.split('\n').indexOf(CLOSING) > out.split('\n').indexOf(tick))
})

test('a halt with nothing unticked names the ship command and no tick step', () => {
  const out = formatRunSummary({ change: 'add-thing', summary: { halted: 'stopped' } })
  assert.match(out, /^ {2}person: fix the halt reason above, then run \/interlock:ship add-thing in a new session\.$/m)
  assert.doesNotMatch(out, /interlock tasks tick/)
  assert.deepEqual(pickUpSteps('add-thing', []).length, 2)
  assert.equal(pickUpSteps('add-thing', ['1.1']).length, 4)
  for (const missing of [undefined, null, '', '  ']) {
    const text = pickUpSteps(missing, ['1.1']).join('\n')
    assert.doesNotMatch(text, /undefined|null/, 'a missing change never prints as a word')
    assert.match(text, /interlock tasks tick <change> --ids/)
    assert.match(text, /\/interlock:ship <change> — in a new session/)
  }
})

test('a halt tells the agent, then the person, what to do next, each line leading with the remedy', () => {
  for (const leftoverTaskIds of [[], ['2.1']]) {
    const lines = formatRunSummary({ change: 'add-thing', summary: { halted: 'stopped' }, leftoverTaskIds }).split('\n')
    const agent = lines.findIndex(l => l.startsWith('  agent: '))
    const person = lines.findIndex(l => l.startsWith('  person: '))
    assert.ok(agent > lines.indexOf('No commit is on record for this run.'), 'the agent line follows the no-commit line')
    assert.equal(person, agent + 1, 'the person line comes straight after the agent line')
    assert.ok(lines.indexOf(CLOSING) > person, 'the closing line stays last')
    assert.match(lines[agent], /^ {2}agent: print this summary and stop/)
    assert.match(lines[person], /^ {2}person: fix /)
  }
})

test('a red-suite halt prints its failing: row under the headline, and the person line points at it', () => {
  const failingRow = 'failing: adds the thing (test/thing.test.mjs); keeps the other'
  const out = formatRunSummary({
    change: 'add-thing',
    summary: { halted: 'unit suite is red (2 failing, 1 root-cause cluster(s))' },
    failingRow
  })
  const lines = out.split('\n')
  assert.equal(lines[0], 'SHIP HALTED — unit suite is red (2 failing, 1 root-cause cluster(s))')
  assert.equal(lines[1], `  ${failingRow}`)
  assert.match(out, /^ {2}person: fix the tests the failing: row names, then run \/interlock:ship add-thing/m)
  assert.doesNotMatch(out, /fix the halt reason above/)
})

test('a failing: row is never printed on a clean close', () => {
  const out = formatRunSummary({ change: 'add-thing', summary: {}, failingRow: 'failing: x' })
  assert.doesNotMatch(out, /failing:/)
})

test('a halted summary and its resume card both name /interlock:ship <change>', async () => {
  const { formatResumeCard } = await import('../../lib/resume-card.mjs')
  const summary = formatRunSummary({ change: 'add-thing', summary: { halted: 'stopped' } })
  assert.match(summary, /\/interlock:ship add-thing/)
  const card = formatResumeCard({ change: 'add-thing', halted: 'stopped' })
  assert.match(card, /\/interlock:ship add-thing/)
})

// --- buildReceipt: what the run observed about its agents and its home -------

const OBSERVATION_COUNTS = [
  'lanesStoppedByHost',
  'schemaResultsMissing',
  'toolsDeniedInLanes',
  'modelSubstitutions',
  'permissionPrompts',
  'autoModeDenials'
]

test('the six observation counts are absent when nothing was observed, never zero', () => {
  // A Workflow run with no sidecar and no host record saw no agent at all, and
  // a zero here would file it beside a run that watched every lane and found
  // nothing wrong.
  const blind = buildReceipt({ change: 'add-thing', summary: {} })
  for (const key of OBSERVATION_COUNTS) assert.equal(blind[key], undefined, key)
  assert.equal(blind.surface, undefined)
  assert.equal(blind.stateHome, undefined)
})

test('the six observation counts are carried by name when measured, a zero included', () => {
  const input = {
    change: 'add-thing',
    summary: {},
    lanesStoppedByHost: 1,
    schemaResultsMissing: 0,
    toolsDeniedInLanes: 2,
    modelSubstitutions: 0,
    permissionPrompts: 3,
    autoModeDenials: 0
  }
  const receipt = buildReceipt(input)
  for (const key of OBSERVATION_COUNTS) assert.equal(receipt[key], input[key], key)
})

test('a malformed count is absent rather than a number nobody measured', () => {
  const receipt = buildReceipt({ lanesStoppedByHost: 'two', permissionPrompts: Number.NaN, autoModeDenials: null })
  assert.equal(receipt.lanesStoppedByHost, undefined)
  assert.equal(receipt.permissionPrompts, undefined)
  assert.equal(receipt.autoModeDenials, undefined)
})

test('the surface and the state home are carried by name', () => {
  const receipt = buildReceipt({ change: 'add-thing', surface: 'linked-worktree', stateHome: '/r' })
  assert.equal(receipt.surface, 'linked-worktree')
  assert.equal(receipt.stateHome, '/r')
  const empty = buildReceipt({ surface: '', stateHome: 42 })
  assert.equal(empty.surface, undefined)
  assert.equal(empty.stateHome, undefined)
})

test('the host block carries the observed hook value through', () => {
  const receipt = buildReceipt({ host: { id: 'workflow', cacheAccounting: 'hook' } })
  assert.equal(receipt.host.cacheAccounting, 'hook')
})

// --- formatRunSummary: the state home row ------------------------------------

test('a run whose state home differs from its cwd names it on the row under cwd', () => {
  const text = formatRunSummary({
    change: 'add-thing',
    runId: 'run-9',
    projectSlug: '-r--claude-worktrees-w1',
    root: '/r/.claude/worktrees/w1',
    stateHome: '/r'
  })
  const rows = text.split('\n')
  const cwd = rows.indexOf('  cwd: /r/.claude/worktrees/w1')
  assert.ok(cwd > 0, 'the cwd row is printed')
  assert.equal(rows[cwd + 1], '  state home: /r', 'directly under the cwd row')
})

test('a main-checkout run prints no state home row, so its summary is unchanged', () => {
  const base = { change: 'add-thing', runId: 'run-9', projectSlug: '-r', root: '/r' }
  const before = formatRunSummary(base)
  assert.doesNotMatch(before, /state home:/)
  assert.equal(formatRunSummary({ ...base, stateHome: '/r' }), before, 'equal paths print exactly what an absent one does')
  assert.equal(formatRunSummary({ ...base, stateHome: '/r/' }), before, 'a trailing separator is the same directory')
  assert.equal(formatRunSummary({ ...base, stateHome: '' }), before)
  assert.equal(formatRunSummary({ ...base, stateHome: null }), before)
})

// --- reportRejected and verifyBudget (spec: ship-run, verify) ---------------

test('a wave row with rejected reports is carried to the receipt and rendered on its own line', () => {
  const wave = { wave: 1, kind: 'implement', ok: 3, failed: 0 }
  const plain = { change: 'add-thing', summary: { waves: [wave] } }
  const rejected = { change: 'add-thing', summary: { waves: [{ ...wave, reportRejected: ['5.3', '8.1'] }] } }

  assert.deepEqual(buildReceipt(rejected).waves[0].reportRejected, ['5.3', '8.1'])

  const text = formatRunSummary(rejected)
  assert.match(text, /handoff reports rejected: 5\.3, 8\.1/)

  const waveLine = t => t.split('\n').find(l => /wave 1 \(implement\): 3 ok, 0 failed/.test(l))
  assert.ok(waveLine(text), 'the wave line is still printed')
  assert.equal(waveLine(text), waveLine(formatRunSummary(plain)), 'the wave line is byte-identical without the field')

  assert.doesNotMatch(formatRunSummary(plain), /handoff reports rejected/)
  const empty = { change: 'add-thing', summary: { waves: [{ ...wave, reportRejected: [] }] } }
  assert.doesNotMatch(formatRunSummary(empty), /handoff reports rejected/)
})

test('the inter-wave verify budget on the summary is carried to the receipt', () => {
  const receipt = buildReceipt({
    change: 'add-thing',
    summary: { waves: [], verifyBudget: { ms: 480000, source: 'profile' } }
  })
  assert.deepEqual(receipt.verifyBudget, { ms: 480000, source: 'profile' })
})

// --- the merge-confidence block (spec: ship/close-summary, ship/run-program) --
//
// Design D10 and D11. The receipt carries the verdict and its shape and no
// text; the summary carries the headline it is handed and the ids that drive
// it. `lib/receipt.mjs` stays import-free, so the close hands both the
// pre-rendered headline and the grouped ids, and neither is derived here.

/** An assessment as `combineSignals` returns it, with the text a receipt must not copy. */
function assessment(over = {}) {
  return {
    verdict: 'HUMAN',
    score: 72,
    worstBand: 'amber',
    range: { band: 'amber', floor: 40, ceiling: 79 },
    counts: { gating: 17, clean: 14, green: 14, amber: 2, red: 0, unobserved: 1, flagged: 1 },
    driving: [
      {
        id: 'risk.class',
        band: 'amber',
        kind: 'person',
        reason: 'SECRET-REASON the class is high',
        evidence: ['SECRET-EVIDENCE a finding title in a file']
      },
      { id: 'ci.pipeline', band: 'unobserved', kind: 'evidence', reason: 'SECRET-REASON-2', evidence: [] }
    ],
    flags: [{ id: 'verify.e2e', flag: 'no-e2e' }],
    signals: [{ id: 'risk.class', reason: 'SECRET-SIGNAL-REASON' }],
    reasons: ['HUMAN: amber on risk.class'],
    ...over
  }
}

test('the receipt carries the merge-confidence block when handed an assessment', () => {
  const receipt = buildReceipt({ change: 'add-thing', summary: {}, mergeConfidence: assessment() })
  assert.deepEqual(receipt.mergeConfidence, {
    verdict: 'HUMAN',
    score: 72,
    worstBand: 'amber',
    counts: { gating: 17, clean: 14, green: 14, amber: 2, red: 0, unobserved: 1, flagged: 1 },
    driving: ['risk.class', 'ci.pipeline'],
    flags: [{ id: 'verify.e2e', flag: 'no-e2e' }]
  })
})

test('the receipt block carries ids, flags and counts and no reason or evidence text', () => {
  const receipt = buildReceipt({ change: 'add-thing', summary: {}, mergeConfidence: assessment() })
  const raw = JSON.stringify(receipt.mergeConfidence)
  assert.doesNotMatch(raw, /SECRET/, 'a reason or an evidence line can quote a finding and its file')
  assert.deepEqual(Object.keys(receipt.mergeConfidence).sort(), [
    'counts',
    'driving',
    'flags',
    'score',
    'verdict',
    'worstBand'
  ])
  for (const entry of receipt.mergeConfidence.driving) assert.equal(typeof entry, 'string')
})

test('a receipt with no assessment carries no block, never a zero score or a default verdict', () => {
  for (const input of [
    { change: 'add-thing', summary: {} },
    { change: 'add-thing', summary: {}, mergeConfidence: undefined },
    { change: 'add-thing', summary: {}, mergeConfidence: null },
    { change: 'add-thing', summary: {}, mergeConfidence: 'HUMAN' }
  ]) {
    const receipt = buildReceipt(input)
    assert.equal(receipt.mergeConfidence, undefined, JSON.stringify(input.mergeConfidence))
  }
})

/** The summary input for a completed run that assessed, with the block the close hands over. */
function assessed(over = {}) {
  return {
    change: 'add-thing',
    runId: 'run-9',
    root: '/r',
    projectSlug: 'proj',
    summary: { plan: { reused: false, status: 'none', reason: 'first' } },
    flags: { review: true, handoff: true, conformance: true },
    unarchived: { thisChange: true, others: 0 },
    mergeConfidence: {
      headline:
        'MERGE CONFIDENCE HUMAN — score 72 (amber range 40–79; 14 of 17 gating signals clean)',
      groups: {
        fix: [],
        person: ['risk.class'],
        evidence: ['ci.pipeline', 'conformance.delta']
      },
      flags: [{ id: 'verify.e2e', flag: 'no-e2e' }],
      assessmentPath: '.claude/ship/merge-confidence.json'
    },
    ...over
  }
}

const HEADLINE =
  'MERGE CONFIDENCE HUMAN — score 72 (amber range 40–79; 14 of 17 gating signals clean)'

test('the summary prints the headline it is handed and each non-empty group row, labels verbatim', () => {
  const lines = formatRunSummary(assessed()).split('\n')
  assert.ok(lines.includes(HEADLINE), 'the headline is unindented and character for character as handed')
  assert.ok(lines.includes('  needs a person: risk.class'))
  assert.ok(lines.includes('  needs more evidence: ci.pipeline, conformance.delta'))
  assert.ok(lines.includes('  flags: verify.e2e no-e2e'))
  assert.ok(lines.includes('  assessment: .claude/ship/merge-confidence.json'))
  assert.ok(!lines.some(line => line.startsWith('  needs a fix:')), 'an empty group prints no row')
})

test('the three group rows come in the order fix, person, evidence, then flags, then the assessment', () => {
  const text = formatRunSummary(
    assessed({
      mergeConfidence: {
        headline: HEADLINE,
        groups: { fix: ['review.warnings'], person: ['risk.class'], evidence: ['ci.pipeline'] },
        flags: [{ id: 'verify.e2e', flag: 'no-e2e' }],
        assessmentPath: '.claude/ship/merge-confidence.json'
      }
    })
  )
  const lines = text.split('\n')
  const at = prefix => lines.findIndex(line => line.startsWith(prefix))
  const order = [
    HEADLINE,
    '  needs a fix: review.warnings',
    '  needs a person: risk.class',
    '  needs more evidence: ci.pipeline',
    '  flags: verify.e2e no-e2e',
    '  assessment: '
  ].map(at)
  assert.ok(order.every(i => i >= 0), `every row is printed: ${JSON.stringify(order)}`)
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'the rows are in the published order')
  assert.equal(new Set(order).size, order.length)
  assert.ok(lines.includes('  needs a fix: review.warnings'))
})

test('a group with no entry prints no row, whichever group it is', () => {
  const only = groups =>
    formatRunSummary(
      assessed({
        mergeConfidence: {
          headline: HEADLINE,
          groups: { fix: [], person: [], evidence: [], ...groups },
          flags: [],
          assessmentPath: '.claude/ship/merge-confidence.json'
        }
      })
    )
  const fixOnly = only({ fix: ['review.blockers'] })
  assert.match(fixOnly, /^ {2}needs a fix: review\.blockers$/m)
  assert.doesNotMatch(fixOnly, /needs a person:|needs more evidence:/)
  const personOnly = only({ person: ['risk.class'] })
  assert.match(personOnly, /^ {2}needs a person: risk\.class$/m)
  assert.doesNotMatch(personOnly, /needs a fix:|needs more evidence:/)
  const evidenceOnly = only({ evidence: ['ci.pipeline'] })
  assert.match(evidenceOnly, /^ {2}needs more evidence: ci\.pipeline$/m)
  assert.doesNotMatch(evidenceOnly, /needs a fix:|needs a person:/)
  for (const text of [fixOnly, personOnly, evidenceOnly]) {
    assert.doesNotMatch(text, /^ {2}flags:/m, 'no flag, no flags row')
  }
})

test('the flags row names every flag with its signal', () => {
  const text = formatRunSummary(
    assessed({
      mergeConfidence: {
        headline: HEADLINE,
        groups: { fix: [], person: [], evidence: [] },
        flags: [
          { id: 'verify.e2e', flag: 'no-e2e' },
          { id: 'conformance.living', flag: 'requirements-omitted' }
        ],
        assessmentPath: '.claude/ship/merge-confidence.json'
      }
    })
  )
  const row = text.split('\n').find(line => line.startsWith('  flags:'))
  assert.ok(row, 'a flagged assessment prints the flags row')
  assert.match(row, /verify\.e2e no-e2e/)
  assert.match(row, /conformance\.living requirements-omitted/)
})

test('the block sits after the identity rows and above the archive reminder', () => {
  const lines = formatRunSummary(assessed()).split('\n')
  const at = prefix => lines.findIndex(line => line.startsWith(prefix))
  assert.ok(at('  run: run-9') >= 0 && at('  project: proj') >= 0 && at('  cwd: /r') >= 0)
  const headline = lines.indexOf(HEADLINE)
  const assessmentRow = at('  assessment: ')
  const archive = at('ARCHIVE PENDING')
  const closing = lines.indexOf('Do not start another ship run unless the user asks.')
  assert.ok(headline > at('  cwd: /r'), 'after the identity rows')
  assert.ok(assessmentRow < archive, 'the whole block is above ARCHIVE PENDING')
  assert.ok(archive < closing)
})

test('the assessment row is left out when the evidence file was not written', () => {
  const text = formatRunSummary(
    assessed({
      mergeConfidence: {
        headline: HEADLINE,
        groups: { fix: [], person: ['risk.class'], evidence: [] },
        flags: [],
        assessmentPath: null
      },
      degradations: ['MERGE CONFIDENCE NOT WRITTEN: EACCES']
    })
  )
  assert.ok(text.split('\n').includes(HEADLINE))
  assert.match(text, /^ {2}needs a person: risk\.class$/m)
  assert.doesNotMatch(text, /assessment:/)
  assert.match(text, /^MERGE CONFIDENCE NOT WRITTEN: EACCES$/m, 'the degradation block still says so')
})

test('a halted summary carries no line of the block', () => {
  const text = formatRunSummary(assessed({ summary: { halted: 'the failure budget was spent' } }))
  assert.doesNotMatch(text, /MERGE CONFIDENCE/)
  assert.doesNotMatch(text, /assessment:|needs a (fix|person)|needs more evidence|^ {2}flags:/m)
  assert.equal(text.split('\n')[0], 'SHIP HALTED — the failure budget was spent')
})

test('no assessment, no line: a summary handed no block prints none', () => {
  for (const mergeConfidence of [undefined, null]) {
    const text = formatRunSummary(assessed({ mergeConfidence }))
    assert.doesNotMatch(text, /MERGE CONFIDENCE/)
    assert.doesNotMatch(text, /assessment:|needs a (fix|person)|needs more evidence/)
  }
})

test('no line of the block contains the lean line or the clean sentence', () => {
  for (const flags of [{}, { review: true, handoff: true, conformance: true }]) {
    for (const degradations of [[], ['PUSH FAILED: HTTP 403']]) {
      const lines = formatRunSummary(assessed({ flags, degradations })).split('\n')
      const start = lines.indexOf(HEADLINE)
      const end = lines.findIndex(line => line.startsWith('ARCHIVE PENDING'))
      assert.ok(start >= 0 && end > start)
      const block = lines.slice(start, end)
      assert.ok(block.length >= 5)
      for (const line of block) {
        assert.doesNotMatch(line, /LEAN SHIP/)
        assert.doesNotMatch(line, /No degradation banners/)
      }
    }
  }
})

test('adding the block changes nothing else in the summary', () => {
  const withBlock = formatRunSummary(assessed()).split('\n')
  const without = formatRunSummary(assessed({ mergeConfidence: undefined })).split('\n')
  const kept = withBlock.filter(
    line => line !== HEADLINE && !/^ {2}(needs a (fix|person)|needs more evidence|flags|assessment):/.test(line)
  )
  assert.deepEqual(kept, without, 'the first line, the LEAN SHIP line and the banner block are as they were')
})

test('the living requirements row prints confirmed over checked, beside the conformance row', () => {
  const summary = {
    handoff: {
      scenariosChecked: 4,
      scenariosUnconfirmed: 1,
      requirementsChecked: 3,
      requirementsUnconfirmed: 1
    }
  }
  const lines = formatRunSummary({ change: 'add-thing', summary, flags: { handoff: true, conformance: true } }).split('\n')
  const row = lines.findIndex(line => line.startsWith('  living requirements: '))
  assert.ok(row >= 0, 'the row is printed')
  assert.match(lines[row], /^ {2}living requirements: 2\/3 confirmed/)
  const conformance = lines.findIndex(line => line.startsWith('  conformance: '))
  assert.ok(conformance >= 0 && conformance < row, 'the row follows the conformance row')

  const clean = formatRunSummary({
    change: 'add-thing',
    summary: { handoff: { scenariosChecked: 2, requirementsChecked: 3, requirementsUnconfirmed: 0 } }
  })
  assert.match(clean, /^ {2}living requirements: 3\/3 confirmed/m)
  assert.doesNotMatch(clean.split('\n').find(line => line.startsWith('  living requirements:')), /unconfirmed/)
})

test('the living requirements row is absent when its count is', () => {
  for (const handoff of [
    { scenariosChecked: 2 },
    { scenariosChecked: 2, requirementsChecked: 0, requirementsUnconfirmed: 0 },
    { scenariosChecked: 2, requirementsUnconfirmed: 1 },
    { scenariosChecked: 2, requirementsChecked: null }
  ]) {
    const text = formatRunSummary({ change: 'add-thing', summary: { handoff } })
    assert.doesNotMatch(text, /living requirements/, JSON.stringify(handoff))
  }
  assert.doesNotMatch(formatRunSummary({ change: 'add-thing' }), /living requirements/)
})

// --- the NEXT line (design D10 of close-the-merge-request-loop) -------------

const NEXT_LINE = 'NEXT — push the branch and open the pull request: /interlock:settle --create --review'
const DONE = 'Do not start another ship run unless the user asks.'
const closed = (over = {}) => ({
  change: 'add-thing',
  summary: { commit: { ok: true, sha: 'abc1234' } },
  unarchived: { thisChange: true, others: 0 },
  ...over
})

test('a clean committed close prints the NEXT line directly before ARCHIVE PENDING', () => {
  const lines = formatRunSummary(closed()).split('\n')
  const next = lines.indexOf(NEXT_LINE)
  const archive = lines.findIndex(line => line.startsWith('ARCHIVE PENDING'))
  assert.ok(next >= 0, 'the NEXT line is printed on its own line')
  assert.ok(archive >= 0)
  assert.equal(archive, next + 1, 'directly before the archive reminder')
  assert.ok(lines.indexOf(DONE) > archive, 'the closing instruction still follows')
})

test('the NEXT line also prints, before the closing instruction, when there is no archive reminder', () => {
  const lines = formatRunSummary(closed({ unarchived: null })).split('\n')
  const next = lines.indexOf(NEXT_LINE)
  assert.ok(next >= 0)
  assert.ok(!lines.some(line => line.startsWith('ARCHIVE PENDING')))
  assert.ok(lines.indexOf(DONE) > next)
})

test('a halt prints no NEXT line and keeps every line it had', () => {
  const halted = formatRunSummary(closed({ summary: { halted: 'the suite was red', commit: { ok: true, sha: 'abc1234' } } }))
  assert.doesNotMatch(halted, /^NEXT — /m)
  // Every line a halt carried before the requirement is still present: the
  // same input minus the NEXT line is the whole of it.
  const clean = formatRunSummary(closed())
  assert.ok(halted.split('\n').includes(DONE))
  assert.ok(clean.split('\n').includes(NEXT_LINE))
})

test('a close that recorded no commit prints no NEXT line', () => {
  for (const summary of [
    { commit: { ok: false } },
    { commitSkipped: true },
    {}
  ]) {
    const text = formatRunSummary(closed({ summary }))
    assert.doesNotMatch(text, /^NEXT — /m, JSON.stringify(summary))
  }
})

test('a clean committed close with leftovers prints neither the NEXT line nor the archive reminder', () => {
  const text = formatRunSummary(closed({ leftoverTaskIds: ['2.1'] }))
  assert.doesNotMatch(text, /^NEXT — /m)
  assert.doesNotMatch(text, /ARCHIVE PENDING/)
})

test('the NEXT line leaves the LEAN SHIP line as it was', () => {
  const lean = formatRunSummary(closed({ flags: {} })).split('\n')
  assert.ok(lean.includes(NEXT_LINE))
  assert.ok(
    lean.includes('LEAN SHIP: skipped review, handoff, conformance — pass --review / --handoff / --strict to enable')
  )
  const strict = formatRunSummary(closed({ flags: { review: true, handoff: true, conformance: true } }))
  assert.doesNotMatch(strict, /LEAN SHIP/)
})

// --- the spend line ----------------------------------------------------------

test('spend line: formatRunSummary prints it indented two spaces after the notes and advisor line, before the run: row', () => {
  const SPEND = 'spend: $14.0000 at list price (anthropic-list-2026-12), 2 of 2 agent results priced — tokens: 1 in, 2 out, 0 cache read, 0 cache write'
  const ADVISOR = 'advisor: 3 consults'
  for (const halted of [false, true]) {
    const base = {
      change: 'add-thing',
      runId: 'run-9',
      summary: { halted, notes: ['a note the close printed'] },
      advisorConsultsLine: ADVISOR
    }
    const without = formatRunSummary(base)
    const withLine = formatRunSummary({ ...base, spendLine: SPEND })
    const lines = withLine.split('\n')
    const at = lines.indexOf(`  ${SPEND}`)
    assert.notEqual(at, -1, `the line is printed indented by two spaces (halted: ${halted})`)
    assert.equal(lines.indexOf('  a note the close printed') < lines.indexOf(`  ${ADVISOR}`), true)
    assert.ok(lines.indexOf(`  ${ADVISOR}`) < at, 'after the advisor line')
    assert.ok(at < lines.indexOf('  run: run-9'), 'before the run: row')
    assert.equal(lines[at + 1], '  run: run-9', 'directly before the run: row')

    // Taking the line back out leaves exactly the summary as it was.
    assert.equal(lines.filter((_, i) => i !== at).join('\n'), without)
    // Called without it, or with nothing usable, the summary is the same string.
    assert.equal(formatRunSummary({ ...base, spendLine: null }), without)
    assert.equal(formatRunSummary({ ...base, spendLine: '' }), without)
    assert.equal(formatRunSummary({ ...base, spendLine: undefined }), without)
  }
})

test('spend line: it sits after the notes when there is no advisor line, and leaves the lean and banner lines alone', () => {
  const SPEND = 'spend: not established (the run recorded no agent result)'
  const text = formatRunSummary({ change: 'add-thing', runId: 'run-9', summary: { notes: ['n1'] }, spendLine: SPEND, flags: {} })
  const lines = text.split('\n')
  assert.ok(lines.indexOf('  n1') < lines.indexOf(`  ${SPEND}`))
  assert.ok(lines.indexOf(`  ${SPEND}`) < lines.indexOf('  run: run-9'))
  assert.match(text, /^SHIP COMPLETE — add-thing/)
  assert.match(text, /^LEAN SHIP: skipped review/m)
  assert.match(text, /^No degradation banners —/m)
})
