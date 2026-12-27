// The ship-run trajectory (design.md decision 1) — one append-only JSON Lines
// file per `/interlock:ship` run, so a halt can be reconstructed later.
//
// This is a different corpus from `.claude/learning/outcomes.jsonl`
// (`lib/outcomes.mjs`): outcomes is one summary line per planning→ship
// attempt and is explicitly not a gate. This file is per-step — every
// wave-state action, load-bearing CLI exit, agent spawn the workflow
// requested, and verify judgement — so that a halted run can be replayed
// without reading git history. Mixing the two corpora would poison the
// continuity corpus outcomes.mjs exists to keep clean.
//
// Third impure module in `lib/`, copying `lib/outcomes.mjs`'s contract:
//
//   1. **It never throws.** A read-only checkout or an unwritable `.claude/`
//      degrades to a reported no-op — see design.md's two-phase failure
//      policy. (The later reconstructability *gate* that turns a write
//      failure into a halt is a separate module, added in a later task.)
//   2. **It writes a fixed shape, not whatever it was handed.** Fields are
//      copied by name per event `type`, so handing the writer a fat object
//      (a verify result, a wave-state cursor) cannot leak suite logs, diffs,
//      or finding bodies into a file future agents will read back.
//
// Append-only, one JSON object per line. The reader (added with
// session-query, a later task) tolerates a torn final line the same way
// `outcomes.mjs` does: a log truncated by a crash costs at most the one
// record being written, never the records before it.
//
// `seq` is assigned by this writer, never by the caller: it is derived from
// the highest `seq` already present in the run's file, so a caller cannot
// invent contiguity that never happened.
//
// Exposed to skills as `interlock run-log append` (later tasks add
// `list`/`show`/`query`/`check`).

import {
  appendFileSync,
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  readFileSync,
  readSync,
  statSync
} from 'node:fs'
import { join } from 'node:path'

/** Where per-run trajectories live, relative to the repo root. */
export const SHIP_DIR = join('.claude', 'ship')

/** Directory holding one JSONL file per run, relative to the repo root. */
export const RUN_LOG_DIR = join(SHIP_DIR, 'runs')

/** Bump when the record shape changes, so old lines stay readable. */
export const RUN_LOG_SCHEMA = 'interlock.ship-run/1'

/** The event types a trajectory line may carry (design.md decision 2). */
export const RUN_LOG_TYPES = Object.freeze([
  'run-start',
  'wave-action',
  'cli-exit',
  'agent-spawn',
  // What the host observed about one agent after it returned (design D8). Added
  // under the same schema id: the type is additive, and every reader below
  // skips a type it does not handle rather than reporting it.
  'agent-result',
  'verify-judgement',
  'run-halt',
  'run-complete',
  'run-receipt',
  // What a test-first run's proof of its leading failing tests observed
  // (prove-the-leading-tests-fail-first, design §8). Additive under the same
  // schema id, like `agent-result`: a reader skips a type it does not handle.
  'red-proof'
])

/**
 * Where an `agent-result` observation came from: the runner host's `claude -p`
 * envelope, or the agent's own transcript read by the recorder hooks on the
 * Workflow host. Kept apart because the two do not see the same models
 * (design D6): a reader must be able to tell which evidence a banner stood on.
 */
export const AGENT_RESULT_SOURCES = Object.freeze(['envelope', 'transcript'])

/**
 * Which observation a model-substitution verdict read (design D6): the agent's
 * own assistant turns, or the session-wide per-model breakdown that also lists
 * the host's internal calls.
 */
export const MODEL_SCOPES = Object.freeze(['turns', 'session'])

/**
 * The surfaces a run may record on `run-start` and its receipt (design D14).
 * Anything else is recorded as absent, so a reader partitioning by surface
 * counts it with the runs that recorded none rather than inventing a fifth.
 */
export const RUN_SURFACES = Object.freeze(['main', 'linked-worktree', 'lane-worktree', 'unknown'])

/**
 * The three words a merge verdict may be recorded as on a receipt (design D11).
 * Mirrors `lib/merge-confidence.mjs`'s published verdicts; restated here because
 * this module's whitelist is the place a stray word is refused.
 */
export const MERGE_VERDICTS = Object.freeze(['MERGE', 'HUMAN', 'BLOCK'])

/** The two modes a run starts in — mirrors `lib/outcomes.mjs`'s `MODES`. */
export const RUN_MODES = Object.freeze(['checkpoint', 'continue'])

/** Verify contexts a `verify-judgement` event may report. */
export const VERIFY_CONTEXTS = Object.freeze(['inter-wave', 'final'])

/**
 * Agent kinds a `agent-spawn` event may report.
 *
 * Every `kind` the run program spawns must be listed here: the field mapper
 * coerces an unlisted value to `other` WITHOUT a warning, so a kind missing from
 * this list reads back as an indistinguishable `other` agent and any later
 * reader that segments spend or failure by kind cannot tell a remediation round
 * from a commit. `test/spine/run-log.test.mjs` walks the `kind:` literals in
 * `lib/run.mjs` against this list for exactly that reason.
 */
export const AGENT_KINDS = Object.freeze([
  'implementer',
  'planner',
  'ping',
  'verify',
  'review',
  'skeptic',
  'remediate',
  'handoff',
  'commit',
  'spec-session',
  'other'
])

/**
 * The `effort` an `agent-spawn` row records for a spawn that carried none: it
 * ran at the host's (the session's) effort. Written rather than left out, so a
 * new row with no effort never reads like a row written before the field
 * existed. A row with no `effort` key is "not recorded"; a `null` is a value
 * that was not a usable string; neither is this token.
 */
export const EFFORT_INHERITED = 'inherit'

/** Wave-state sources a `wave-action` event may report. */
export const WAVE_SOURCES = Object.freeze([
  'create',
  'next',
  'record-batch',
  'record-verify',
  // The proof of the leading failing tests. Listed so the mapper does not turn
  // it into `null`, which would label the proof an inter-wave check.
  'record-red-proof',
  'replan'
])

/** The bound on one free-text field. `lib/interrupted.mjs` bounds a note's reason to the same length. */
export const MAX_TEXT = 500
const MAX_NAME = 120
const MAX_LABEL = 200
const MAX_COMMAND = 120
const MAX_ACTION = 40
const MAX_HASH = 80

// Bounds for the two receipt path sets. Deliberately here rather than in
// `lib/limits.mjs`: that module publishes *policy* caps through
// `interlock limits`, and nothing halts on either of these. They bound what one
// receipt writes, exactly as `MAX_TEXT` and the `spill` bound already do, and a
// set that reaches the bound is recorded as truncated rather than silently
// shortened (see `pathSetTruncated`).
const MAX_PATH_SET = 200
const MAX_PATH = 300

/**
 * How many error strings one `agent-result` may carry, each bounded to
 * `MAX_TEXT`. A record-shape bound like `MAX_PATH_SET`, for the same reason it
 * lives here rather than in `lib/limits.mjs`: nothing halts on it, it only
 * bounds what one event writes. Exported because the runner's adapter bounds
 * the host record to the same figure before the record reaches the CLI.
 */
export const MAX_AGENT_ERRORS = 10

// How many model ids or denied tool names one `agent-result` may carry. A
// record-shape bound in the same class: a transcript names eight models at most
// (design D3), and a denial list's whole size travels on its `count`.
const MAX_AGENT_LIST = 20

function messageOf(err) {
  return (err && err.message) || String(err)
}

function isObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}

function text(value, max = MAX_TEXT) {
  if (typeof value !== 'string') return ''
  const s = value.replace(/\s+/g, ' ').trim()
  return s.length > max ? `${s.slice(0, max - 1)}…` : s
}

// Like `text`, but an empty result stays `null` rather than `''` — this file
// distinguishes "field not given" from "field given as empty string" for
// fields that are meaningfully absent (a task id, a wave label).
function nullableText(value, max = MAX_TEXT) {
  const s = text(value, max)
  return s ? s : null
}

