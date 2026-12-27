// The run receipt, and the summary both hosts print.
//
// `buildReceipt` was a marked block in `workflows/ship.js` that `cli/interlock-
// ship-acp` evaluated out of that file rather than carrying a second copy —
// because two hosts writing "the same" receipt from two implementations is
// precisely the drift a reader could never see: both trajectories would look
// fine. The smuggling is gone; the reason it existed is why this module is here.
//
// The summary text joins it for the same reason. Two drivers formatting the same
// facts would eventually format them differently, and the difference would show
// up as a support question rather than as a test failure.

import { LIMITS } from './limits.mjs'
import { plainLine } from './verify.mjs'

/**
 * The wave-state skip reason meaning the per-run verification cap was already
 * spent.
 *
 * A function rather than a constant so a prompt or a banner can name it too: two
 * literals is how the printed banner and the recorded count would come to
 * disagree about what "cap exhausted" means, and only one of them would be wrong
 * in a way anyone noticed.
 */
export function capExhaustedSkipReason() {
  return 'verify-cap-reached'
}

/**
 * The three verification conditions a receipt reports, read out of a wave-state
 * object.
 *
 * The Workflow host could not read that file and asked its closing agent for the
 * same three facts. The CLI reads it directly — one fewer hop, and one statement
 * of which skip reason means the cap was spent.
 */
export function closingFromWaveState(state) {
  if (!state || !Array.isArray(state.skippedVerifications)) return null
  const reasons = state.skippedVerifications.map(s => (s && s.reason) || '').filter(Boolean)
  return {
    skippedVerificationReasons: reasons,
    capExhaustedVerifications: reasons.filter(r => r === capExhaustedSkipReason()).length,
    unresolvedErrors: Array.isArray(state.unresolved) ? state.unresolved.length : undefined
  }
}

/**
 * The strict tail's figures, read off the run manifest (design D7).
 *
 * They used to arrive through `--host-observed`, because the tail ran inside
 * the Workflow host and the CLI never saw it. The tail is a CLI-emitted program
 * now (`emit-strict-tail-from-cli`), so every one of these was adjudicated,
 * counted or recorded by `interlock run` itself and is read back from where it
 * was written rather than reported by the party it describes.
 *
 * An absent field stays absent. A lean run never reviewed, and `null` — "never
 * found out" — is a different fact from a review that found nothing, which is
 * the distinction the outcome corpus's control group depends on.
 *
 * @param {object|null} manifest the run manifest (`.claude/ship/run.json`)
 * @returns {{review: object|null, remediation: object|null,
 *   remediationRounds: number|undefined, handoff: object|null,
 *   autonomy: object|null}}
 */
export function tailFromManifest(manifest) {
  const m = manifest || {}
  const counts = m.review && m.review.counts ? m.review.counts : null
  return {
    // Flattened to the field names `buildReceipt` and `formatRunSummary` read,
    // so neither has to know that the manifest nests them under `counts`.
    review: counts
      ? {
          raised: counts.raised,
          dismissed: counts.dismissed,
          droppedByQuality: counts.droppedByQuality,
          surviving: counts.surviving,
          blockers: counts.blockers
        }
      : null,
    remediation: m.remediation || null,
    // What the run CONSUMED, never the published cap — and only when a review
    // ran at all, so a lean run reports unobserved rather than zero rounds.
    remediationRounds: m.review ? m.fixRoundsRun || 0 : undefined,
    handoff: m.handoff || null,
    // Storage only, and deliberately not printed: the ladder is experimental
    // and a level means nothing to the reader (the retired autonomy-record
    // prompt said so itself). Carried here so a reader of the manifest can see
    // that the close recorded one.
    autonomy: m.autonomy || null
  }
}

/**
 * The merge-confidence block a receipt carries (design D11): the verdict and its
 * shape, and no text. The close hands over a whole assessment whose reasons and
 * evidence lines can quote a finding's title and the file it names, so this
 * reduces it to the verdict, the score, the worst band, the counts, the ids of
 * the signals that drove it and the flag names. `undefined` when the run did not
 * assess — never a zero score and never a default verdict.
 *
 * Import-free like the rest of this module; `lib/run-log.mjs`'s whitelist bounds
 * and validates the same fields again on the way to disk.
 */
function mergeConfidenceBlock(assessment) {
  if (!assessment || typeof assessment !== 'object' || Array.isArray(assessment)) return undefined
  const ids = list =>
    (Array.isArray(list) ? list : [])
      .map(entry => (entry && typeof entry === 'object' ? entry.id : entry))
      .filter(id => typeof id === 'string' && id.length > 0)
  return {
    verdict: assessment.verdict,
    score: assessment.score,
    worstBand: assessment.worstBand,
    counts: assessment.counts && typeof assessment.counts === 'object' ? { ...assessment.counts } : undefined,
    driving: ids(assessment.driving),
    flags: (Array.isArray(assessment.flags) ? assessment.flags : [])
      .filter(f => f && typeof f === 'object' && typeof f.id === 'string' && typeof f.flag === 'string')
      .map(f => ({ id: f.id, flag: f.flag }))
  }
}

/**
 * The run's receipt payload: what this run observed about itself, in the field
 * names `lib/run-log.mjs`'s `run-receipt` whitelist copies by name.
 *
 * Pure. Every field is either observed or `undefined`. Nothing here substitutes
 * a zero for a value the run never found out: the writer turns an absent field
 * into `null`, and `null` reads as unknown. A receipt that reported an
 * unobserved review as zero blockers would flatter exactly the halted runs this
 * record exists to explain.
 *
 * @param {{
 *   change?: string,
 *   summary?: object,
 *   degradations?: string[],
 *   planFingerprint?: string,
 *   leftoverTaskIds?: string[],
 *   host?: {id?: string, billing?: string, hooks?: boolean, usage?: boolean,
 *     cacheAccounting?: boolean|'hook'},
 *   lanesStoppedByHost?: number, schemaResultsMissing?: number,
 *   toolsDeniedInLanes?: number, modelSubstitutions?: number,
 *   permissionPrompts?: number, autoModeDenials?: number,
 *   surface?: string, stateHome?: string, mergeConfidence?: object
 * }} input the six counts are passed only when the run observed agents at all
 *   (a host record or a sidecar); leaving one out records it as unobserved
 */