function count(value) {
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return 0
  return Math.trunc(n)
}

function nullableCount(value) {
  if (value === null || value === undefined) return null
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) return null
  return Math.trunc(n)
}

// Judgements in this log are definite (a CLI already decided them), so unlike
// `outcomes.mjs`'s tri-state `bool`, an unrecognized value coerces to `false`
// rather than `null` — there is no "nobody said" here, only a caller that
// passed something malformed.
function boolStrict(value) {
  return value === true
}

// Tri-state, and the exception to the paragraph above: a receipt field has to
// keep "did not" apart from "never found out". Flooring an unobserved value to
// `false` would file a run that died before its commit step as a run that
// chose not to commit — the same defect `nullableCount` exists to prevent one
// type down. Same reasoning as `lib/outcomes.mjs`'s tri-state `bool`.
function nullableBool(value) {
  if (value === true) return true
  if (value === false) return false
  return null
}

// The per-wave tally group, built element by element with its own coercers.
// Passing the wave objects through — or spreading them — would defeat the
// whitelist one level down, and the summary a receipt is built from carries
// implementer handoffs and changed-file lists on those same objects.
function waveTallies(value) {
  if (!Array.isArray(value)) return []
  return value.filter(isObject).map(wave => ({
    wave: nullableText(typeof wave.wave === 'number' ? String(wave.wave) : wave.wave, MAX_NAME),
    ok: nullableCount(wave.ok),
    failed: nullableCount(wave.failed),
    notAttempted: nullableCount(
      Array.isArray(wave.notAttempted) ? wave.notAttempted.length : wave.notAttempted
    ),
    // A count, like `notAttempted`: ids are in the receipt and the outcome line.
    // Carried only when the receipt holds the key, so a receipt that predates the
    // field keeps the shape it had and reads unobserved, not clean.
    ...(wave.reportRejected !== undefined
      ? {
          reportRejected: nullableCount(
            Array.isArray(wave.reportRejected) ? wave.reportRejected.length : wave.reportRejected
          )
        }
      : {})
  }))
}

// The inter-wave verify budget the run fixed at its start and where it came from.
// Built by name for the same reason the tallies are; `null` when the receipt
// carries none (a run that predates the field, or one that never reached a budget).
function verifyBudgetBlock(value) {
  if (!isObject(value)) return null
  const block = {
    ms: nullableCount(value.ms),
    source: nullableText(value.source, MAX_NAME)
  }
  const timeoutMs = nullableCount(value.timeoutMs)
  if (timeoutMs !== null) block.timeoutMs = timeoutMs
  return block
}

// The per-wave spend group, built element by element for the same reason
// `waveTallies` is: it comes off the orchestrator's `summary`, and spreading a
// wave object through would defeat the whitelist one level down.
//
// `nullableCount` on the figure, never `count`. A host with no token accounting,
// a runtime that stops exposing it mid-run, and a malformed value must all read
// as unknown — a `0` would assert a wave that spent nothing, which is never true
// of a wave that ran agents, so the error would be silent and systematic.
function waveSpend(value) {
  if (!Array.isArray(value)) return []
  return value.filter(isObject).map(entry => ({
    wave: nullableText(typeof entry.wave === 'number' ? String(entry.wave) : entry.wave, MAX_NAME),
    outputTokens: nullableCount(entry.outputTokens),
    cacheReadInputTokens: nullableCount(entry.cacheReadInputTokens),
    cacheCreationInputTokens: cacheTiers(entry.cacheCreationInputTokens)
  }))
}

// How many lifetime tiers one record may carry. A bound, not a policy cap: the
// host reports two today, and the tier names are read off the source rather
// than enumerated here, so this is what keeps a malformed payload from writing
// an unbounded object into a file agents read back.
const MAX_CACHE_TIERS = 8

/**
 * The per-lifetime-tier cache-creation block, bounded and tri-state.
 *
 * The tier NAMES come from the host, so they are validated by shape rather than
 * against a list this module would have to keep in step with an adapter. A
 * malformed key is dropped; a malformed figure is `null`, never `0`.
 *
 * `null` for a record that carried no decomposition at all — a host with no
 * cache accounting — which is a different fact from `{}`. Never summed into one
 * total: the two tiers are priced differently and the flattening is
 * irreversible (design D7).
 */
function cacheTiers(value) {
  if (!isObject(value)) return null
  const out = {}
  for (const [tier, figure] of Object.entries(value)) {
    if (!/^[a-z][a-z0-9_]{0,39}$/.test(tier)) continue
    out[tier] = nullableCount(figure)
    if (Object.keys(out).length >= MAX_CACHE_TIERS) break
  }
  return out
}

/**
 * The receipt's host block, bounded and tri-state throughout.
 *
 * Absent for a run whose close never named a host, which is a different fact
 * from a host that declared it has no hooks: the first is a receipt this reader
 * cannot compare, the second is a run that was deliberately weaker. Flooring
 * either to `false` would file them as the same run.
 */
function hostBlock(value) {
  if (!isObject(value)) return null
  return {
    id: nullableText(value.id, MAX_NAME),
    billing: nullableText(value.billing, MAX_NAME),
    hooks: nullableBool(value.hooks),
    usage: nullableBool(value.usage),
    // Declared separately from `usage` and recorded separately, so a reader can
    // partition a corpus by whether cache figures were obtainable at all rather
    // than averaging a measured figure against an absent one.
    cacheAccounting: cacheAccountingValue(value.cacheAccounting),
    // Bounded text, not an enum: a receipt written before the effort
    // capability existed reads `null` (not recorded), never `flag` or
    // `unsupported`.
    effort: nullableText(value.effort, MAX_NAME)
  }
}

// `true` and `false` as a host declared them, or `'hook'` — the value only a
// close whose every briefed spawn joined with recorded usage may set (design
// D5). Tri-state like `nullableBool` for everything else, so a receipt written
// before `hook` existed reads its boolean exactly as it always did, and a
// reader partitions "figures obtainable" as `true` or `'hook'`.
function cacheAccountingValue(value) {
  if (value === true || value === false || value === 'hook') return value
  return null
}

function enumOf(allowed, value, fallback = null) {
  return typeof value === 'string' && allowed.includes(value) ? value : fallback
}

// A cost the host estimated, in dollars. A number or nothing: `nullableCount`
// would truncate it to whole dollars and read a numeric string or `true` as a
// figure. Never added to a price table — it is the host's client-side
// estimate, kept beside the token figures rather than reconciled with them.
function nullableAmount(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return null
  return value
}

// The cache-creation figure of one agent, in the two shapes the sources report
// (design D2/D3): both lifetime tiers when the source split them, or `{ total }`
// when it carried only a total and the split is unknown. Tiers win when both
// are present, and the total is never derived from them nor they from it — the
// tiers are priced differently and a flattening cannot be undone. `null` for a
// source that reported no decomposition at all, which is not `{}` and not 0.
function agentCacheCreation(value) {
  if (!isObject(value)) return null
  if ('ephemeral_5m' in value || 'ephemeral_1h' in value) {
    return { ephemeral_5m: nullableCount(value.ephemeral_5m), ephemeral_1h: nullableCount(value.ephemeral_1h) }
  }
  if ('total' in value) return { total: nullableCount(value.total) }
  return null
}

// One agent's own usage, element by element. Absent as a whole when the source
// carried none; a figure the source omitted is `null` inside a present block.
function agentUsage(value) {
  if (!isObject(value)) return null
  return {
    inputTokens: nullableCount(value.inputTokens),
    outputTokens: nullableCount(value.outputTokens),
    cacheReadInputTokens: nullableCount(value.cacheReadInputTokens),
    cacheCreationInputTokens: agentCacheCreation(value.cacheCreationInputTokens),
    // Written only when the source carried a count, so a usage from another
    // source or an older release is written as before. Stored normalised, like
    // every sibling count: a numeric string `"2"` is written as 2.
    ...(nullableCount(value.largestPromptTokens) !== null
      ? { largestPromptTokens: nullableCount(value.largestPromptTokens) }
      : {}),
    ...(nullableCount(value.otherRateRequests) !== null
      ? { otherRateRequests: nullableCount(value.otherRateRequests) }
      : {})
  }
}

// The host's permission denials for one lane: how many, and which tools. Never
// the tool input — the host record carries it beside the tool name, and it is
// whatever command or file body the lane tried to run.
function permissionDenials(value) {
  if (!isObject(value)) return null
  return {
    count: nullableCount(value.count),
    tools: nullableStringArray(value.tools, MAX_AGENT_LIST, MAX_NAME)
  }
}

// An agent kind that was given is coerced the way `agent-spawn` coerces it, so
// an unlisted one reads as `other`; one that was never given is absent, because
// a host record on its own does not say what kind of agent it observed.
function agentKind(value) {
  if (typeof value !== 'string' || !value.trim()) return null
  return enumOf(AGENT_KINDS, value, 'other')
}

// The merge-confidence block (design D11), built field by field. The source at
// the close is a whole assessment whose reasons and evidence lines can quote a
// finding's title and the file it names, so nothing is spread and the only
// strings kept are the verdict (against the three published words), the band,
// signal ids and flag names, each bounded. `null` when the receipt carries no
// block: a run that never assessed is not a run with a zero score.
/** The two ways an owed commit is missing (`commitFields` in `lib/receipt.mjs`). */
const COMMIT_PROBLEMS = Object.freeze(['refused', 'unknown'])

const MERGE_COUNT_KEYS = Object.freeze(['gating', 'clean', 'green', 'amber', 'red', 'unobserved', 'flagged'])

function mergeCounts(value) {
  const source = isObject(value) ? value : {}
  const out = {}
  for (const key of MERGE_COUNT_KEYS) out[key] = nullableCount(source[key])
  return out
}

function mergeConfidenceBlock(value) {
  if (!isObject(value)) return null
  return {
    verdict: enumOf(MERGE_VERDICTS, value.verdict, null),
    score: nullableCount(value.score),
    worstBand: nullableText(value.worstBand, MAX_NAME),
    counts: mergeCounts(value.counts),
    driving: Array.isArray(value.driving)
      ? value.driving.filter(v => typeof v === 'string' && v.trim()).map(v => text(v, MAX_NAME))
      : [],
    flags: Array.isArray(value.flags)
      ? value.flags
          .filter(f => isObject(f) && typeof f.id === 'string' && f.id.trim() && typeof f.flag === 'string' && f.flag.trim())
          .map(f => ({ id: text(f.id, MAX_NAME), flag: text(f.flag, MAX_NAME) }))
      : []
  }
}

// `{ version, <locator> }` or null, built field by field. A block with no
// readable version is unknown, not a block of nulls that reads as a recorded one.
function versionBlock(value, locatorKey) {
  if (!isObject(value)) return null
  const version = nullableText(value.version, MAX_NAME)
  if (version === null) return null
  return { version, [locatorKey]: nullableText(value[locatorKey], MAX_PATH) }
}

function stringArray(value, max = MAX_TEXT) {
  if (!Array.isArray(value)) return []
  return value.filter(v => typeof v === 'string').map(v => text(v, max))
}

// Tri-state array, and the reason `stringArray` could not be reused for the two
// receipt path sets: it floors an absent source to `[]`, which would file "this
// run made no commit" as "a commit touched nothing". That is the same collapse
// `nullableCount` and `nullableBool` exist to prevent one type down, and here it
// would be the denominator of an indicator — a measured zero invented out of an
// absent measurement. `null` means unobserved; `[]` means observed and empty.
//
// Bounded on both axes: at most `max` entries, each at most `maxLength`
// characters. A source past the bound is cut here and marked truncated by
// `pathSetTruncated` from the same source, so the two can never disagree.
function nullableStringArray(value, max = MAX_PATH_SET, maxLength = MAX_PATH) {
  if (!Array.isArray(value)) return null
  return value
    .filter(v => typeof v === 'string' && v.trim())
    .slice(0, max)
    .map(v => text(v, maxLength))
}

// Whether a path set reached its bound, derived from the same source the set is
// derived from rather than reported by the caller. A truncated set is not the
// set the run touched or predicted, and a reader comparing over it would be
// comparing over a denominator nobody stated. `null` when the set itself is
// unobserved: an unread set was not truncated, it was never read.
function pathSetTruncated(value, max = MAX_PATH_SET) {
  if (!Array.isArray(value)) return null
  return value.filter(v => typeof v === 'string' && v.trim()).length > max
}

// Safe as a path segment: bounded, no separators, no traversal. `runId` is
// generated internally (design.md: a UUID stored on the frozen wave-state),
// but this module also accepts it from a CLI argument, so it is validated
// like any other externally-supplied path component.
export function isSafeId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,128}$/.test(value) && !value.includes('..')
}

// The red-proof event's groups, each built field by field so a record handed
// whole cannot carry a name or a transcript into the trajectory.
const PROOF_OUTCOME_KEYS = ['red', 'passes', 'notShown', 'couldNotRun', 'unproven']
const PROOF_LEFT_OUT_KEYS = ['bound', 'outsideCwd', 'notInTree']

function countsOf(keys, value) {
  const source = isObject(value) ? value : {}
  return Object.fromEntries(keys.map(key => [key, count(source[key])]))
}

function proofCounts(value) {
  return countsOf(PROOF_OUTCOME_KEYS, value)
}

function proofLeftOut(value) {
  return countsOf(PROOF_LEFT_OUT_KEYS, value)
}

function proofFiles(value) {
  if (!Array.isArray(value)) return []
  return value
    .filter(isObject)
    // A backstop only: `redProofEvent` already holds the list to the published
    // bound, and this module imports no policy module (the runner reaches it).
    .slice(0, MAX_PATH_SET)
    .map(file => ({ path: text(file.path, MAX_PATH), outcome: text(file.outcome, MAX_ACTION) }))
}