export function buildReceipt(input) {
  const source = input || {}
  const summary = source.summary || {}
  const closing = summary.closing || null
  const plan = summary.plan || null
  const review = summary.review || null
  // A commit reported made with no sha was never shown: it reads as no report at all.
  const commit = (summary.commit && summary.commit.ok === true && !hasCommit(summary) ? null : summary.commit) || null

  // The two path sets, in their own group rather than on `closing`: a host that
  // could not read the wave state must still be able to report these, and a
  // host that could not read these must not make `closing` look present.
  //
  // A set is carried only when the close actually read one. Anything else — no
  // close at all, a read that failed, a host that could not run the readers —
  // is `undefined`, which the writer records as unobserved.
  const paths = summary.paths || null
  const touched = paths && Array.isArray(paths.touchedPaths) ? paths.touchedPaths : undefined
  const predicted = paths && Array.isArray(paths.predictedPaths) ? paths.predictedPaths : undefined

  // surviving counts blockers and warnings together, so the warning count is
  // the difference — and only when both halves were actually observed. A
  // negative difference means the two counts disagree, which is reported as
  // unknown rather than as a number nobody measured.
  const surviving = review && Number.isFinite(review.surviving) ? review.surviving : undefined
  const blockers = review && Number.isFinite(review.blockers) ? review.blockers : undefined
  const warnings =
    surviving !== undefined && blockers !== undefined && surviving >= blockers
      ? surviving - blockers
      : undefined

  // Which host ran this, and the three ways it may have been weaker than the
  // default one (design D8). Recorded rather than inferred from the id: a
  // reader comparing two receipts should not have to know that `acp` over the
  // Claude binary has hooks and `acp` over anything else does not, and the
  // outcome corpus's comparisons are only meaningful if the run said so itself.
  const host = source.host && typeof source.host === 'object' ? source.host : null

  // A count the run measured, zero included, or `undefined`. Never a default:
  // a run that saw no host record and no sidecar observed no agent, and a zero
  // here would file it beside a run that watched every lane and found nothing.
  const measured = value => (typeof value === 'number' && Number.isFinite(value) ? value : undefined)
  const named = value => (typeof value === 'string' && value.length > 0 ? value : undefined)

  return {
    type: 'run-receipt',
    change: source.change,
    host: host
      ? {
          id: host.id,
          billing: host.billing,
          hooks: host.hooks,
          usage: host.usage,
          // Recorded per run so a reader can PARTITION the corpus rather than
          // average across it: cache figures exist on some hosts and not others,
          // and that asymmetry is stated rather than engineered away.
          cacheAccounting: host.cacheAccounting,
          // The effort capability the host declared (flag, negotiated or
          // unsupported), so a reader can tell a run whose effort was applied
          // from one where it could not be. `null` when the manifest predates
          // the capability, never the assumed `flag`.
          effort: host.effort ?? null
        }
      : undefined,
    waves: (Array.isArray(summary.waves) ? summary.waves : []).map(wave => ({
      wave: wave.wave,
      ok: wave.ok,
      failed: wave.failed,
      notAttempted: wave.notAttempted,
      // The task ids whose handoff packet was rejected though the task reported
      // success. Absent stays absent: a run that predates the field recorded no
      // such fact, and `[]` would assert that it looked and found none. Spread
      // rather than assigned, so an absent field is no key at all: an own key
      // holding `undefined` still widens the row's whitelisted shape.
      ...(wave.reportRejected !== undefined ? { reportRejected: wave.reportRejected } : {})
    })),
    // The inter-wave verify budget the run fixed at its start, and where it came
    // from. Carried, never recomputed: the receipt reports what the run used.
    verifyBudget:
      summary.verifyBudget && typeof summary.verifyBudget === 'object'
        ? { ...summary.verifyBudget }
        : undefined,
    // Measured from the runtime's own counter and carried, not computed by
    // anyone downstream. Element by element, because these entries ride on the
    // same summary the review findings and suite output do.
    spend: (Array.isArray(summary.spend) ? summary.spend : []).map(entry => ({
      wave: entry.wave,
      outputTokens: entry.outputTokens,
      // The input side, carried on exactly the terms the output side is: named
      // element by element, never spread, and absent where the host reported
      // nothing. `cacheCreationInputTokens` stays a per-tier object all the way
      // through — a prefix written for five minutes and one written for an hour
      // are different prices, and flattening them here could not be undone.
      cacheReadInputTokens: entry.cacheReadInputTokens,
      cacheCreationInputTokens: entry.cacheCreationInputTokens
    })),
    outputTokens: summary.outputTokens,
    cacheReadInputTokens: summary.cacheReadInputTokens,
    cacheCreationInputTokens: summary.cacheCreationInputTokens,
    planReused: plan ? plan.reused === true : undefined,
    planStatus: plan ? plan.status : undefined,
    planReason: plan ? plan.reason : undefined,
    planFingerprint: source.planFingerprint,
    reviewRaised: review ? review.raised : undefined,
    reviewSurviving: surviving,
    reviewBlockers: blockers,
    reviewWarnings: warnings,
    remediationRounds: summary.remediationRounds,
    // These three are what the degradation block reads, from the same place, so
    // the receipt's counts and the printed banners cannot come apart.
    skippedVerifications: closing ? (closing.skippedVerificationReasons || []).length : undefined,
    capExhaustedVerifications: closing ? closing.capExhaustedVerifications : undefined,
    unresolvedErrors: closing ? closing.unresolvedErrors : undefined,
    leftoverTaskIds: source.leftoverTaskIds,
    mergeConfidence: mergeConfidenceBlock(source.mergeConfidence),
    halted: Boolean(summary.halted),
    haltReason: summary.halted || undefined,
    // Tri-state, and the reason the field is not just the sha: a run told not to
    // commit reports false, a run that halted before it ever reached a commit
    // step reports unknown, and those are different facts about the same absent
    // sha. `commitSkipped` is set only where the run chose to stop — never
    // inferred from the sha being missing.
    committed: commit ? commit.ok === true : summary.commitSkipped === true ? false : undefined,
    commit: commit && commit.ok === true ? commit.sha : undefined,
    // Which of the two missing commits it was, and why: only when one was owed.
    ...commitFields(summary),
    // The two path sets, read at close and carried here — never the commit
    // step's own account of what it committed. An absent set stays absent (the
    // writer turns it into `null`) and takes a stated reason with it: `[]` would
    // assert that a commit touched nothing, and this set is the denominator of
    // an indicator, so that error would be silent and systematic.
    touchedPaths: touched,
    touchedPathsReason: touched
      ? undefined
      : (paths && paths.touchedPathsReason) ||
        (commit && commit.ok !== true
          ? 'the commit step reported failure, so no commit identifier was recorded'
          : summary.commitSkipped === true
            ? 'the run was invoked so that it does not commit'
            : paths
              ? 'the run recorded no commit identifier'
              : 'the run did not reach its close, so no path set was read'),
    predictedPaths: predicted,
    predictedPathsComplete: predicted ? paths.predictedPathsComplete === true : undefined,
    predictedPathsReason:
      predicted && paths.predictedPathsComplete === true
        ? undefined
        : (paths && paths.predictedPathsReason) ||
          (paths
            ? 'the executed plan could not be read back at close'
            : 'the run did not reach its close, so the executed plan was never read'),
    degradations: source.degradations,
    // What the run observed about its agents (design D8), copied by name. The
    // close counts them off the host records and the sidecar; this only
    // carries what it was handed, so the banners and the counts cannot come
    // apart through a second derivation here.
    lanesStoppedByHost: measured(source.lanesStoppedByHost),
    schemaResultsMissing: measured(source.schemaResultsMissing),
    toolsDeniedInLanes: measured(source.toolsDeniedInLanes),
    modelSubstitutions: measured(source.modelSubstitutions),
    permissionPrompts: measured(source.permissionPrompts),
    autoModeDenials: measured(source.autoModeDenials),
    // Where the run ran and where its corpora went (design D14), as `run start`
    // recorded them — never re-resolved at close, so one run names one home.
    surface: named(source.surface),
    stateHome: named(source.stateHome),
    // Which release produced the run (design D17), copied as recorded. Absent
    // when the run recorded none; the trajectory writer omits the key then.
    cliVersion: named(source.cliVersion),
    pluginVersion: named(source.pluginVersion)
  }
}