// Fields copied by name for each event `type`. Anything on the caller's input
// that is not listed here for the given `type` is dropped — this is the
// anti-leak guarantee from the module header, and it is what lets a caller
// hand this a whole verify result or wave-state cursor safely.
const TYPE_FIELDS = {
  'run-start': {
    mode: source => enumOf(RUN_MODES, source.mode, null),
    strict: source => boolStrict(source.strict),
    // The host session this run executed under, so a trajectory joins to the
    // host's own transcript by a key rather than by overlapping wall clocks.
    // Timestamp overlap is not an identity: two sessions in one project produce
    // overlapping windows that cannot be told apart without reading them.
    //
    // `nullableText`, never a synthesised substitute. A host that exposes no
    // session id records absent; deriving one from the runId, the pid or the
    // timestamp would put a key in the corpus that joins to nothing and looks
    // exactly like one that joins to something.
    sessionId: source => nullableText(source.sessionId, MAX_NAME),
    // Where the run ran and where its corpora went (design D14): the surface
    // the state-home resolver classified, the absolute home this run's
    // trajectory, outcome line, metrics and resume card were written under, and
    // the absolute working directory it ran in. A run in a linked worktree
    // writes its corpora to the main checkout, and a reader of the trajectory
    // there would otherwise not know which tree the run operated on. Absent on
    // a trajectory written before these existed, which a reader counts as
    // surface-unrecorded rather than as any named surface.
    surface: source => enumOf(RUN_SURFACES, source.surface, null),
    stateHome: source => nullableText(source.stateHome),
    cwd: source => nullableText(source.cwd),
    // Which release produced this run (design D17): the CLI that wrote it and,
    // when the run was given a plugin root, the plugin it was started under.
    // `plugin` is null for a run that was given none, never the CLI's version:
    // an unknown plugin is not the same fact as a plugin at the CLI's version.
    // Absent on a trajectory written before these existed.
    cli: source => versionBlock(source.cli, 'path'),
    plugin: source => versionBlock(source.plugin, 'root')
  },
  'wave-action': {
    action: source => nullableText(source.action, MAX_ACTION),
    wave: source => nullableText(source.wave, MAX_NAME),
    waveIndex: source => nullableCount(source.waveIndex),
    batchIndex: source => nullableCount(source.batchIndex),
    phase: source => nullableText(source.phase, MAX_ACTION),
    source: source => enumOf(WAVE_SOURCES, source.source, null)
  },
  'cli-exit': {
    command: source => text(source.command, MAX_COMMAND),
    exitCode: source => count(source.exitCode),
    // WHAT THIS MEASURES: the execution time of the CLI command that wrote this
    // event — argument parsing, the lib/ call it made, and this append. Nothing
    // else.
    //
    // WHAT IT DOES NOT MEASURE: how long the agent turn around that command
    // took. `cli/interlock` runs BETWEEN agent turns and cannot observe one, so
    // an interval here is CLI self-time and is typically a millisecond or two.
    // Reading it as agent wall clock would understate a turn by three orders of
    // magnitude — hence the sentence rather than a bare field name.
    //
    // Wave and run elapsed time are NOT recorded anywhere: they are derived
    // from `ts` deltas by `deriveWaveElapsed` below. A recorded copy could
    // disagree with the timestamps that produced it, and one of the two would
    // be wrong in a way no reader could see.
    //
    // `nullableCount`, so a command that did not measure itself stays absent. A
    // `0` would assert an instantaneous command.
    durationMs: source => nullableCount(source.durationMs)
  },
  'agent-spawn': {
    label: source => text(source.label, MAX_LABEL),
    model: source => nullableText(source.model, 60),
    kind: source => enumOf(AGENT_KINDS, source.kind, 'other'),
    taskId: source => nullableText(source.taskId, MAX_NAME),
    // What the spawn was asked to run at — a level, or `EFFORT_INHERITED` from
    // the live writers — never what a host applied (that is the adapter's own
    // effort-routing event). Bounded like every free-text field: an over-long
    // value is truncated, a non-string or empty one is null, key present.
    effort: source => nullableText(source.effort, MAX_ACTION)
  },
  // What the host observed about one agent after it returned (design D8): one
  // per host record on the runner, appended at the record path before any
  // tick, and one per joined agent on the Workflow host, appended at close
  // before the receipt. In the trajectory's fatal class like every other event
  // here — the caller decides that; this writer only reports.
  //
  // The source is a whole host record or a whole sidecar file, which carry the
  // lane's stdout, its result body and its tool inputs beside these fields, so
  // every field is named and the three nested groups are built field by field.
  //
  // Absent, never zero, throughout: each figure is something a host may or may
  // not have said, and a reader must be able to tell a lane that was denied
  // nothing from a lane nobody asked about.
  'agent-result': {
    label: source => text(source.label, MAX_LABEL),
    kind: source => agentKind(source.kind),
    agentId: source => nullableText(source.agentId, MAX_NAME),
    source: source => enumOf(AGENT_RESULT_SOURCES, source.source, null),
    subtype: source => nullableText(source.subtype, MAX_NAME),
    isError: source => nullableBool(source.isError),
    terminalReason: source => nullableText(source.terminalReason, MAX_NAME),
    errors: source => nullableStringArray(source.errors, MAX_AGENT_ERRORS, MAX_TEXT),
    permissionDenials: source => permissionDenials(source.permissionDenials),
    sessionId: source => nullableText(source.sessionId, MAX_NAME),
    numTurns: source => nullableCount(source.numTurns),
    // The model the run asked for, after the host's model map — the value a
    // substitution verdict compared against.
    modelRouted: source => nullableText(source.modelRouted, 60),
    // Two observations that do not mean the same thing (design D6): the models
    // of the agent's own assistant turns, and every model the session called,
    // the host's internal calls included. Both are kept, with the scope the
    // verdict read, so a reader can see which evidence a banner stood on and
    // every id the session called, not only the ones that decided.
    servedModels: source => nullableStringArray(source.servedModels, MAX_AGENT_LIST, MAX_NAME),
    sessionModels: source => nullableStringArray(source.sessionModels, MAX_AGENT_LIST, MAX_NAME),
    modelScope: source => enumOf(MODEL_SCOPES, source.modelScope, null),
    substituted: source => nullableBool(source.substituted),
    resultMissing: source => nullableBool(source.resultMissing),
    resultRecovered: source => nullableBool(source.resultRecovered),
    // The agent's own figures, not the wave's aggregate: a later per-agent
    // reader's input, and never folded into the receipt's output tokens.
    usage: source => agentUsage(source.usage),
    hostCostUsd: source => nullableAmount(source.hostCostUsd)
  },
  // The proof of the leading failing tests (design §8). Counts, paths and
  // outcomes only: no test name, no transcript, no output. A proof is red by
  // design, so it is deliberately not a `verify-judgement`.
  'red-proof': {
    wave: source => nullableCount(source.wave),
    counts: source => proofCounts(source.counts),
    leftOut: source => proofLeftOut(source.leftOut),
    files: source => proofFiles(source.files),
    skipped: source => nullableText(source.skipped)
  },
  'verify-judgement': {
    context: source => enumOf(VERIFY_CONTEXTS, source.context, null),
    halt: source => boolStrict(source.halt),
    reason: source => text(source.reason),
    unitStatus: source => nullableText(source.unitStatus, MAX_ACTION),
    spill: source => stringArray(source.spill, 300)
  },
  'run-halt': {
    reason: source => text(source.reason)
  },
  // A run that finished its work and whose commit is missing still completed: the
  // type stays, because other tools read it, and these two say what is wrong.
  'run-complete': {
    leftoverTaskIds: source => stringArray(source.leftoverTaskIds, MAX_NAME),
    commitProblem: source => enumOf(COMMIT_PROBLEMS, source.commitProblem, null),
    commitProblemReason: source => nullableText(source.commitProblemReason)
  },
  // The receipt: what the run observed about itself, so a trajectory file is
  // readable without the repository beside it. It is the largest payload in
  // this table and it is built from the orchestrator's whole `summary` object,
  // which holds a review result with finding bodies and a verify result with
  // suite output — so every field here is named, and the two nested groups are
  // built element by element rather than passed through.
  //
  // `nullable*` throughout, deliberately: a receipt written by a run that
  // halted before its review step must report the review counts as unobserved,
  // not as zero blockers. A corpus that reads absence as cleanliness would
  // systematically flatter exactly the runs it exists to explain.
  'run-receipt': {
    // Which host ran this and what it could not do. Copied by name and bounded
    // like everything else: the id is the runner's adapter (or the Workflow
    // host), and the three flags are the run's declared billing path, whether
    // this repository's guards were in force, and whether the host reported any
    // token usage at all. Absent on a receipt written before hosts declared
    // capabilities, which reads as unknown rather than as the Workflow host.
    host: source => hostBlock(source.host),
    waves: source => waveTallies(source.waves),
    verifyBudget: source => verifyBudgetBlock(source.verifyBudget),
    // Which release produced this run (design D17). Written only when known:
    // a receipt from a caller that never learned its versions carries no key,
    // which a reader takes as unknown, and the receipt key set stays what it
    // was for every run that does not know. See OMIT_WHEN_NULL.
    cliVersion: source => nullableText(source.cliVersion, MAX_NAME),
    pluginVersion: source => nullableText(source.pluginVersion, MAX_NAME),
    planReused: source => nullableBool(source.planReused),
    planStatus: source => nullableText(source.planStatus, MAX_ACTION),
    planReason: source => nullableText(source.planReason),
    planFingerprint: source => nullableText(source.planFingerprint, MAX_HASH),
    reviewRaised: source => nullableCount(source.reviewRaised),
    reviewSurviving: source => nullableCount(source.reviewSurviving),
    reviewBlockers: source => nullableCount(source.reviewBlockers),
    reviewWarnings: source => nullableCount(source.reviewWarnings),
    remediationRounds: source => nullableCount(source.remediationRounds),
    skippedVerifications: source => nullableCount(source.skippedVerifications),
    capExhaustedVerifications: source => nullableCount(source.capExhaustedVerifications),
    unresolvedErrors: source => nullableCount(source.unresolvedErrors),
    leftoverTaskIds: source => stringArray(source.leftoverTaskIds, MAX_NAME),
    // The merge verdict and its shape, no text (design D11): ids, counts and
    // flag names only. The receipt module hands over a block already reduced;
    // this whitelist is what holds if a caller hands a whole assessment.
    mergeConfidence: source => mergeConfidenceBlock(source.mergeConfidence),
    // Output-token spend, per wave and for the run. The figure is a cumulative
    // process-wide delta over the wave's span, so it includes the
    // orchestrator's own turns as well as the implementers' — it is the wave's
    // aggregate and never per-lane cost. No per-agent attribution is recorded,
    // and none can be obtained by dividing this by the lane count: the runtime
    // exposes one counter for the process, not one per agent.
    //
    // A host whose runtime exposes no accounting records these as absent (see
    // `cli/interlock-ship-acp`), which is a different fact from a run that
    // measured and found nothing.
    spend: source => waveSpend(source.spend),
    outputTokens: source => nullableCount(source.outputTokens),
    // The input side of the same span, under the same unknown-not-zero rule.
    // Cache creation stays split by the lifetime tier the host reported it
    // under: a prefix written for five minutes and one written for an hour are
    // priced differently, so a single total cannot be priced and no reader
    // could split it back apart.
    cacheReadInputTokens: source => nullableCount(source.cacheReadInputTokens),
    cacheCreationInputTokens: source => cacheTiers(source.cacheCreationInputTokens),
    halted: source => boolStrict(source.halted),
    haltReason: source => nullableText(source.haltReason),
    committed: source => nullableBool(source.committed),
    commit: source => nullableText(source.commit, MAX_NAME),
    // Present only when the run owed a commit and has none on record: `refused`
    // or `unknown`. `committed: false` without it is a run told not to commit.
    commitProblem: source => enumOf(COMMIT_PROBLEMS, source.commitProblem, null),
    commitProblemReason: source => nullableText(source.commitProblemReason),
    // The two path sets `interlock report` compares to answer "did the merged
    // diff match the plan". Copied by name and bounded like everything else
    // here, which matters more than usual: the source object these come off
    // carries the commit result and the executed plan, so a pass-through would
    // put diff hunks and file contents in a file future agents read back.
    //
    // The touched set is read from version control, never from the commit
    // agent's own account of what it committed — an agent that mis-listed its
    // own commit would silently move the indicator's denominator.
    touchedPaths: source => nullableStringArray(source.touchedPaths),
    touchedPathsTruncated: source => pathSetTruncated(source.touchedPaths),
    touchedPathsReason: source => nullableText(source.touchedPathsReason),
    // Path prediction is optional per task by design (`lib/waves.mjs`: a
    // classifier that cannot predict which files a task will touch must be able
    // to say nothing rather than guess), so the set alone cannot tell a plan
    // that predicted nothing extra from a plan that declined to predict. The
    // completeness marker carries that difference; the report excludes an
    // incomplete prediction rather than counting it as a run that went off-plan.
    predictedPaths: source => nullableStringArray(source.predictedPaths),
    predictedPathsTruncated: source => pathSetTruncated(source.predictedPaths),
    predictedPathsComplete: source => nullableBool(source.predictedPathsComplete),
    predictedPathsReason: source => nullableText(source.predictedPathsReason),
    degradations: source => stringArray(source.degradations),
    // What the run observed about its agents (design D8): lanes the host
    // stopped, success envelopes with no structured result, lanes with
    // permission denials, model substitutions, permission prompts and
    // auto-mode denials. `null` when no host record and no sidecar was ever
    // seen, and a measured zero otherwise — a Workflow run with no recorder
    // saw no agent at all, and filing it as zero would put it beside a run that
    // watched every lane and found nothing wrong.
    lanesStoppedByHost: source => nullableCount(source.lanesStoppedByHost),
    schemaResultsMissing: source => nullableCount(source.schemaResultsMissing),
    toolsDeniedInLanes: source => nullableCount(source.toolsDeniedInLanes),
    modelSubstitutions: source => nullableCount(source.modelSubstitutions),
    permissionPrompts: source => nullableCount(source.permissionPrompts),
    autoModeDenials: source => nullableCount(source.autoModeDenials),
    // Where the run ran and where its corpora went, on the same terms as
    // `run-start` (design D14), so a receipt read on its own still says so.
    surface: source => enumOf(RUN_SURFACES, source.surface, null),
    stateHome: source => nullableText(source.stateHome)
  }
}

// Fields that are left out of the line, rather than written as null, when the
// caller supplied nothing for them. Additive fields only: the line for a run
// that does not know its versions is byte-for-byte the line it always was.
const OMIT_WHEN_NULL = {
  'run-receipt': new Set(['cliVersion', 'pluginVersion', 'commitProblem', 'commitProblemReason']),
  'run-complete': new Set(['commitProblem', 'commitProblemReason'])
}

// A line whose `schema` is present and is not the one this CLI writes belongs
// to another release. It is never read as a current event: the same `type` may
// mean something else there (design D12). A line with no `schema` is read as it
// always was.
function foreignSchemaOf(parsed) {
  if (!isObject(parsed) || !Object.prototype.hasOwnProperty.call(parsed, 'schema')) return null
  if (parsed.schema === RUN_LOG_SCHEMA) return null
  return typeof parsed.schema === 'string' ? parsed.schema : JSON.stringify(parsed.schema)
}

/** Directory a run's trajectories live under, absolute from `root`. */
export function runLogDir(root) {
  return join(root, RUN_LOG_DIR)
}

/** Absolute path of one run's trajectory file. */
export function runLogPath(root, runId) {
  return join(runLogDir(root), `${runId}.jsonl`)
}

// If a previous append was torn mid-line (crash, full disk), a naive append
// would splice the new record onto the broken one and destroy two records
// instead of one. Reading the final byte is cheap and makes the log
// self-healing at the seam. Copied from `lib/outcomes.mjs`.
function endsWithNewline(file) {
  const size = statSync(file).size
  if (size === 0) return true
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(1)
    readSync(fd, buf, 0, 1, size - 1)
    return buf[0] === 0x0a
  } finally {
    closeSync(fd)
  }
}

// The next `seq` for a run is one past the highest `seq` already on disk —
// never supplied by the caller. A line that fails to parse (e.g. a torn
// final line left by a prior crash) is skipped for this purpose: the heal in
// `appendRunLogEvent` repairs the seam, this just refuses to trust a broken
// line's claimed `seq`.
function nextSeq(file) {
  if (!existsSync(file)) return 1
  try {
    const lines = readFileSync(file, 'utf8').split('\n')
    let max = 0
    for (const line of lines) {
      if (!line.trim()) continue
      try {
        const parsed = JSON.parse(line)
        if (foreignSchemaOf(parsed) !== null) continue
        if (isObject(parsed) && Number.isFinite(parsed.seq) && parsed.seq > max) {
          max = parsed.seq
        }
      } catch {
        // Torn or corrupt line: does not count toward seq. The append heal
        // below still protects it from being merged with the new record.
      }
    }
    return max + 1
  } catch {
    return 1
  }
}

/**
 * Append one trajectory event to `.claude/ship/runs/<runId>.jsonl`.
 *
 * Only `schema`, `ts`, `runId`, `change`, `seq`, `type`, and the fields listed
 * in `TYPE_FIELDS` for that `type` are ever written — anything else on
 * `input` is ignored, so a caller may pass a whole verify result or
 * wave-state cursor without leaking its text into the log.
 *
 * @param {string} root repo root; `.claude/ship/runs` is created beneath it
 * @param {{
 *   runId?: string,
 *   type?: 'run-start'|'wave-action'|'cli-exit'|'agent-spawn'|'agent-result'|'verify-judgement'|'run-halt'|'run-complete'|'run-receipt',
 *   change?: string,
 *   now?: Date|string,
 *   [field: string]: unknown
 * }} [input] extra keys are read only for the fields the given `type` declares
 * @returns {{written: boolean, path: string|null, reason: string|null, seq: number|null}}
 *   `reason` explains a `written: false` — it is never an exception
 */