/**
 * Every degradation this run accepted, derived from what was recorded.
 *
 * The block used to print whatever happened to be in a `banners` accumulator, so
 * silence and cleanliness were indistinguishable: the push sites covered graph,
 * test profile, model routing, three skip reasons and e2e, while cap exhaustion
 * and unresolved errors pushed nothing at all. An accumulator can only report
 * what someone remembered to push — which is the exact property this exists to
 * remove. So the run conditions are read back from the wave state, and the
 * absence of a close is itself reported.
 */
export function degradationLines({ banners = [], closing = null, hostBanners = [] } = {}) {
  const out = [...banners, ...hostBanners]

  if (!closing) {
    out.push(
      'CLOSING STEP OUTCOME UNKNOWN: the run ended before its close could read the wave state, so ' +
        'the conditions it reads back — skipped verifications, cap exhaustion, unresolved errors — ' +
        'were never observed'
    )
  } else {
    for (const reason of closing.skippedVerificationReasons || []) {
      out.push(`VERIFICATION SKIPPED: reason=${reason}`)
    }
    if (closing.capExhaustedVerifications > 0) {
      out.push(
        `VERIFY CAP EXHAUSTED: ${closing.capExhaustedVerifications} inter-wave checkpoint(s) were ` +
          `skipped because the per-run verification cap was already spent`
      )
    }
    if (closing.unresolvedErrors > 0) {
      out.push(
        `UNRESOLVED ERRORS CARRIED PAST A WAVE: ${closing.unresolvedErrors} — the fix budget was ` +
          `spent and the run continued because the errors were reported as not blocking`
      )
    }
  }

  // Deduplicate: a skip reason can be both banner-pushed as it happened and
  // read back from the state at the end, and printing it twice reads as two
  // skips.
  return [...new Set(out)]
}

// Whether two absolute paths name the same directory for the purpose of the
// `state home:` row. Import-free like the rest of this module, so it compares
// text: trailing separators are ignored and nothing touches the filesystem. A
// home recorded through a symlink and a cwd reached through its real path read
// as different, which prints a row naming a real path — never a lost one.
function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const trim = p => (p.length > 1 ? p.replace(/[\\/]+$/, '') || p.slice(0, 1) : p)
  return trim(a) === trim(b)
}

/** Is a commit on record: one the commit step reported made, by its sha. */
function hasCommit({ commit } = {}) {
  return Boolean(commit) && commit.ok === true && typeof commit.sha === 'string' && commit.sha.trim() !== ''
}

// The note a commit agent leaves about the stage marker it could not write
// (`publishStageLine`). It has a banner of its own and is never git's reason.
const STAGE_NOTE = /^\W*stage[ -]marker\b/i