export function appendRunLogEvent(root, input = {}) {
  try {
    if (typeof root !== 'string' || !root.trim()) {
      return { written: false, path: null, reason: 'no root directory given', seq: null }
    }
    if (!existsSync(root)) {
      return { written: false, path: null, reason: `root does not exist: ${root}`, seq: null }
    }
    const source = isObject(input) ? input : {}

    const runId = typeof source.runId === 'string' ? source.runId.trim() : ''
    if (!isSafeId(runId)) {
      return { written: false, path: null, reason: 'runId must be a non-empty safe identifier', seq: null }
    }

    const type = typeof source.type === 'string' ? source.type.trim() : ''
    const fields = TYPE_FIELDS[type]
    if (!fields) {
      return { written: false, path: null, reason: `type must be one of ${RUN_LOG_TYPES.join(', ')}`, seq: null }
    }

    const when = source.now instanceof Date ? source.now : new Date(source.now || Date.now())
    const iso = Number.isNaN(when.getTime()) ? new Date().toISOString() : when.toISOString()

    const dir = runLogDir(root)
    mkdirSync(dir, { recursive: true })
    const file = runLogPath(root, runId)

    // Assigned here, from what is already on disk — never trusted from the
    // caller (design.md decision 2).
    const seq = nextSeq(file)

    // Built key by key: see the module header. Nothing not named in
    // `TYPE_FIELDS[type]` is written, whatever the caller passed.
    const extra = {}
    const omit = OMIT_WHEN_NULL[type]
    for (const key of Object.keys(fields)) {
      const value = fields[key](source)
      if (value === null && omit && omit.has(key)) continue
      extra[key] = value
    }

    const payload = {
      schema: RUN_LOG_SCHEMA,
      ts: iso,
      runId,
      change: text(source.change, MAX_NAME) || 'unnamed',
      seq,
      type,
      ...extra
    }

    const prefix = existsSync(file) && !endsWithNewline(file) ? '\n' : ''
    // JSON.stringify never emits a raw newline, so one record is always one line.
    appendFileSync(file, `${prefix}${JSON.stringify(payload)}\n`)
    return { written: true, path: file, reason: null, seq }
  } catch (err) {
    // Deliberately swallowed: see the module header. The caller gets a
    // reason, never an exception — a run must not fail because its
    // trajectory could not grow (until the later reconstructability gate).
    return { written: false, path: null, reason: messageOf(err), seq: null }
  }
}

// ---------------------------------------------------------------------------
// Session-query (design.md decision 4) — read-only, never-throw, and tolerant
// of a torn or garbage line the same way `lib/outcomes.mjs`'s reader is:
// skip the bad line, keep the rest, report which line numbers were skipped.
// None of this interprets events as a new state machine; it reports the log.
// ---------------------------------------------------------------------------

/**
 * Read one run's trajectory back, in order.
 *
 * @param {string} root repo root
 * @param {string} runId
 * @returns {{
 *   path: string|null, exists: boolean,
 *   records: object[], skipped: Array<{line: number, reason: string}>,
 *   foreignLines: Array<{line: number, schema: string}>,
 *   reason: string|null
 * }}
 */
export function readRunLog(root, runId) {
  if (typeof root !== 'string' || !root.trim()) {
    return { path: null, exists: false, records: [], skipped: [], foreignLines: [], reason: 'no root directory given' }
  }
  if (!isSafeId(typeof runId === 'string' ? runId.trim() : '')) {
    return { path: null, exists: false, records: [], skipped: [], foreignLines: [], reason: 'runId must be a non-empty safe identifier' }
  }
  const path = runLogPath(root, runId.trim())
  try {
    if (!existsSync(path)) {
      return { path, exists: false, records: [], skipped: [], foreignLines: [], reason: null }
    }
    const lines = readFileSync(path, 'utf8').split('\n')
    const records = []
    const skipped = []
    const foreignLines = []
    lines.forEach((line, i) => {
      if (!line.trim()) return
      try {
        const parsed = JSON.parse(line)
        const foreign = foreignSchemaOf(parsed)
        if (foreign !== null) foreignLines.push({ line: i + 1, schema: foreign })
        else if (isObject(parsed)) records.push(parsed)
        else skipped.push({ line: i + 1, reason: 'line is not a JSON object' })
      } catch (err) {
        skipped.push({ line: i + 1, reason: messageOf(err) })
      }
    })
    return { path, exists: true, records, skipped, foreignLines, reason: null }
  } catch (err) {
    return { path, exists: true, records: [], skipped: [], foreignLines: [], reason: messageOf(err) }
  }
}

// Did either recorded path set reach its bound? Tri-state: `true` if either
// says so, `false` if both were observed untruncated, `null` if neither was
// observed — an unread set was not untruncated, it was never read.
function eitherTruncated(receipt) {
  const a = nullableBool(receipt.touchedPathsTruncated)
  const b = nullableBool(receipt.predictedPathsTruncated)
  if (a === true || b === true) return true
  if (a === null && b === null) return null
  return false
}

// One run's list-level summary: enough to tell runs apart without reading
// every event out to the caller.
function summarizeRunLog(root, runId) {
  const read = readRunLog(root, runId)
  const records = read.records
  const start = records.find(r => r.type === 'run-start')
  const halt = records.find(r => r.type === 'run-halt')
  const complete = records.find(r => r.type === 'run-complete')
  const receipt = records.find(r => r.type === 'run-receipt')
  return {
    runId,
    change: (start && start.change) || (records[0] && records[0].change) || null,
    halted: Boolean(halt) || Boolean(receipt && receipt.halted === true),
    haltReason: halt ? halt.reason : receipt ? nullableText(receipt.haltReason) : null,
    complete: Boolean(complete),
    // Reported separately from `complete`: a closed run with no receipt did not
    // reach its own close, and that is a finding rather than missing data. A
    // list that showed only `complete` would make the two indistinguishable.
    receipt: Boolean(receipt),
    committed: receipt ? nullableBool(receipt.committed) : null,
    commit: receipt ? nullableText(receipt.commit, MAX_NAME) : null,
    // Only on a run whose owed commit is missing, so any other summary is unchanged.
    ...(receipt && COMMIT_PROBLEMS.includes(receipt.commitProblem) ? { commitProblem: receipt.commitProblem } : {}),
    // Counts rather than the sets themselves — a list summary should not carry
    // four hundred path strings — but tri-state like `committed`, because the
    // whole value of these two fields is that "the run never found out" stays
    // apart from "the run measured nothing". A count of 0 is an observed empty
    // set; `null` is an unobserved one, and the reason says which.
    touchedPathCount: receipt && Array.isArray(receipt.touchedPaths) ? receipt.touchedPaths.length : null,
    touchedPathsReason: receipt ? nullableText(receipt.touchedPathsReason) : null,
    predictedPathCount: receipt && Array.isArray(receipt.predictedPaths) ? receipt.predictedPaths.length : null,
    predictedPathsReason: receipt ? nullableText(receipt.predictedPathsReason) : null,
    predictedPathsComplete: receipt ? nullableBool(receipt.predictedPathsComplete) : null,
    pathsTruncated: receipt ? eitherTruncated(receipt) : null,
    events: records.length,
    skipped: read.skipped.length,
    // Present only when there is something to say, so a summary of a trajectory
    // with no foreign line is the object it always was.
    ...(read.foreignLines.length ? { foreignLines: read.foreignLines.length } : {}),
    startedAt: start ? start.ts : (records[0] ? records[0].ts : null)
  }
}

/**
 * List every run that has a trajectory file, most recently started last.
 * Never throws: a missing or unreadable runs directory is an empty list, the
 * same way an absent outcomes corpus is empty rather than an error.
 *
 * @param {string} root repo root
 * @param {{change?: string}} [opts] filter to one change name
 * @returns {Array<ReturnType<typeof summarizeRunLog>>}
 */
export function listRunLogs(root, opts = {}) {
  if (typeof root !== 'string' || !root.trim()) return []
  const dir = runLogDir(root)
  let entries
  try {
    entries = existsSync(dir) ? readdirSync(dir) : []
  } catch {
    return []
  }
  const runIds = entries.filter(name => name.endsWith('.jsonl')).map(name => name.slice(0, -'.jsonl'.length))
  const summaries = runIds.map(runId => summarizeRunLog(root, runId))
  summaries.sort((a, b) => String(a.startedAt || '').localeCompare(String(b.startedAt || '')))
  const change = isObject(opts) && typeof opts.change === 'string' ? opts.change.trim() : ''
  return change ? summaries.filter(s => s.change === change) : summaries
}

/**
 * Read one run's trajectory, filtered by event type and/or halt-relevance.
 * `halted: true` narrows to the events that explain a halt — the `run-halt`
 * line itself, plus any `verify-judgement` that halted — rather than every
 * line in the run; combine with `type` to narrow further.
 *
 * @param {string} root repo root
 * @param {string} runId
 * @param {{type?: string, halted?: boolean}} [opts]
 * @returns {ReturnType<typeof readRunLog> } same shape as `readRunLog`, `records` filtered
 */
export function queryRunLog(root, runId, opts = {}) {
  const read = readRunLog(root, runId)
  let records = read.records
  const type = isObject(opts) && typeof opts.type === 'string' ? opts.type.trim() : ''
  if (type) records = records.filter(r => r.type === type)
  if (isObject(opts) && opts.halted === true) {
    records = records.filter(r => r.type === 'run-halt' || r.halt === true)
  }
  return { ...read, records }
}

/**
 * Per-wave elapsed time, derived from the timestamps the events already carry.
 *
 * There is deliberately no recorded wave-duration field for this to be checked
 * against: the `ts` values bound the wave, so recording a second copy would
 * create a value that can disagree with the one that produced it. This is the
 * only answer, which is why it cannot be contradicted.
 *
 * A wave opens at the first `wave-action` naming it and runs until the next one
 * names a different wave; everything in between is attributed to it. A wave
 * whose events are interleaved with a later re-entry (a replan sending the run
 * back through it) spans from its earliest event to its latest.
 *
 * The run's own close — its receipt and its halt/complete line — is attributed
 * to no wave. Those events happen after the last wave finished, and folding them
 * in would silently pad whichever wave happened to be last with the cost of
 * closing the run.
 *
 * Read-only and never throws: an unparseable `ts` is skipped, not guessed at.
 *
 * @param {object[]} records as returned by `readRunLog`/`queryRunLog`
 * @returns {Array<{wave: string, firstTs: string, lastTs: string, events: number, elapsedMs: number}>}
 */
export function deriveWaveElapsed(records) {
  const ordered = (Array.isArray(records) ? records : [])
    .filter(isObject)
    .slice()
    .sort((a, b) => (Number(a.seq) || 0) - (Number(b.seq) || 0))

  const spans = new Map()
  const CLOSING = new Set(['run-receipt', 'run-halt', 'run-complete'])
  let current = null
  for (const r of ordered) {
    if (CLOSING.has(r.type)) {
      current = null
      continue
    }
    // An `agent-result` is timestamped when the CLI recorded the observation,
    // not when the agent ran: on the Workflow host that is the close, and
    // folding it in would pad the last wave with everything between its last
    // event and the close. On the runner it lands beside the record path's own
    // events, which already bound the wave, so skipping it loses nothing.
    if (r.type === 'agent-result') continue
    if (r.type === 'wave-action' && r.wave !== null && r.wave !== undefined && String(r.wave).trim()) {
      current = String(r.wave)
    }
    if (current === null) continue
    const at = Date.parse(r.ts)
    if (!Number.isFinite(at)) continue
    const found = spans.get(current)
    if (!found) {
      spans.set(current, { wave: current, firstTs: r.ts, lastTs: r.ts, first: at, last: at, events: 1 })
      continue
    }
    found.events += 1
    if (at < found.first) {
      found.first = at
      found.firstTs = r.ts
    }
    if (at > found.last) {
      found.last = at
      found.lastTs = r.ts
    }
  }

  return [...spans.values()].map(s => ({
    wave: s.wave,
    firstTs: s.firstTs,
    lastTs: s.lastTs,
    events: s.events,
    elapsedMs: s.last - s.first
  }))
}

// One path set, rendered so an unobserved set can never be read as an empty
// one. `unknown` carries the recorded reason; an observed empty set says out
// loud that it was observed. Neither renders as blank and neither renders
// as `[]`, which a reader would take for a measured zero.
function pathSetLine(label, set, reason, truncated) {
  if (!Array.isArray(set)) {
    return `${label}: unknown (${text(reason) || 'no reason recorded'})`
  }
  const mark = truncated === true ? ', TRUNCATED at the recorded bound — a prefix, not the whole set' : ''
  if (!set.length) return `${label}: none — observed and empty${mark}`
  return `${label}: ${set.length} path(s)${mark}: ${set.join(', ')}`
}

// An absent receipt field is rendered as `unknown`, never as `0` or as blank.
// The generic `k=null` rendering below would be technically accurate and read
// as noise; `0 blockers` would read as a clean review that never ran.
function receiptLines(r) {
  const show = v => (v === null || v === undefined ? 'unknown' : String(v))
  const out = []
  out.push(r.halted === true ? `halted: ${show(r.haltReason)}` : 'halted: no')
  const reuse = r.planReused === true ? 'reused' : r.planReused === false ? 'rebuilt' : 'unknown'
  out.push(`plan: ${reuse} (${show(r.planStatus)}), fingerprint ${show(r.planFingerprint)}`)
  for (const wave of Array.isArray(r.waves) ? r.waves : []) {
    out.push(
      `wave ${show(wave.wave)}: ${show(wave.ok)} ok, ${show(wave.failed)} failed, ` +
        `${show(wave.notAttempted)} not attempted` +
        (typeof wave.reportRejected === 'number' && wave.reportRejected > 0
          ? `, ${wave.reportRejected} report(s) rejected`
          : '')
    )
  }
  out.push(
    `review: ${show(r.reviewRaised)} raised, ${show(r.reviewSurviving)} surviving, ` +
      `${show(r.reviewBlockers)} blockers, ${show(r.reviewWarnings)} warnings`
  )
  out.push(`remediation rounds: ${show(r.remediationRounds)}`)
  out.push(
    `verifications skipped: ${show(r.skippedVerifications)} ` +
      `(cap exhausted: ${show(r.capExhaustedVerifications)})`
  )
  out.push(`unresolved errors carried past a wave: ${show(r.unresolvedErrors)}`)
  // Framed on the line itself, not left to a schema comment nobody reading a
  // terminal will open: the figure covers everything that ran in the wave's
  // span, orchestrator turns included. A reader who takes it for implementer
  // cost, or divides it by the lane count, gets a number the run never measured.
  out.push('output tokens (aggregate over the wave span — orchestrator turns included, not implementer cost):')
  const spend = Array.isArray(r.spend) ? r.spend : []
  if (!spend.length) out.push('  per wave: none recorded')
  for (const entry of spend) out.push(`  wave ${show(entry.wave)}: ${show(entry.outputTokens)}`)
  out.push(`  run total: ${show(r.outputTokens)}`)
  const leftover = Array.isArray(r.leftoverTaskIds) ? r.leftoverTaskIds : []
  out.push(`leftover tasks: ${leftover.length ? leftover.join(', ') : 'none'}`)
  out.push(
    `commit: ${
      r.commit
        ? r.commit
        : r.committed === true
          ? 'created, no identifier recorded'
          : r.commitProblem
            ? `${r.commitProblem} — ${show(r.commitProblemReason)}`
            : r.committed === false
              ? 'no commit was made'
              : 'unknown'
    }`
  )
  out.push(pathSetLine('paths touched (read from version control)', r.touchedPaths, r.touchedPathsReason, r.touchedPathsTruncated))
  out.push(pathSetLine('paths predicted (from the executed plan)', r.predictedPaths, r.predictedPathsReason, r.predictedPathsTruncated))
  out.push(
    `  prediction complete: ${
      r.predictedPathsComplete === true
        ? 'yes — every executed task declared its paths'
        : r.predictedPathsComplete === false
          ? 'no — at least one executed task declared none'
          : 'unknown'
    }`
  )
  const degradations = Array.isArray(r.degradations) ? r.degradations : []
  out.push(`degradations: ${degradations.length ? '' : 'none recorded'}`.trimEnd())
  for (const line of degradations) out.push(`  ${line}`)
  return out
}