/**
 * Why a run that owed a commit has none on record, or `null` when there is
 * nothing to say: it committed, it was told not to, or it halted first (a halt
 * says "No commit is on record" itself).
 *
 * Two facts and two words. A commit step that reported failure is NOT COMMITTED,
 * with the reason it gave. A commit step that reported nothing is UNKNOWN: its
 * commit may have landed, and `commitUnreported` is set by the close, which
 * knows that a commit was owed. One that reported a commit and named none is
 * UNKNOWN too. A summary built without any of these reads as before.
 *
 * The reason is an agent's transcript of a tool's output, so it is one plain line
 * held to `LIMITS.commitReasonChars`.
 *
 * @param {{halted?: string|false, commit?: object|null, commitSkipped?: boolean, commitUnreported?: boolean}} summary
 * @returns {{word: 'NOT COMMITTED'|'COMMIT UNKNOWN', reason: string}|null}
 */
export function commitProblem({ halted, commit, commitSkipped, commitUnreported } = {}) {
  if (halted || commitSkipped === true) return null
  if (commit && commit.ok === false) {
    const said = [commit.detail, commit.note]
      .filter(v => typeof v === 'string' && !STAGE_NOTE.test(v))
      .map(v => plainLine(v, LIMITS.commitReasonChars))
      .find(Boolean)
    return { word: NOT_COMMITTED, reason: said || 'the commit step reported failure and gave no reason' }
  }
  if (commit && commit.ok === true && !hasCommit({ commit })) {
    return { word: COMMIT_UNKNOWN, reason: 'the commit step reported success and named no commit, so whether git made one was never shown' }
  }
  if (commitUnreported === true && !commit) {
    return { word: COMMIT_UNKNOWN, reason: 'the commit step returned no result, so whether git made a commit was never reported' }
  }
  return null
}

const NOT_COMMITTED = 'NOT COMMITTED'
const COMMIT_UNKNOWN = 'COMMIT UNKNOWN'

/**
 * The same answer as the records carry it, on the receipt and on the terminal
 * event: `refused` or `unknown`, with the reason. No key at all for a run that
 * lacks nothing, so `committed: false` alone still reads "told not to commit".
 */
export function commitFields(summary) {
  const problem = commitProblem(summary)
  return problem
    ? { commitProblem: problem.word === NOT_COMMITTED ? 'refused' : 'unknown', commitProblemReason: problem.reason }
    : {}
}

/**
 * The summary's first line, exactly as `formatRunSummary` prints it.
 *
 * @param {{change?: string, halted?: string|false, leftoverTaskIds?: string[], commitProblem?: {word: string}|null}} input
 */
export function summaryHeadline({ change, halted, leftoverTaskIds, commitProblem: problem } = {}) {
  const leftover = Array.isArray(leftoverTaskIds) ? leftoverTaskIds : []
  if (halted) return `SHIP HALTED — ${halted}`
  // Before the leftovers: work nobody committed is lost by the next checkout, a
  // leftover box is not, and the leftover row prints under either headline.
  if (problem) return `SHIP ${problem.word} — ${change}`
  if (leftover.length) return `SHIP COMPLETE WITH LEFTOVERS — ${change}`
  return `SHIP COMPLETE — ${change}`
}

/**
 * What a halted run's two readers do next, one line each and the remedy first:
 * the agent that printed the summary, then the person picking the run up.
 * Pure and import-free.
 *
 * The person's line leads with the fix — the tests the `failing:` row names
 * when `failing` is set, the halt reason otherwise. With nothing left unticked
 * the ship command closes that line; with leftovers the steps are numbered,
 * each leading with its command. `leftoverIds` only decides whether the
 * `interlock tasks tick` step prints: `--ids` stays a placeholder naming
 * verified ids and is never filled from a leftover id (the same rule
 * `lib/resume-card.mjs` keeps).
 *
 * @param {string} change
 * @param {string[]} leftoverIds
 * @param {{failing?: boolean, pickUp?: 'commit'|'committed'|'no-work'|null}} [opts]  whether the
 *   summary prints a `failing:` row, and what is left when every box is ticked: `commit` after a run
 *   that did the work, `committed` once its commit is on record, `no-work` after one that found none.
 *   A ship run that reuses the plan dispatches nothing then, so none of them sends the reader to one.
 * @returns {string[]}
 */