// One line that says how many lines this CLI would not read and which schema
// the first one named, so a trajectory from another release is not mistaken for
// a short one.
function foreignNote(foreignLines) {
  const n = foreignLines.length
  return `  ${n} foreign-schema line(s) skipped (first: ${foreignLines[0].schema}, line ${foreignLines[0].line}) — written by another release, not read as events`
}

/** Human-readable rendering of `readRunLog` / `queryRunLog`, for the CLI. */
export function formatRunLog(result) {
  if (!result.exists) return `RUN LOG — none recorded (${result.path ?? RUN_LOG_DIR})\n`
  const lines = [`RUN LOG — ${result.records.length} event(s)`]
  if (result.skipped.length) {
    lines.push(`  ${result.skipped.length} unreadable line(s) skipped: ${result.skipped.map(s => s.line).join(', ')}`)
  }
  if (Array.isArray(result.foreignLines) && result.foreignLines.length) {
    lines.push(foreignNote(result.foreignLines))
  }
  const OMIT = new Set(['schema', 'ts', 'runId', 'change', 'seq', 'type'])
  for (const r of result.records) {
    if (r.type === 'run-receipt') {
      lines.push(`  #${r.seq}\t${r.type}`)
      for (const line of receiptLines(r)) lines.push(`    ${line}`)
      continue
    }
    const extra = Object.keys(r)
      .filter(k => !OMIT.has(k))
      // `durationMs` is the one field the generic renderer would misreport: the
      // fallback would print `durationMs=null`, and any tidier version of that
      // ("", `0ms`) would read as a command that took no time. An unmeasured
      // duration says so, and a measured one carries its unit so nobody reads
      // CLI self-time as an agent turn.
      .map(k =>
        k === 'durationMs'
          ? `durationMs=${r[k] === null || r[k] === undefined ? 'unknown' : `${r[k]}ms`}`
          : `${k}=${JSON.stringify(r[k])}`
      )
      .join(' ')
    lines.push(`  #${r.seq}\t${r.type}${extra ? `\t${extra}` : ''}`)
  }
  // Derived here rather than read from a field, because there is no field: see
  // `deriveWaveElapsed`. Said out loud so a reader knows which of the two kinds
  // of number this is.
  const elapsed = deriveWaveElapsed(result.records)
  if (elapsed.length) {
    lines.push('  WAVE ELAPSED — derived from event timestamps, not a recorded field')
    for (const w of elapsed) {
      lines.push(`    wave ${w.wave}: ${w.elapsedMs}ms across ${w.events} event(s)`)
    }
  }
  return lines.join('\n') + '\n'
}

// ---------------------------------------------------------------------------
// Reconstructability gate (design.md decision 4 / spec "Reconstructability is
// a gate invariant") — read-only itself; the CLI decides what a non-zero
// result means. Checks the three things the spec names: contiguous seq from
// 1, a run-start, a closing run-halt/run-complete, plus a logged cli-exit for
// every wave-state/verify-judge invocation. The last one is checkable purely
// from the log's own shape because both `wave-state` (via `wave-action`) and
// `verify judge` (via `verify-judgement`) always append their `cli-exit` in
// the same call that appends the semantic event — so a 1:1 count is exactly
// what "one per invocation" means here.
// ---------------------------------------------------------------------------

/**
 * @param {string} root repo root
 * @param {string} runId
 * @returns {{ok: boolean, runId: string, problems: string[], events: number}}
 */
export function checkRunLog(root, runId) {
  const read = readRunLog(root, runId)
  const problems = []

  if (!read.exists) {
    problems.push(`no trajectory file found for run ${runId}`)
    return { ok: false, runId, problems, events: 0 }
  }
  if (read.reason) problems.push(`trajectory unreadable: ${read.reason}`)
  if (read.skipped.length) {
    problems.push(`${read.skipped.length} unreadable line(s): ${read.skipped.map(s => s.line).join(', ')}`)
  }

  if (read.foreignLines.length) {
    problems.push(
      `${read.foreignLines.length} foreign-schema line(s), first tagged ${read.foreignLines[0].schema}: ` +
        'a trajectory written in part by another release cannot be reconstructed by this CLI'
    )
  }

  const records = read.records
  if (!records.length) problems.push('trajectory has no events')

  const seqs = records.map(r => r.seq).filter(n => Number.isFinite(n)).sort((a, b) => a - b)
  for (let i = 0; i < seqs.length; i++) {
    if (seqs[i] !== i + 1) {
      problems.push(`sequence gap: expected seq ${i + 1}, found ${seqs[i]}`)
      break
    }
  }

  if (!records.some(r => r.type === 'run-start')) problems.push('missing a run-start event')
  if (!records.some(r => r.type === 'run-halt' || r.type === 'run-complete')) {
    problems.push('missing a run-halt or run-complete event')
  }

  // `run-receipt` is a valid type and deliberately NOT in the required set: a
  // run that halted before reaching its own close could not have written one,
  // and refusing to reconstruct such a run would withhold exactly the
  // trajectory a reader most needs. Two of them is a different matter — a run
  // has one close, so it has one receipt.
  const receipts = records.filter(r => r.type === 'run-receipt').length
  if (receipts > 1) {
    problems.push(`${receipts} run-receipt events: a run has one close and therefore one receipt`)
  }

  const invocations = records.filter(r => r.type === 'wave-action' || r.type === 'verify-judgement').length
  const exits = records.filter(r => r.type === 'cli-exit').length
  if (exits < invocations) {
    problems.push(`${invocations - exits} wave-state/verify-judge invocation(s) missing a cli-exit`)
  }

  return { ok: problems.length === 0, runId, problems, events: records.length }
}

/** Human-readable rendering of `checkRunLog`, for the CLI. */
export function formatRunLogCheck(result) {
  return result.ok
    ? `RECONSTRUCTABLE — run ${result.runId}, ${result.events} event(s)\n`
    : `INCOMPLETE — run ${result.runId}: ${result.problems.join('; ')}\n`
}

/** Human-readable rendering of `listRunLogs`, for the CLI. */
export function formatRunLogList(runs) {
  if (!runs.length) return '(no runs recorded)\n'
  return (
    runs
      .map(
        r =>
          `${r.runId}\tchange=${r.change ?? '(unknown)'}\t` +
          `${r.halted ? `HALTED (${r.haltReason || 'no reason recorded'})` : r.complete ? 'complete' : 'in-progress'}\t` +
          `commit=${r.commitProblem ? r.commitProblem : r.commit ? r.commit : r.committed === false ? 'none' : r.committed === true ? 'created' : 'unknown'}\t` +
          `events=${r.events}${r.skipped ? ` skipped=${r.skipped}` : ''}${r.foreignLines ? ` foreign=${r.foreignLines}` : ''}` +
          // Said out loud rather than left to inference: a closed run with no
          // receipt did not reach its own close, which is a finding.
          `${r.receipt ? '' : '\tno receipt recorded'}`
      )
      .join('\n') + '\n'
  )
}