export function pickUpSteps(change, leftoverIds, { failing = false, pickUp = null } = {}) {
  const leftover = Array.isArray(leftoverIds) ? leftoverIds : []
  // A summary built without a change prints the placeholder, as `--ids` does, never `undefined`.
  if (typeof change !== 'string' || !change.trim()) change = '<change>'
  const fix = failing ? 'fix the tests the failing: row names' : 'fix the halt reason above'
  const ship = `/interlock:ship ${change}`
  const steps = ["  agent: print this summary and stop here — the fix is the person's, on the next line."]
  if (!leftover.length) {
    const again = 'untick a task in tasks.md to have it run again'
    steps.push(
      pickUp === 'no-work'
        ? `  person: run the suite and commit yourself what git status still shows of this change, or ${again}.`
        : pickUp === 'commit'
          ? `  person: ${fix}, then run the suite and commit the files this run touched yourself — every task is ticked, so ${ship} dispatches nothing. Or ${again}.`
          : pickUp === 'committed'
            ? `  person: ${fix}. The commit is on record and every task is ticked, so ${ship} dispatches nothing; ${again}.`
            : `  person: ${fix}, then run ${ship} in a new session.`
    )
    return steps
  }
  steps.push(
    `  person: ${fix}, then:`,
    `    1. interlock tasks tick ${change} --ids <the ids you verified are done> — tick only the tasks you have checked are done`,
    `    2. ${ship} — in a new session`
  )
  return steps
}

/**
 * The human summary both hosts print, verbatim.
 *
 * The banner block is always printed, on a halt and on a clean run alike.
 * Silence is the failure mode it exists to remove: a summary with no banner
 * section is indistinguishable from a run that degraded and hid it.
 *
 * `runId`, `root`, `projectSlug`, `stateHome`, `unarchived` and
 * `resumeCard` all default so this stays callable exactly as it was before
 * design D7/D8/D9, the halt resume card and the state home added them — the
 * receipt module stays import-free either way.
 */
export function formatRunSummary({
  change,
  summary = {},
  flags = {},
  leftoverTaskIds = [],
  degradations = [],
  runId = undefined,
  root = undefined,
  projectSlug = undefined,
  stateHome = undefined,
  unarchived = null,
  resumeCard = null,
  mergeConfidence = null,
  choiceLines = null,
  advisorConsultsLine = null,
  spendLine = null,
  failingRow = null,
  evidencePath = null,
  pickUp = null
} = {}) {
  const leftover = Array.isArray(leftoverTaskIds) ? leftoverTaskIds : []
  const lines = []
  // The red-suite halt's `failing:` row, rendered by the close. Only on a halt.
  const failing = summary.halted && typeof failingRow === 'string' && failingRow ? failingRow : null

  const uncommitted = commitProblem(summary)
  lines.push(summaryHeadline({ change, halted: summary.halted, leftoverTaskIds: leftover, commitProblem: uncommitted }))
  if (failing) lines.push(`  ${failing}`)
  if (uncommitted) lines.push(`  no commit on record: ${uncommitted.reason}`)

  // Printed on a halt too: the run that stopped early is the one whose
  // unfinished work someone has to pick up, and the receipt carries this list
  // either way.
  if (leftover.length) {
    lines.push(`  leftover tasks (boxes still unchecked): ${leftover.join(', ')}`)
  }

  // Which path the plan took, always, in both directions. A run that silently
  // changed its own cost is the failure mode this block exists to remove, and
  // "there was no prior plan" is a reason like any other.
  if (summary.plan) {
    lines.push(
      summary.plan.reused
        ? `  PLAN REUSED (${summary.plan.status}): ${summary.plan.reason}`
        : `  PLAN REBUILT (${summary.plan.status}): ${summary.plan.reason}`
    )
  } else {
    lines.push(
      '  PLAN UNKNOWN: the run ended before the plan-reuse check reported, so whether the ' +
        'classifier ran was never observed'
    )
  }

  for (const wave of summary.waves || []) {
    lines.push(`  wave ${wave.wave ?? '?'} (${wave.kind}): ${wave.ok} ok, ${wave.failed} failed`)
  }
  // Their own row, after the wave rows rather than inside them: a task whose
  // packet was rejected is counted ok, and the wave line says so.
  const rejectedReports = (summary.waves || []).flatMap(wave =>
    Array.isArray(wave.reportRejected) ? wave.reportRejected : []
  )
  if (rejectedReports.length) {
    lines.push(`  handoff reports rejected: ${rejectedReports.join(', ')}`)
  }
  if (summary.review) {
    const r = summary.review
    lines.push(
      `  review: ${r.raised ?? '?'} raised, ${r.dismissed ?? 0} dismissed by skeptics, ` +
        `${r.droppedByQuality ?? 0} dropped as too weak to report, ${r.surviving ?? '?'} surviving`
    )
  }
  if (summary.remediation) {
    lines.push(
      `  remediation: ${summary.remediation.fixed ?? 0} fixed, ${summary.remediation.deferred ?? 0} deferred`
    )
  }
  if (summary.handoff) {
    if (flags.handoff) {
      lines.push(
        `  handoff: manual test plan ${summary.handoff.manualTestPlan ? 'written' : `skipped (${summary.handoff.skipReason || 'not UI-testable'})`}`
      )
    }
    if (summary.handoff.scenariosChecked) {
      const unconfirmed = summary.handoff.scenariosUnconfirmed || 0
      lines.push(
        `  conformance: ${summary.handoff.scenariosChecked - unconfirmed}/${summary.handoff.scenariosChecked} scenarios confirmed` +
          (unconfirmed ? ` — ${unconfirmed} unconfirmed, see conformance.md` : '')
      )
    }
    // The living requirements, counted on their own terms beside the scenarios
    // (design D5). Absent when the count is: a run that was not asked about
    // them, or whose handoff did not report, prints nothing rather than 0/0.
    const requirementsChecked = summary.handoff.requirementsChecked
    if (Number.isFinite(requirementsChecked) && requirementsChecked > 0) {
      const unconfirmedReqs = Number.isFinite(summary.handoff.requirementsUnconfirmed)
        ? summary.handoff.requirementsUnconfirmed
        : 0
      lines.push(
        `  living requirements: ${requirementsChecked - unconfirmedReqs}/${requirementsChecked} confirmed` +
          (unconfirmedReqs ? ` — ${unconfirmedReqs} unconfirmed, see conformance.md` : '')
      )
    }
  }
  if (hasCommit(summary)) lines.push(`  commit: ${summary.commit.sha}`)
  for (const note of summary.notes || []) lines.push(`  ${note}`)
  // The advisor tool's consults (decided by the close, which owns when it
  // prints): after the notes, so every existing line keeps its place.
  if (typeof advisorConsultsLine === 'string' && advisorConsultsLine.length > 0) lines.push(`  ${advisorConsultsLine}`)
  if (typeof spendLine === 'string' && spendLine.length > 0) lines.push(`  ${spendLine}`)

  // Identity rows (design D9): the join key a reader who was not watching uses
  // to find this run afterwards. `run:` is always printed — a halt before any
  // plan was adopted has no run id, and that absence is itself the fact.
  lines.push(
    typeof runId === 'string' && runId.length > 0
      ? `  run: ${runId}`
      : '  run: none — the run halted before a plan was adopted'
  )
  if (projectSlug !== undefined && projectSlug !== null) lines.push(`  project: ${projectSlug}`)
  if (root !== undefined && root !== null) lines.push(`  cwd: ${root}`)
  // Where the run's trajectory, outcome line, metrics and resume card went
  // (design D14), directly under the directory the close ran in, and only when
  // the two differ: a main-checkout run's summary stays byte-identical, and a
  // linked-worktree run tells its reader that its records are not in the tree
  // they are looking at.
  if (typeof stateHome === 'string' && stateHome.length > 0 && !samePath(stateHome, root)) {
    lines.push(`  state home: ${stateHome}`)
  }

  // The merge-confidence block (design D10), on a completed run only: a halt
  // never assessed, and a line here would read as if it had. The close hands
  // over the headline already rendered and the ids already grouped, so this
  // module derives neither. A group prints only when it has an entry; reasons
  // and evidence stay in the assessment file.
  if (!summary.halted && mergeConfidence && typeof mergeConfidence === 'object') {
    const mc = mergeConfidence
    if (typeof mc.headline === 'string' && mc.headline.length > 0) {
      lines.push(mc.headline)
      const groups = mc.groups && typeof mc.groups === 'object' ? mc.groups : {}
      const rows = [
        ['needs a fix', groups.fix],
        ['needs a person', groups.person],
        ['needs more evidence', groups.evidence]
      ]
      for (const [label, ids] of rows) {
        if (Array.isArray(ids) && ids.length) lines.push(`  ${label}: ${ids.join(', ')}`)
      }
      const flagged = (Array.isArray(mc.flags) ? mc.flags : []).filter(f => f && f.id && f.flag)
      if (flagged.length) lines.push(`  flags: ${flagged.map(f => `${f.id} ${f.flag}`).join(', ')}`)
      if (typeof mc.assessmentPath === 'string' && mc.assessmentPath.length > 0) {
        lines.push(`  assessment: ${mc.assessmentPath}`)
      }
    }
  }

  // The choices the change made without the owner, rendered by the close
  // (`lib/close-choices.mjs`) from the decision ledger. On a completed run only:
  // a halted one asks its reader for one thing, the fix.
  if (!summary.halted && Array.isArray(choiceLines)) lines.push(...choiceLines)

  // The resume card: the one file a halted run leaves for a reader who was not
  // watching. Printed only when one was actually written — a close that could
  // not write it says so in the degradation block instead, and a clean run has
  // nothing to resume.
  if (typeof resumeCard === 'string' && resumeCard.length > 0) {
    lines.push(`  resume card: ${resumeCard}`)
  }

  // A halt that recorded no commit says so, then tells the agent and the person
  // what each does next (ship/close-summary). formatRunSummary is only reached from a usable
  // manifest; the no-manifest and unusable-manifest closes build their own text.
  if (summary.halted) {
    if (!hasCommit(summary)) {
      lines.push('No commit is on record for this run.')
      // On record is all it says: a halt that came between the committer and its answer cannot know.
      if (summary.commitUnreported === true) {
        lines.push('  its commit step was started and never answered, so git may hold the commit: read `git log -1` before anything else.')
      }
    }
    // A halt after a recorded commit has nothing left to commit by hand.
    const left = pickUp === 'commit' && hasCommit(summary) ? 'committed' : pickUp
    for (const step of pickUpSteps(change, leftover, { failing: Boolean(failing), pickUp: left })) lines.push(step)
  }

  // A run that finished its work and has no commit to show for it. The remedy is
  // a commit, never a second ship: the work is in the tree and its boxes are ticked.
  if (uncommitted) {
    // The evidence record is a file the run wrote and no task names, so a commit
    // made by hand would leave it behind.
    const files = `the files this run touched${evidencePath ? `, its evidence record ${evidencePath} included,` : ''} yourself`
    lines.push(
      "  agent: print this summary and stop here — the commit is the person's, on the next line.",
      uncommitted.word === COMMIT_UNKNOWN
        ? `  person: read \`git log -1\` and \`git status\`; when the commit is not there, commit ${files}.`
        : `  person: fix the reason above, then commit ${files} — the work is in the working tree, and a new ship run is not needed.`
    )
  }

  // The next step of the settle loop (design D10 of
  // close-the-merge-request-loop): only on a clean close that recorded a commit.
  // Never on a halt, with leftovers, or when no commit is on record.
  if (!summary.halted && hasCommit(summary) && leftover.length === 0) {
    lines.push('NEXT — push the branch and open the pull request: /interlock:settle --create --review')
  }

  // The archive reminder (design D7): only on a clean, leftover-free close of
  // the change this run shipped. Never on a halt, never with leftovers — in
  // both cases the change is not complete, and the reminder must not claim
  // otherwise.
  if (!summary.halted && leftover.length === 0 && unarchived && unarchived.thisChange) {
    lines.push(`ARCHIVE PENDING — ${change}: after merge, run openspec archive ${change}`)
    if (unarchived.others > 0) {
      lines.push(`  also unarchived: ${unarchived.others} completed change(s) — run interlock drift`)
    }
  }

  lines.push('Do not start another ship run unless the user asks.')

  lines.push('')
  // A lean run must not look like --strict. Silence here is the same failure
  // mode the degradation block exists to remove.
  const skipped = []
  if (!flags.review) skipped.push('review')
  if (!flags.handoff) skipped.push('handoff')
  if (!flags.conformance) skipped.push('conformance')
  if (skipped.length) {
    lines.push(
      `LEAN SHIP: skipped ${skipped.join(', ')} — pass --review / --handoff / --strict to enable`
    )
  }

  if (degradations.length) {
    for (const banner of degradations) lines.push(banner)
  } else {
    lines.push(
      'No degradation banners — graph, test profile, model routing, verification and e2e were all clean.'
    )
  }

  return lines.join('\n')
}
