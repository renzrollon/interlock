// The `interlock settle` subcommand family: everything the `settle` skill's review loop
// reads off the CLI instead of typing itself (design D13 of
// close-the-merge-request-loop). `comment` and `replies` render the two things
// a reader sees on the pull request; `remediate-brief` and `conformance-brief`
// print the briefings the loop hands its workers, and `remediate-brief --out`
// keeps the briefing's record; `fixer-result` checks what a fixer wrote back
// against the ids that record lists, so the deferrals are decided once, by the
// briefing, and never worked out again after the fixer ran; `test-paths` names the files
// a fixer touched that the test guard would have refused; `tree-check` says
// whether the working tree is clean before the loop stages anything.
// `conformance-brief --out` keeps the confirmation briefing's record, and
// `handoff-check` checks the worker's cited rows against it and the working tree,
// writing the handoff the verdict reads; the citation rule lives in
// `lib/settle-handoff.mjs`. `validation` renders the comment posted beside the
// findings, and with `--summary` the three lines the description's testing
// section carries, from the pass's records; the renderer lives in
// `lib/settle-validation.mjs`.
// `description-brief` prints the facts a pull request description is written
// from, and `description-check` checks the description the platform holds
// (spec: review/pull-request-description); their rules live in
// `lib/settle-description.mjs`.
// `answer-comments`, `answer-cut` and `answer-reply` answer a review somebody
// posted on the pull request; their reads and writes live in
// `lib/settle-answer-cli.mjs` (spec: review/posted-review-answer).
// `proof-brief`, `merge-tree` and `proof-run` plan, build and test the merge result `--tester`
// proves a pull request on, `proof-check` checks and scans what it captured, and `proof` renders
// the one comment and checks the post; they live in `lib/settle-proof-cli.mjs` (specs: review/proof-capture,
// review/proof-comment).
//
// Every refusal is exit 1, the reason on standard error and nothing on standard
// output: the skill branches on the exit status. `remediate-brief` exiting 1
// with a reason that starts `STOP: ` is the loop's stop signal, and
// `description-check` exiting 1 with one that starts `DESCRIPTION INCOMPLETE: `
// is its verdict; any other exit 1 is an input the caller must not act on.
// The tester's verbs begin a refusal with a name of its own, such as `MERGE RESULT HAS
// CONFLICTS:`, and the skill reads that name.
// Two exit 1s print: `tree-check` on a dirty tree (the dirty list on stdout,
// the verdict on stderr), and `description-check --json` on an incomplete
// description (the verdict object on stdout, the reason on stderr).
//
// Reviewer-written text is untrusted: it is posted on the pull request under
// the account of whoever ran the skill. Titles, files and stray severities go
// through `inertSpan`; descriptions and suggestions go in a code fence no line
// of the text can close. Same-key findings are one finding: `survivingOf`
// merges them at the highest severity before anything renders or plans.
//
// The entry file's own helpers come in as `io` — `emit`, `die`, `readStdin`,
// `readFindingsInput`, and `livingListFor` for the conformance gather, which
// needs the entry file's git readers — so stdout and exit codes stay exactly the
// CLI's. Without `io.livingListFor` the living list is reported as not built,
// with that reason, never dropped quietly.

import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, relative, resolve } from 'node:path'

import { inspectChange, resolveChange } from './artifacts.mjs'
import { buildChecklist } from './conformance.mjs'
import { fenced, isObject, notProvenGaps, placeOf, severityOf, summaryOf, survivingOf, titleOf } from './comment-parts.mjs'
import { TOLERANCE_BAND, findingId, findingKey } from './findings.mjs'
import { INTAKE_DIR, INTAKE_FILE } from './intake-record.mjs'
import { LIMITS } from './limits.mjs'
import { inertSpan } from './merge-confidence.mjs'
import { NOTES_PATH } from './notes.mjs'
import { assembleSettleRemediatePrompt } from './prompts/settle-remediate.mjs'
import { coverageLine, proseUnreadClause } from './review-proof.mjs'
import { planRemediation } from './remediate.mjs'
import { answerCommentsCommand, answerCutCommand, answerReplyCommand } from './settle-answer-cli.mjs'
import { checkHandoff } from './settle-handoff.mjs'
import { mergeTreeCommand, proofBriefCommand, proofCheckCommand, proofCommand, proofRunCommand } from './settle-proof-cli.mjs'
import { dispositionRows, sayWrite, writeSettleReplies } from './settle-record.mjs'
import { isCommitSha, renderSummary, renderValidation } from './settle-validation.mjs'
import { INCOMPLETE_PREFIX, assembleDescriptionBrief, checkDescription, deltaRequirements, locateSources } from './settle-description.mjs'
import { capabilityOf } from './spec-text.mjs'
import { isTestPath, loadTestProfile, testRootsFromProfile } from './test-paths.mjs'

export const SETTLE_SUBCOMMANDS = Object.freeze([
  'comment',
  'replies',
  'remediate-brief',
  'fixer-result',
  'conformance-brief',
  'test-paths',
  'tree-check',
  'staging-pathspecs',
  'archived-change',
  'description-brief',
  'description-check',
  'handoff-check',
  'validation',
  'answer-comments',
  'answer-cut',
  'answer-reply',
  'proof-brief',
  'merge-tree',
  'proof-run',
  'proof-check',
  'proof'
])

const USAGE_LINES = Object.freeze({
  comment: 'interlock settle comment --review <file> --head <sha> --round <n> [--json]',
  replies: 'interlock settle replies --before <file> --after <file> --head <sha> [--result <file>] [--metrics <change>] [--json]',
  'remediate-brief':
    'interlock settle remediate-brief --review <file> --round <n> --change <name> --head <sha> [--pr <n>] [--profile <file>] [--result <file>] [--previous <file>] [--out <file>] [--json]',
  'fixer-result':
    'interlock settle fixer-result --result <file> --review <file> --round <n> [--head <sha>] [--brief <file> | [--profile <file>] [--previous <file>]] [--json]',
  'conformance-brief':
    'interlock settle conformance-brief <change> --changed <files|-> --base <ref> --head <sha> [--result <file>] [--out <file>] [--json]',
  'test-paths': 'interlock settle test-paths --changed <files|-> [--profile <file>] [--protected-only [--nul]] [--json]',
  'tree-check': 'interlock settle tree-check --change <name> --status <file|-> [--json]',
  'staging-pathspecs': 'interlock settle staging-pathspecs --change <name> --nul',
  'archived-change': 'interlock settle archived-change --name-status <file|-> [--json]',
  'description-brief': 'interlock settle description-brief [<change>] --changed <files|-> --base <ref> [--json]',
  'description-check': 'interlock settle description-check --file <file|-> [--from-json <key>] [--change <name>] [--json]',
  'handoff-check': 'interlock settle handoff-check --brief <file> --reply <file> [--out <file>] [--head <sha>] [--json]',
  validation:
    'interlock settle validation --head <sha> --plan <file> --results <file> --verify <file> [--exec <file>] [--pipeline <file>] [--handoff <file>] [--review <file>] [--coverage <file>] [--evidence <file>] [--proof <file>] [--changed <files|->] [--summary [--unposted]] [--json]',
  'answer-comments': 'interlock settle answer-comments --github <file|-> (--comment <ref>... --out <file> --bodies <dir> | --list) [--json]',
  'answer-cut': 'interlock settle answer-cut (--comments <record> --findings <file> --head <sha> --out <file> [--ignored <file|->] [--all] | --findings <file> --paths) [--json]',
  'answer-reply': 'interlock settle answer-reply --posted <record> --head <sha> [--brief <file> --result <file>] [--json]',
  'proof-brief':
    'interlock settle proof-brief [<change>] --pr <file> --changed <files|-> [--plan <file>] [--linked <dir>] [--profile <file>] --out <file> [--json]',
  'merge-tree': 'interlock settle merge-tree --brief <file> ([--seal <seal>] [--unfetched <id,...>] --out <file> | --remove [--keep-out]) [--json]',
  'proof-run': 'interlock settle proof-run --brief <file> --trees <file> [--seal <seal>] --step <id> [--declined]',
  'proof-check': 'interlock settle proof-check --brief <file> [--seal <seal>] (--list | --trees <file> --findings <file> --out <file>) [--json]',
  proof:
    'interlock settle proof --manifest <file> [--seal <seal>] (--upload-lines --pr <n> | --out <file> --pr <n> [--uploads <dir>] | --rendered <file> | --posted <file> | --summary) [--json]'
})

export const SETTLE_HELP =
  `Usage:\n${SETTLE_SUBCOMMANDS.map(s => `  ${USAGE_LINES[s]}`).join('\n')}\n\n` +
  `The settle loop's renderers and checks. Each refusal exits 1 with the reason on standard\n` +
  `error and nothing on standard output.\n` +
  `  comment            the surviving findings of a head-bound review, each with a stable id\n` +
  `  replies            what each finding of the previous round became: fixed, not re-raised, open or new\n` +
  `  remediate-brief    the fixer's briefing for one round; exits 1 with "STOP: " when no round should be briefed\n` +
  `  fixer-result       checks a fixer's result against the ids its round was briefed (--brief: the record --out kept)\n` +
  `  conformance-brief  the scenario and living-requirement checklist, as a briefing for one worker (--out: its record)\n` +
  `  test-paths         which changed paths the test guard protects (--protected-only --nul feeds git restore)\n` +
  `  tree-check         whether git status -z --untracked-files=all is clean; exits 1 listing what is not\n` +
  `  staging-pathspecs  the round's staging pathspecs: . and one :(exclude) per tolerated path, NUL-terminated\n` +
  `  archived-change    the one change a pull request archived, from git diff --name-status -M; exits 1 naming the candidates\n` +
  `  description-brief  the facts a pull request description is written from: the Change: line, the delta and held requirements, the sources\n` +
  `  description-check  whether a description holds its seven sections and its Change: line; exits 1 with "DESCRIPTION INCOMPLETE: " when not\n` +
  `  handoff-check      checks the confirmation worker's cited rows against the briefing's record and writes the handoff the verdict reads\n` +
  `  validation         the comment posted beside the findings, bound to the head; --summary: the description's three testing lines\n` +
  `  answer-comments    the pull request comments --comment names, each body kept in --bodies (--list: every comment, nothing written)\n` +
  `  answer-cut         checks the findings copied from those comments and prints the cut; --out: the record the fix round reads (--paths: the files they name, for git check-ignore; --ignored: its answers)\n` +
  `  answer-reply       the one reply that gives every posted finding a row and a status\n` +
  `  proof-brief        plans the tester's pass: the scratch directory, the steps, and what needs the sandbox off\n` +
  `  merge-tree         writes the merge result, and each linked one, into the scratch directory (--remove: deletes it)\n` +
  `  proof-run          runs one step of the brief in its tree and records what it saw; exits with the step's own code\n` +
  `  proof-check        --list: the captured images to look at; else checks the record, scans every file and writes the manifest\n` +
  `  proof              the upload lines, the proof comment, the checks of its rendering and its post, or the description's one line\n`

/** The checked handoff `handoff-check` writes and the verdict's `--handoff` reads. */
export const DEFAULT_HANDOFF_PATH = '.claude/ship/settle/handoff.json'
/** The file the caller writes the confirmation worker's reply to, as returned (`conformance-brief`'s `resultPath`). */
export const DEFAULT_REPLY_PATH = '.claude/ship/settle/handoff-reply.json'
const PROFILE_REL = '.claude/testing/profile.json'

/** What every stop-rule refusal of `remediate-brief` starts with; no input refusal carries it. */
export const STOP_PREFIX = 'STOP: '

/** The replies table's legend: what "fixed" means, and what it does not. */
export const FIXED_LEGEND =
  "fixed = the round's fixer claimed it and a fresh review did not raise it again under the same file and title; not a confirmation."

/** The second legend line: a finding that went quiet with no fixer's claim behind it. */
export const NOT_RERAISED_LEGEND =
  'not re-raised = a fresh review did not raise it again, but no fixer claimed it: nothing shows it was fixed.'

/** The line `remediate-brief` adds after a `STOP:` when blockers or warnings survive that no round of this pass will fix. */
export const ANOTHER_PASS_PREFIX = 'ANOTHER PASS SUGGESTED: '

/** The line `remediate-brief` adds after a `STOP:` when findings were deferred, which no fix round can take. */
export const LEFT_FOR_A_PERSON_PREFIX = 'LEFT FOR A PERSON: '

/**
 * The suffix half of `isTestPath`, in words: its `/\.(test|spec)\.[a-z0-9]+$/i`
 * applied to the project-relative path. It protects with a profile even when
 * the profile names no test root.
 */
export const TEST_SUFFIX_RULE =
  'any path whose file name ends in .test.<ext> or .spec.<ext> (any letter case; <ext> is letters and digits)'

/**
 * The paths `tree-check` lets differ from HEAD: the summary the skill's §8
 * writes, and the notes file the nested review's `interlock note derive`
 * appends to. The skill's staging line excludes exactly these two, read from
 * `staging-pathspecs`. `dir` is the change's directory when it was read from the
 * archive (`openspec/changes/archive/<date>-<name>`); without it the summary is
 * the active change's.
 */
export function toleratedPaths(change, dir) {
  const home = typeof dir === 'string' && dir ? dir.replace(/\\/g, '/').replace(/\/+$/, '') : `openspec/changes/${change}`
  return [`${home}/settle-summary.md`, NOTES_PATH]
}

/** The directory a change's summary is written to: the archived one when only the archive holds the change. */
function changeDirFor(root, change) {
  const resolved = resolveChange(root, change, { archived: true })
  return resolved && resolved.archived === true ? resolved.dir : null
}

/** A flag's string value, or '' when it is absent or was given without one. */
const strFlag = (flags, key) => (typeof flags[key] === 'string' ? flags[key].trim() : '')

/** Refuse a missing required flag with the subcommand's usage line. */
function requireFlags(io, sub, flags, names) {
  const missing = names.filter(n => !strFlag(flags, n))
  if (missing.length) io.die(`settle ${sub} requires ${missing.map(n => `--${n}`).join(', ')}\nusage: ${USAGE_LINES[sub]}`)
}

function requireInt(io, sub, flags, key, min) {
  const raw = strFlag(flags, key)
  if (!/^\d+$/.test(raw) || Number(raw) < min) {
    io.die(`settle ${sub}: --${key} must be an integer of at least ${min} (got ${JSON.stringify(flags[key])})\nusage: ${USAGE_LINES[sub]}`)
  }
  return Number(raw)
}

/** A boolean flag. The parser hands a following non-flag token over as its value; that is refused, not read as true. */
function boolFlag(io, sub, flags, key) {
  const v = flags[key]
  if (v === undefined) return false
  if (v === true) return true
  io.die(`settle ${sub}: --${key} takes no value (got ${JSON.stringify(v)})\nusage: ${USAGE_LINES[sub]}`)
}

/**
 * An adjudicated review record: the file as the CLI reads any findings input,
 * refused when it carries no `surviving` list. A record that carries only raw
 * `findings` is a review nobody adjudicated, and rendering it would present
 * unadjudicated claims as the review's result. A posted record (`source:
 * "posted"`, written by `settle answer-cut`) has that shape and holds such
 * claims, so it is refused too, unless the caller says `posted`.
 */
export function loadReview(io, value, what, { posted = false } = {}) {
  if (value !== '-') {
    try {
      statSync(value)
    } catch (err) {
      io.die(`${what} ${value} could not be read: ${(err && err.message) || String(err)}`)
    }
  }
  const input = io.readFindingsInput(value, what)
  if (!posted && input?.source === 'posted') io.die(postedRefusal(what, value === '-' ? '(stdin)' : value))
  if (!input || Array.isArray(input) || !Array.isArray(input.surviving)) {
    io.die(
      `${what} ${value === '-' ? '(stdin)' : value} is not an adjudicated review: it carries no "surviving" list, ` +
        `so no finding could be adjudicated (produce it with "interlock review --out")`
    )
  }
  return input
}


/** Why a flag that names a review record does not take a posted one. */
const postedRefusal = (what, file) =>
  `${what} ${file} is a posted review's record: it holds claims nobody adjudicated, and only the fix round reads it`

/** Refuse a record that does not describe `head`: evidence about another commit is no evidence. */
function requireHead(io, record, what, file, head) {
  if (typeof record.head !== 'string' || !record.head) {
    io.die(`${what} ${file} records no head, so it is not bound to ${head}; produce it with "interlock review --out <file> --head ${head}"`)
  }
  if (record.head !== head) {
    io.die(`${what} ${file} describes another commit: it records ${record.head}, and the head is ${head}`)
  }
}



// --- comment ------------------------------------------------------------------

function commentCommand(io, flags, json) {
  requireFlags(io, 'comment', flags, ['review', 'head', 'round'])
  const round = requireInt(io, 'comment', flags, 'round', 0)
  const head = strFlag(flags, 'head')
  const record = loadReview(io, flags.review, '--review')
  requireHead(io, record, '--review', flags.review, head)
  const findings = survivingOf(record)
  const inTable = { inTable: true }
  const proof = record.proof && typeof record.proof === 'object' && !Array.isArray(record.proof) ? record.proof : null
  const proven = proof !== null && proof.proven === true

  // The tier a reader acts on first renders as it always did; suggestions follow inside one
  // <details> block headed by their count. A severity this code does not recognise stays in the
  // first tier, so nothing a reviewer raised is folded away unseen.
  const isSuggestion = f => f.severity === 'suggestion'
  const lead = findings.filter(f => !isSuggestion(f))
  const suggestions = findings.filter(isSuggestion)
  const tableOf = fs => [
    '| Id | Severity | Location | Finding |',
    '| --- | --- | --- | --- |',
    ...fs.map(f => `| ${findingId(f)} | ${severityOf(f, inTable)} | ${inertSpan(placeOf(f), inTable)} | ${inertSpan(titleOf(f), inTable)} |`),
    ''
  ]
  const bodiesOf = fs =>
    fs.flatMap(f => [
      `**${findingId(f)}** (${severityOf(f)}) ${inertSpan(placeOf(f))} — ${inertSpan(titleOf(f))}`,
      ...(typeof f.description === 'string' && f.description.trim() ? ['', ...fenced(f.description.trim())] : []),
      ...(typeof f.suggestion === 'string' && f.suggestion.trim() ? ['', 'Suggestion:', ...fenced(f.suggestion.trim())] : []),
      ''
    ])
  const collapsed = suggestions.length
    ? [
        '<details>',
        `<summary>${suggestions.length} suggestion${suggestions.length === 1 ? '' : 's'}</summary>`,
        '',
        ...tableOf(suggestions),
        ...bodiesOf(suggestions),
        '</details>',
        ''
      ]
    : []

  io.emit(
    json,
    { head, round, findings: findings.map(summaryOf), proof },
    findings.length === 0
      ? proven
        ? `Review round ${round} on ${head}: the review raised no surviving finding. ${coverageLine(proof, { span: inertSpan })}\n`
        : `${notProvenParagraph(round, head, proof)}\n`
      : [
          `## Review round ${round} — ${head}`,
          '',
          ...(lead.length ? [...tableOf(lead), ...bodiesOf(lead)] : []),
          ...collapsed,
          proven ? coverageLine(proof, { span: inertSpan }) : `REVIEW NOT PROVEN: ${notProvenGaps(proof)}${proseUnreadClause(proof, inertSpan) ? `; ${proseUnreadClause(proof, inertSpan)}` : ''}`,
          ''
        ].join('\n')
  )
}


/**
 * What an empty surviving list on an unproven record prints instead of the
 * clean sentence (spec: review/settle-loop): the review raised nothing and
 * cannot show it looked, so it is never called clean.
 */
function notProvenParagraph(round, head, proof) {
  return (
    `REVIEW NOT PROVEN — review round ${round} on ${head}: no finding survived, but the review cannot show what it covered: ` +
    `${notProvenGaps(proof)}. ${coverageLine(proof, { span: inertSpan })}`
  )
}

// --- replies ------------------------------------------------------------------

function repliesCommand(io, root, flags, json) {
  requireFlags(io, 'replies', flags, ['before', 'after', 'head'])
  if (flags.metrics !== undefined && !strFlag(flags, 'metrics')) io.die(`settle replies: --metrics requires a change name\nusage: ${USAGE_LINES.replies}`)
  const head = strFlag(flags, 'head')
  const before = loadReview(io, flags.before, '--before')
  const after = loadReview(io, flags.after, '--after')
  requireHead(io, after, '--after', flags.after, head)
  // What the round's fixer says it fixed. Without it nothing can read `fixed`:
  // a finding the re-review did not raise again, with no claim behind it, is
  // `not re-raised`, because a fresh reviewer that simply did not mention it
  // looks the same as one that checked it was gone.
  let claimed = new Set()
  if (flags.result !== undefined) {
    const file = strFlag(flags, 'result')
    if (!file) io.die(`settle replies: --result needs a file\nusage: ${USAGE_LINES.replies}`)
    claimed = new Set(readFixerResult(io, root, file).fixed)
  }

  const was = survivingOf(before)
  const now = survivingOf(after)
  const nowKeys = new Set(now.map(findingKey))
  const wasKeys = new Set(was.map(findingKey))
  const gone = was.filter(f => !nowKeys.has(findingKey(f)))
  const fixed = gone.filter(f => claimed.has(findingId(f)))
  const quiet = gone.filter(f => !claimed.has(findingId(f)))
  const open = now.filter(f => wasKeys.has(findingKey(f)))
  const added = now.filter(f => !wasKeys.has(findingKey(f)))
  const counts = { fixed: fixed.length, notReRaised: quiet.length, open: open.length, new: added.length }
  const inTable = { inTable: true }

  if (flags.metrics !== undefined) {
    const buckets = { fixed, notReRaised: quiet, open, new: added }
    const kept = dispositionRows(before, after, buckets)
    const home = io.home()
    const result = writeSettleReplies(home.home, { change: strFlag(flags, 'metrics'), beforeHead: before.head, head, ...kept })
    sayWrite('settle replies', home, result, io.warn)
  }

  const rows = [
    ...fixed.map(f => ['fixed', f]),
    ...quiet.map(f => ['not re-raised', f]),
    ...open.map(f => [f.carried === true ? 'open (carried)' : 'open', f]),
    ...added.map(f => ['new', f])
  ]
  io.emit(
    json,
    {
      head,
      fixed: fixed.map(summaryOf),
      notReRaised: quiet.map(summaryOf),
      open: open.map(f => ({ ...summaryOf(f), ...(f.carried === true ? { carried: true } : {}) })),
      new: added.map(summaryOf),
      counts
    },
    [
      `## Review replies — ${head}`,
      '',
      ...(rows.length
        ? [
            `${counts.fixed} fixed, ${counts.notReRaised} not re-raised, ${counts.open} open, ${counts.new} new.`,
            '',
            FIXED_LEGEND,
            '',
            NOT_RERAISED_LEGEND,
            '',
            '| Id | Status | File | Finding |',
            '| --- | --- | --- | --- |',
            ...rows.map(
              ([status, f]) =>
                `| ${findingId(f)} | ${status} | ${inertSpan(typeof f.file === 'string' && f.file.trim() ? f.file : '(unscoped)', inTable)} | ${inertSpan(titleOf(f), inTable)} |`
            )
          ]
        : ['No finding was raised before this round or after it.'])
    ].join('\n') + '\n'
  )
}

// --- protection ---------------------------------------------------------------

/**
 * The test profile a classification reads: `--profile <file>` (a snapshot,
 * resolved against the root) or the project's own. Never a throw: a missing or
 * unreadable profile is a state with its reason, and nothing is protected.
 * `lib/test-paths.mjs` is not asked to read the snapshot because hooks import it.
 */
function protectionFor(io, sub, root, flags) {
  let path = PROFILE_REL
  let profile
  if (flags.profile !== undefined) {
    path = strFlag(flags, 'profile')
    if (!path) io.die(`settle ${sub}: --profile needs a file\nusage: ${USAGE_LINES[sub]}`)
    try {
      const value = JSON.parse(readFileSync(resolve(root, path), 'utf8'))
      profile = value && typeof value === 'object' ? value : null
    } catch {
      profile = null
    }
  } else {
    profile = loadTestProfile(root)
  }
  if (!profile) {
    const state = existsSync(resolve(root, path)) ? 'unreadable' : 'missing'
    const reason =
      state === 'missing'
        ? `no test profile at ${path} — nothing is protected`
        : `test profile at ${path} could not be read — nothing is protected`
    return { profile: path, state, roots: [], suffixRule: null, reason, protects: () => false }
  }
  const { roots } = testRootsFromProfile(profile)
  return {
    profile: path,
    state: 'ok',
    roots,
    suffixRule: TEST_SUFFIX_RULE,
    reason: roots.length ? null : `test profile at ${path} names no test root — only the file-name rule protects`,
    protects: p => isTestPath(resolve(root, p), roots, root)
  }
}

const protectionFacts = ({ profile, state, roots, suffixRule, reason }) => ({ profile, state, roots, suffixRule, reason })

// --- remediate-brief ----------------------------------------------------------

/**
 * One round's plan under the ship loop's own stop rule (`run remediated`): the
 * round as asked, and when a later round has no surviving blocker, the verdict
 * round instead, which plans no fix. Returns the plan, `{ stop }` for a round
 * past the verdict round, or `{ refusal }` for an input the planner refused.
 */
function planRound(findings, round) {
  const cap = LIMITS.remediationRounds
  const verdict = cap + 1
  const planAt = at => planRemediation(findings, { round: at, limits: LIMITS, band: TOLERANCE_BAND })
  let plan
  try {
    plan = planAt(round)
  } catch (err) {
    const why = (err && err.message) || String(err)
    return round > verdict
      ? { stop: `round ${round} is past the verdict round (round ${verdict}; remediationRounds=${cap}): ${why}` }
      : { refusal: why }
  }
  if (round > 1 && plan.counts.blockers === 0 && !plan.isFinalRound) {
    try {
      plan = planAt(verdict)
    } catch (err) {
      return { refusal: (err && err.message) || String(err) }
    }
    return { plan, rebuilt: true }
  }
  return { plan, rebuilt: false }
}

/**
 * The fixer result a `--previous` names, read as `fixer-result` reads one (the
 * same shape checks, the same refusals) and refused when it is for a round other
 * than `round - 1`. A result that records a `round` is held to it; otherwise the
 * round is read from the `remediate-r<n>.json` name the loop gives the file.
 * Returns the `notFixed` entries. Never carries the `STOP:` prefix.
 */
function previousResult(io, root, flags, round) {
  const file = strFlag(flags, 'previous')
  if (!file) io.die(`settle: --previous needs the fixer result of round ${round - 1}`)
  if (round < 2) io.die(`--previous ${file}: round ${round} has no round before it, so there is no fixer result to read`)
  const result = readFixerResult(io, root, file)
  const named = /(?:^|[\\/])remediate-r(\d+)\.json$/.exec(file)
  const recorded = Number.isInteger(result.round) ? result.round : named ? Number(named[1]) : null
  if (recorded !== null && recorded !== round - 1) {
    io.die(`--previous ${file} is the fixer result of round ${recorded}, and round ${round} reads round ${round - 1}`)
  }
  return result.notFixed
}

/**
 * Move every blocker and warning out of the surviving list that the fixer cannot
 * act on, before the planner sees the rest: a finding whose file the test guard
 * protects (a person fixes it), and then, with the round before's fixer result,
 * a finding that fixer declined (its reason quoted). The protected deferral is
 * applied first, so a finding both protected and declined counts as protected.
 * Nothing is dropped: the finding stays in the record, `open` in the reply table.
 * Returns `{ kept, deferred: [{ id, file, reason, kind }] }`.
 */
function deferUnfixable(findings, protection, declined) {
  const reasons = new Map(declined.map(e => [e.id, e.reason]))
  const kept = []
  const deferred = []
  for (const f of findings) {
    if (f.severity !== 'blocker' && f.severity !== 'warning') {
      kept.push(f)
      continue
    }
    const file = typeof f.file === 'string' && f.file.trim() ? f.file : null
    if (file && protection.protects(file)) {
      deferred.push({
        id: findingId(f),
        file,
        kind: 'protected',
        reason: `protected test path ${file} — the test guard keeps the fixer out of it; a person fixes it`
      })
    } else if (reasons.has(findingId(f))) {
      deferred.push({ id: findingId(f), file, kind: 'declined', reason: `declined by the previous fixer: ${oneLine(reasons.get(findingId(f)))}` })
    } else {
      kept.push(f)
    }
  }
  return { kept, deferred }
}

/**
 * The `--review` record, refused when it names a commit other than `head`. A
 * record that names another commit raised its findings against code the fixer
 * will not be looking at; one that names none is read as it always was. This is
 * the fix round's reader, so it takes a posted record.
 */
function reviewAt(io, flags, head) {
  const record = loadReview(io, flags.review, '--review', { posted: true })
  if (head && typeof record.head === 'string' && record.head && record.head !== head) {
    io.die(`--review ${flags.review} describes another commit: it records ${record.head}, and the head is ${head}`)
  }
  return record
}

/**
 * The round `remediate-brief` would brief, and the ids it would list — the one
 * planning path `remediate-brief` and `fixer-result` share. Returns
 * `{ plan, findings, ids, deferred, source }` (the record's `source`), or `{ stop, kept, deferred }` / `{ refusal }`
 * when the round is not briefed; a stop carries what was left, for `stopAdvice`. Refuses (exits) on an unreadable record or one for
 * another head. `protection` and `--previous` decide what is deferred first.
 */
function briefedRound(io, root, flags, round, head, protection) {
  const record = reviewAt(io, flags, head)

  const cap = LIMITS.remediationRounds
  const declined = flags.previous === undefined ? [] : previousResult(io, root, flags, round)
  const { kept, deferred } = deferUnfixable(survivingOf(record), protection, declined)
  const stopped = reason => ({ stop: reason, kept, deferred })
  if (deferred.length && !kept.some(f => f.severity === 'blocker' || f.severity === 'warning')) {
    const p = deferred.filter(d => d.kind === 'protected').length
    return stopped(`nothing fixable remains — ${p} finding(s) in protected test paths, ${deferred.length - p} declined by the round ${round - 1} fixer`)
  }
  const { plan, rebuilt, stop, refusal } = planRound(kept, round)
  if (stop) return stopped(stop)
  if (refusal) return { refusal }

  const verdictNote = `round ${plan.round} is the verdict round (remediationRounds=${cap}); no fix round remains`
  if (plan.halt) {
    return stopped(`${plan.haltReason}: ${rebuilt ? `round ${round} follows a round that left no blocker standing, so ` : ''}${verdictNote}`)
  }
  const findings = [...plan.fix.byFile.flatMap(g => g.findings), ...plan.fix.unscoped]
  if (findings.length === 0) {
    const planned = plan.deferred.length ? ` (${plan.deferred.length} finding(s) deferred, not fixed in a round)` : ''
    return stopped(
      plan.isFinalRound
        ? `nothing to remediate: ${rebuilt ? `round ${round} follows a round that left no surviving blocker, so ` : ''}${verdictNote}${planned}`
        : `nothing to remediate: no surviving blocker or warning to fix in round ${round}${planned}`
    )
  }
  return { plan, findings, ids: findings.map(findingId), deferred, source: record.source }
}

/**
 * What a stop leaves a person, as lines to print after the `STOP:` line. The
 * loop never runs another round past its stop rule; these lines only say when
 * one would be worth starting. A blocker or warning the planner kept but no
 * round of this pass will brief (a warning a re-review added after the first
 * round, or a blocker past the cap) is one a new pass's first round would brief:
 * `ANOTHER PASS SUGGESTED`. A deferred finding no fix round can take:
 * `LEFT FOR A PERSON`. Neither line is printed when there is nothing to say.
 */
function stopAdvice({ kept = [], deferred = [] }) {
  const lines = []
  const unfixed = kept.filter(f => f.severity === 'blocker' || f.severity === 'warning')
  if (unfixed.length) {
    const blockers = unfixed.filter(f => f.severity === 'blocker').length
    const warnings = unfixed.length - blockers
    const what = [blockers ? `${blockers} blocker(s)` : '', warnings ? `${warnings} warning(s)` : ''].filter(Boolean).join(' and ')
    lines.push(
      `${ANOTHER_PASS_PREFIX}${what} survive that no round of this pass will fix: ` +
        `${unfixed.map(f => `${findingId(f)} (${f.severity})`).join(', ')}. ` +
        'A new /interlock:settle --review pass reviews the head again and its first round briefs every surviving blocker and warning; the loop does not start one.'
    )
  }
  if (deferred.length) {
    lines.push(
      `${LEFT_FOR_A_PERSON_PREFIX}${deferred.length} finding(s) no fix round can take: ` +
        deferred.map(d => `${d.id} (${d.kind === 'protected' ? `protected test path ${d.file}` : 'declined by the last fixer'})`).join(', ') +
        '.'
    )
  }
  return lines
}

function remediateBriefCommand(io, root, flags, json) {
  requireFlags(io, 'remediate-brief', flags, ['review', 'round', 'change', 'head'])
  const round = requireInt(io, 'remediate-brief', flags, 'round', 1)
  const head = strFlag(flags, 'head')
  const change = strFlag(flags, 'change')
  const protection = protectionFor(io, 'remediate-brief', root, flags)

  const briefed = briefedRound(io, root, flags, round, head, protection)
  if (briefed.stop) io.die([`${STOP_PREFIX}${briefed.stop}`, ...stopAdvice(briefed)].join('\n'))
  if (briefed.refusal) io.die(briefed.refusal)
  const { plan, ids, deferred } = briefed
  const posted = briefed.source === 'posted'

  const resultPath = strFlag(flags, 'result') || `.claude/ship/settle/remediate-r${round}.json`
  const prNumber = strFlag(flags, 'pr') || null
  const out = flags.out === undefined ? null : strFlag(flags, 'out')
  if (out === '') io.die(`settle remediate-brief: --out needs a file\nusage: ${USAGE_LINES['remediate-brief']}`)
  const facts = protectionFacts(protection)
  const briefing = assembleSettleRemediatePrompt({ change, round, plan, head, prNumber, protection: facts, resultPath, deferred, posted })
  const answer = {
    change,
    round,
    head,
    pr: prNumber,
    resultPath,
    findings: ids,
    deferred: deferred.map(({ id, reason }) => ({ id, reason })),
    reReviewDimensions: plan.reReviewDimensions,
    protection: facts,
    briefing
  }
  // The record `fixer-result --brief` reads: the ids this round briefed, as
  // decided here, so the check after the fixer never works the deferrals out
  // again from a profile or a previous result the fixer could have changed.
  // Written before anything is printed, so a write that fails prints nothing.
  if (out) {
    try {
      const at = resolve(root, out)
      mkdirSync(dirname(at), { recursive: true })
      writeFileSync(at, JSON.stringify(answer, null, 2) + '\n')
    } catch (err) {
      io.die(`settle remediate-brief: --out ${out} could not be written: ${(err && err.message) || String(err)}`)
    }
  }
  io.emit(json, answer, briefing + '\n')
}

// --- fixer-result -------------------------------------------------------------

const oneLine = text => String(text).replace(/\s*[\r\n]+\s*/g, ' ').trim()

/**
 * A fixer's result file, read and shape-checked: present, parseable, an object
 * with `ok: true`, `fixed` an array of id strings and `notFixed` an array of
 * `{ id, reason }`. Returns `{ round?, fixed, notFixed }`; every refusal exits 1
 * naming the file. Whether the ids partition a briefed round is the caller's.
 */
function readFixerResult(io, root, file, round) {
  const at = resolve(root, file)
  if (!existsSync(at)) {
    io.die(
      round === undefined
        ? `fixer result ${file} is missing`
        : `fixer result ${file} is missing: the fixer wrote no result for round ${round}`
    )
  }
  let result
  try {
    result = JSON.parse(readFileSync(at, 'utf8'))
  } catch (err) {
    io.die(`fixer result ${file} could not be parsed: ${(err && err.message) || String(err)}`)
  }
  if (!isObject(result)) io.die(`fixer result ${file} is not a JSON object`)
  if (result.ok !== true) {
    io.die(`fixer result ${file} reports ok: ${JSON.stringify(result.ok)} — the round was not carried out`)
  }
  const { fixed, notFixed } = result
  if (!Array.isArray(fixed) || !fixed.every(id => typeof id === 'string')) {
    io.die(`fixer result ${file}: "fixed" must be an array of finding id strings`)
  }
  if (!Array.isArray(notFixed)) io.die(`fixer result ${file}: "notFixed" must be an array of { id, reason }`)
  notFixed.forEach((e, i) => {
    if (!isObject(e) || typeof e.id !== 'string' || typeof e.reason !== 'string' || !e.reason.trim()) {
      io.die(`fixer result ${file}: notFixed[${i}] must be { id, reason } with a string id and a non-empty reason`)
    }
  })
  return { round: result.round, fixed, notFixed }
}

/**
 * The ids a round briefed, read from the record `remediate-brief --out` wrote:
 * refused when it is missing, does not parse, is for another round or another
 * head, lists no id, or lists an id the `--review` record does not hold (a
 * briefing built from another review). Nothing is re-planned and nothing is
 * deferred again: the briefing already decided both.
 */
function readBrief(io, root, flags, round, head) {
  const file = strFlag(flags, 'brief')
  if (!file) io.die(`settle fixer-result: --brief needs a file\nusage: ${USAGE_LINES['fixer-result']}`)
  if (flags.profile !== undefined || flags.previous !== undefined) {
    io.die(
      `settle fixer-result: --brief already carries the deferrals its briefing applied; --profile and --previous work them out again, so pass --brief alone\nusage: ${USAGE_LINES['fixer-result']}`
    )
  }
  const record = reviewAt(io, flags, head)
  const at = resolve(root, file)
  if (!existsSync(at)) io.die(`--brief ${file} is missing: no briefing record was kept for round ${round} (remediate-brief --out writes it)`)
  let brief
  try {
    brief = JSON.parse(readFileSync(at, 'utf8'))
  } catch (err) {
    io.die(`--brief ${file} could not be parsed: ${(err && err.message) || String(err)}`)
  }
  if (!isObject(brief)) io.die(`--brief ${file} is not a JSON object`)
  if (brief.round !== round) {
    io.die(`--brief ${file} is the briefing of round ${JSON.stringify(brief.round)}, and the result is checked for round ${round}`)
  }
  const bound = head || (typeof record.head === 'string' && record.head) || ''
  if (bound && brief.head !== bound) {
    io.die(`--brief ${file} briefed another commit: it records ${JSON.stringify(brief.head)}, and the head is ${bound}`)
  }
  const ids = brief.findings
  if (!Array.isArray(ids) || ids.length === 0 || !ids.every(id => typeof id === 'string' && id.trim())) {
    io.die(`--brief ${file}: "findings" must be a non-empty array of the finding ids round ${round} briefed`)
  }
  const held = new Set(survivingOf(record).map(findingId))
  const foreign = ids.filter(id => !held.has(id))
  if (foreign.length) {
    io.die(
      `--brief ${file} lists ${foreign.join(', ')}, which --review ${flags.review} does not hold as surviving: the briefing was built from another review`
    )
  }
  return [...new Set(ids)]
}

function fixerResultCommand(io, root, flags, json) {
  requireFlags(io, 'fixer-result', flags, ['result', 'review', 'round'])
  const round = requireInt(io, 'fixer-result', flags, 'round', 1)
  const head = strFlag(flags, 'head')
  const file = strFlag(flags, 'result')

  // With --brief, the ids the briefing recorded. Without it, the round is
  // planned again with the same deferrals, from the --profile and --previous
  // given here: they must be the ones the briefing line carried, and a profile
  // read after the fixer ran can differ from the one the briefing read.
  let ids
  if (flags.brief !== undefined) {
    ids = readBrief(io, root, flags, round, head)
  } else {
    const protection = protectionFor(io, 'fixer-result', root, flags)
    const briefed = briefedRound(io, root, flags, round, head, protection)
    if (!briefed.ids) io.die(`round ${round} was not briefed: ${briefed.stop || briefed.refusal}`)
    ids = briefed.ids
  }

  const { fixed, notFixed } = readFixerResult(io, root, file, round)
  checkPartition(io, file, ids, { fixed, notFixed }, round)

  const notFixedOut = notFixed.map(e => ({ id: e.id, reason: e.reason }))
  io.emit(
    json,
    { round, fixed, notFixed: notFixedOut, briefed: ids },
    `round ${round}: ${fixed.length} fixed, ${notFixed.length} not fixed\n` +
      notFixedOut.map(e => `  ${e.id}: ${oneLine(e.reason)}\n`).join('')
  )
}

/** Refuse a fixer result whose two lists do not hold each briefed id one time, and no other. */
function checkPartition(io, file, ids, { fixed, notFixed }, round) {
  const seen = new Map()
  for (const [list, entries] of [['fixed', fixed], ['notFixed', notFixed.map(e => e.id)]]) {
    for (const id of entries) {
      const prior = seen.get(id)
      if (prior === list) io.die(`fixer result ${file}: ${id} is listed twice in ${list}`)
      if (prior) io.die(`fixer result ${file}: ${id} is listed in both fixed and notFixed`)
      seen.set(id, list)
    }
  }
  const briefedSet = new Set(ids)
  const stray = [...seen.keys()].filter(id => !briefedSet.has(id))
  if (stray.length) io.die(`fixer result ${file}: ${stray.join(', ')} ${stray.length === 1 ? 'was' : 'were'} not briefed in round ${round}`)
  const missing = ids.filter(id => !seen.has(id))
  if (missing.length) io.die(`fixer result ${file}: briefed ${missing.join(', ')} ${missing.length === 1 ? 'is' : 'are'} in neither fixed nor notFixed`)
}

// --- test-paths ---------------------------------------------------------------

/**
 * The paths `--changed` names: a variadic flag, comma lists, or `-` for standard
 * input — split on NUL when it holds one (`git diff -z`, paths taken exactly),
 * else one per line. Null when the flag is absent; a bare `--changed` refuses.
 */
function changedPaths(io, sub, flags) {
  if (flags.changed === undefined || flags.changed === true) return null
  const given = [].concat(flags.changed).filter(v => typeof v === 'string')
  if (given.length === 0) io.die(`settle ${sub}: --changed needs paths, or - for standard input\nusage: ${USAGE_LINES[sub]}`)
  if (given.length === 1 && given[0] === '-') {
    const text = io.readStdin()
    if (text.includes('\0')) return text.split('\0').filter(Boolean)
    return text.split('\n').map(p => p.trim().replace(/^\.\//, '')).filter(Boolean)
  }
  return given.flatMap(v => v.split(',')).map(p => p.trim().replace(/^\.\//, '')).filter(Boolean)
}

function testPathsCommand(io, root, flags, json) {
  const protectedOnly = boolFlag(io, 'test-paths', flags, 'protected-only')
  const nul = boolFlag(io, 'test-paths', flags, 'nul')
  if (nul && !protectedOnly) io.die(`settle test-paths: --nul is only read with --protected-only\nusage: ${USAGE_LINES['test-paths']}`)
  const changed = changedPaths(io, 'test-paths', flags)
  if (changed === null) io.die(`settle test-paths requires --changed\nusage: ${USAGE_LINES['test-paths']}`)

  const protection = protectionFor(io, 'test-paths', root, flags)
  const protectedPaths = changed.filter(p => protection.protects(p))
  const unprotected = changed.filter(p => !protection.protects(p))
  const usable = protection.state === 'ok'
  const obj = { protected: protectedPaths, unprotected, profile: usable ? protection.profile : null, reason: protection.reason }

  if (protectedOnly && !json) {
    if (!usable) process.stderr.write(`interlock: warning: ${protection.reason}\n`)
    process.stdout.write(protectedPaths.map(p => p + (nul ? '\0' : '\n')).join(''))
    return
  }
  const list = (title, paths) => `${title} (${paths.length}):\n${paths.map(p => `  ${p}`).join('\n')}${paths.length ? '\n' : ''}`
  io.emit(
    json,
    obj,
    `${list('protected', protectedPaths)}${list('unprotected', unprotected)}` +
      (usable ? `profile: ${protection.profile}\n` : '') +
      (protection.reason ? `reason: ${protection.reason}\n` : '')
  )
}

// --- tree-check ---------------------------------------------------------------

const STATUS_CMD = 'git status --porcelain=v1 -z --untracked-files=all'
const STATUS_ENTRY = /^([ MTADRCU?!])([ MTADRCU?!]) (.+)$/s
const shownPath = p => (/[\u0000-\u001f\u007f]/.test(p) ? JSON.stringify(p) : p)

/**
 * Every path a `git status --porcelain=v1 -z` listing names, in order: one per
 * entry, and for a rename or copy the original path that follows it too. `!!`
 * (ignored) entries are skipped. Throws a reason on input it cannot read.
 */
export function statusPaths(raw) {
  if (raw === '') return []
  if (!raw.endsWith('\0')) throw new Error(`not NUL-terminated: pass ${STATUS_CMD}`)
  const tokens = raw.slice(0, -1).split('\0')
  const out = []
  for (let i = 0; i < tokens.length; i++) {
    const m = STATUS_ENTRY.exec(tokens[i])
    if (!m) throw new Error(`malformed entry ${JSON.stringify(tokens[i])}: expected "XY <path>" as ${STATUS_CMD} prints it`)
    const [, x, y, path] = m
    const moved = x === 'R' || x === 'C' || y === 'R' || y === 'C'
    let from = null
    if (moved) {
      i += 1
      if (i >= tokens.length || tokens[i] === '') {
        throw new Error(`malformed entry ${JSON.stringify(tokens[i - 1])}: a rename or copy with no original path after it`)
      }
      from = tokens[i]
    }
    if (x === '!' && y === '!') continue
    out.push(path)
    if (from !== null) out.push(from)
  }
  return out
}

function treeCheckCommand(io, flags, json) {
  requireFlags(io, 'tree-check', flags, ['change', 'status'])
  const change = strFlag(flags, 'change')
  const source = strFlag(flags, 'status')
  let raw
  if (source === '-') raw = io.readStdin()
  else {
    try {
      raw = readFileSync(source, 'utf8')
    } catch (err) {
      io.die(`--status ${source} could not be read: ${(err && err.message) || String(err)}`)
    }
  }
  let paths
  try {
    paths = statusPaths(raw)
  } catch (err) {
    io.die(`--status ${source === '-' ? '(stdin)' : source}: ${err.message}`)
  }

  const allowed = new Set(toleratedPaths(change))
  const archivedDir = changeDirFor(io.root || '.', change)
  if (archivedDir) for (const p of toleratedPaths(change, archivedDir)) allowed.add(p)
  const dirty = []
  const tolerated = []
  for (const p of paths) {
    const into = allowed.has(p) ? tolerated : dirty
    if (!into.includes(p)) into.push(p)
  }
  const clean = dirty.length === 0
  io.emit(
    json,
    { clean, dirty, tolerated },
    clean
      ? `clean${tolerated.length ? ` (tolerated: ${tolerated.join(', ')})` : ''}\n`
      : `dirty (${dirty.length}):\n${dirty.map(p => `  ${shownPath(p)}\n`).join('')}`
  )
  if (!clean) {
    process.stderr.write(`interlock: working tree not clean: ${dirty.length} path(s) differ from HEAD or are untracked\n`)
    // Interlock's own shadow record, not the person's work: say what wrote it and the way out.
    const intake = `${INTAKE_DIR}/${INTAKE_FILE}`
    if (dirty.some(p => p === intake || p.endsWith(`/${intake}`))) {
      process.stderr.write(
        `interlock: intake record not ignored by git: Interlock writes ${intake}; add it to .gitignore, and run \`git rm --cached\` on it when it is committed\n`
      )
    }
    process.exitCode = 1
  }
}

// --- staging-pathspecs ---------------------------------------------------------

/**
 * The round's staging pathspecs (design D18): `.` and one `:(exclude)` per
 * tolerated path, the archived summary's included, each NUL-terminated, for
 * `git add -A --pathspec-from-file=<file> --pathspec-file-nul`. A static line
 * cannot spell a dated archive directory, and an empty file stages the whole
 * tree, so the skill fails the round on an empty one.
 */
function stagingPathspecsCommand(io, root, flags) {
  requireFlags(io, 'staging-pathspecs', flags, ['change'])
  if (!boolFlag(io, 'staging-pathspecs', flags, 'nul')) {
    io.die(`settle staging-pathspecs prints NUL-terminated pathspecs only: pass --nul\nusage: ${USAGE_LINES['staging-pathspecs']}`)
  }
  const change = strFlag(flags, 'change')
  const paths = [...toleratedPaths(change)]
  const archivedDir = changeDirFor(root, change)
  if (archivedDir) for (const p of toleratedPaths(change, archivedDir)) if (!paths.includes(p)) paths.push(p)
  process.stdout.write(['.', ...paths.map(p => `:(exclude)${p}`)].map(p => `${p}\0`).join(''))
}

// --- archived-change ------------------------------------------------------------

const ARCHIVE_DIR = /^(openspec\/changes\/archive\/\d{4}-\d{2}-\d{2}-[^/]+)\//

/**
 * The one change a pull request archived (design D21), from `git diff
 * --name-status -M <base>...HEAD` read with no pathspec. An archive directory
 * with any `R` path is a rename of an active change, its added
 * `settle-summary.md` included; one whose every path is `A` is the change. Two
 * such, or none, is exit 1 naming the candidates.
 */
function archivedChangeCommand(io, flags, json) {
  requireFlags(io, 'archived-change', flags, ['name-status'])
  const source = strFlag(flags, 'name-status')
  let raw
  if (source === '-') raw = io.readStdin()
  else {
    try {
      raw = readFileSync(source, 'utf8')
    } catch (err) {
      io.die(`--name-status ${source} could not be read: ${(err && err.message) || String(err)}`)
    }
  }
  const dirs = new Map()
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    const fields = line.split('\t')
    const status = fields[0].trim()
    const path = fields[fields.length - 1]
    const m = typeof path === 'string' ? path.match(ARCHIVE_DIR) : null
    if (!m) continue
    if (!dirs.has(m[1])) dirs.set(m[1], { renamed: false, added: true })
    const entry = dirs.get(m[1])
    if (status.startsWith('R')) entry.renamed = true
    else if (status !== 'A') entry.added = false
  }
  const renamed = [...dirs].filter(([, e]) => e.renamed).map(([d]) => d).sort()
  const candidates = [...dirs].filter(([, e]) => !e.renamed && e.added).map(([d]) => d).sort()
  if (candidates.length !== 1) {
    io.die(
      candidates.length
        ? `${candidates.length} archived changes were added whole by this diff, so the change is not known: ${candidates.join(', ')}`
        : `no archived change was added whole by this diff${renamed.length ? ` (renamed only: ${renamed.join(', ')})` : ''}`
    )
  }
  const dir = candidates[0]
  const change = dir.slice(dir.lastIndexOf('/') + 1).replace(/^\d{4}-\d{2}-\d{2}-/, '')
  io.emit(json, { change, dir, renamed }, `${change}\n`)
}

// --- conformance-brief --------------------------------------------------------

const place = e => `${e.artifact}:${e.line}`
const entryLines = e => [`  ${e.id}  ${e.title}`, `      ${place(e)}`]

// The worker runs as the read-only reviewer type and holds no tool that writes
// a file, so the briefing asks for the answer as its reply and names no path.
// `--result` names the file the caller writes that reply to, reported as
// `resultPath` under `--json` (bound-the-reviewers-by-agent-type D8, D15).
// `--out` keeps the object `--json` prints, the ids `handoff-check` reads, so the
// ids are decided once, by the briefing (post-the-proof-beside-the-findings D11).
function conformanceBriefCommand(io, root, positional, flags, json) {
  const name = strFlag(flags, 'change') || positional[2] || ''
  if (!name) io.die(`settle conformance-brief requires a change\nusage: ${USAGE_LINES['conformance-brief']}`)
  requireFlags(io, 'conformance-brief', flags, ['base', 'head'])
  const changed = changedPaths(io, 'conformance-brief', flags)
  if (changed === null) io.die(`settle conformance-brief requires --changed\nusage: ${USAGE_LINES['conformance-brief']}`)
  const head = strFlag(flags, 'head')
  const resultPath = strFlag(flags, 'result') || DEFAULT_REPLY_PATH
  const out = flags.out === undefined ? null : strFlag(flags, 'out')
  if (out === '') io.die(`settle conformance-brief: --out needs a file\nusage: ${USAGE_LINES['conformance-brief']}`)
  const checklist = buildChecklist(root, name, { changed })
  if (checklist.skipped) io.die(`change "${name}" could not be resolved: ${checklist.reason}`)

  // The same gather `interlock conformance --living` runs. It never ends the
  // command: a base nobody can read is the reason the list was not built.
  const living =
    typeof io.livingListFor === 'function'
      ? io.livingListFor(root, flags, { change: checklist.change, changed })
      : {
          skipped: 'the living-requirements gather is not available to this caller',
          partial: null,
          requirements: [],
          requirementsRequired: 0,
          omitted: [],
          source: 'none'
        }
  const requirements = Array.isArray(living.requirements) ? living.requirements : []

  if (checklist.scenarios.length === 0 && requirements.length === 0) {
    process.stderr.write(
      `interlock: nothing to confirm for "${checklist.change}": no scenario in its delta specs and no living requirement` +
        `${living.skipped ? ` (the living list was not built: ${living.skipped})` : ''}\n`
    )
    return
  }

  // Spoken, never silent: an archived change is read, read-only, from the archive.
  if (checklist.archived === true) process.stderr.write(`CHANGE READ FROM ARCHIVE: ${checklist.dir}\n`)
  const changeDir = String(checklist.archived === true && checklist.dir ? checklist.dir : `openspec/changes/${checklist.change}`).replace(/\\/g, '/')
  const parts = [
    `Confirm change "${checklist.change}" against its diff at head ${head}.\n`,
    `Read the code and the specs. Do not run the test suite or a build: the pass verifies the head separately.\n`
  ]
  parts.push(
    checklist.scenarios.length
      ? `Scenarios — for each one below, read the implementation and answer whether the described behaviour was ` +
          `actually built, citing file:line. A scenario you cannot confirm is recorded as unconfirmed with what you ` +
          `looked at — never as satisfied, and never omitted.\n\n${checklist.scenarios.flatMap(entryLines).join('\n')}\n`
      : `Scenarios — the change's delta specs carry none. Report scenariosChecked and scenariosUnconfirmed as 0.\n`
  )
  if (living.skipped) {
    parts.push(
      `Living requirements — not built: ${living.skipped}. There is no list to confirm: report requirementsChecked ` +
        `and requirementsUnconfirmed as zero.\n`
    )
  } else {
    parts.push(
      `Living requirements — the requirements below were already in force before this change, for the capabilities ` +
        `it touches (read from ${living.source}). For each one, read the spec at the cited file:line and the ` +
        `implementation, and answer whether the change still honours it, citing file:line. One you cannot confirm is ` +
        `unconfirmed with what you looked at — never satisfied, never omitted.\n` +
        `${living.partial ? `Partial: ${living.partial}\n` : ''}\n${requirements.flatMap(entryLines).join('\n')}\n` +
        `${living.omitted && living.omitted.length ? `\n${living.omitted.length} requirement(s) were left out to fit the size bound; they are not yours to answer.\n` : ''}`
    )
  }
  if (checklist.changedFiles.length) {
    parts.push(`Changed source files to check against (${checklist.changedFiles.length}):\n${checklist.changedFiles.map(f => `  ${f}`).join('\n')}\n`)
  }
  parts.push(
    `This never halts anything: a prose scenario matched to code is a judgement, and the verdict reads your counts ` +
      `beside its own denominators. Do not paste your reasoning into the result.\n\n` +
      `You write no file. When you are done, reply with one JSON object in exactly this shape, and nothing else:\n` +
      `{ "ok": true, "scenariosChecked": <n>, "scenariosUnconfirmed": <n>, "requirementsChecked": <n>, ` +
      `"requirementsUnconfirmed": <n>, "detail": "<one short paragraph>", "head": "${head}", ` +
      `"rows": [{ "id": "<id>", "status": "confirmed" | "unconfirmed", "cite": "<path:line or path:start-end>" }] }\n` +
      `head is the commit named above, copied exactly: a result that names another commit is not read.\n` +
      `rows holds one row for every id listed above, no more and no fewer. status is confirmed or unconfirmed. A ` +
      `confirmed row's cite is a path:line or path:start-end naming where the behaviour is built or still honoured; ` +
      `a confirmed row without one is read as unconfirmed. A citation into the living specs (openspec/specs/) or ` +
      `into the change's own artifacts (${changeDir}/) confirms nothing: that is the requirement's text, not the ` +
      `code that honours it.`
  )
  const briefing = parts.join('\n')
  const answer = {
    change: checklist.change,
    dir: changeDir,
    head,
    resultPath,
    scenarios: checklist.scenarios,
    living: {
      skipped: living.skipped ?? null,
      partial: living.partial ?? null,
      omitted: Array.isArray(living.omitted) ? living.omitted : [],
      requirements
    },
    briefing
  }
  // The record `handoff-check --brief` reads. Written before anything is
  // printed, so a write that fails prints no briefing.
  if (out) {
    try {
      const at = resolve(root, out)
      mkdirSync(dirname(at), { recursive: true })
      writeFileSync(at, JSON.stringify(answer, null, 2) + '\n')
    } catch (err) {
      io.die(`settle conformance-brief: --out ${out} could not be written: ${(err && err.message) || String(err)}`)
    }
  }
  io.emit(json, answer, briefing + '\n')
}

// --- handoff-check ------------------------------------------------------------

/**
 * A JSON object read from the file a flag names, or a refusal naming the flag.
 * `refuse` is the caller's exit, so the refusal also clears the output path.
 */
function readJsonObject(root, flag, file, refuse) {
  let text
  try {
    text = readFileSync(resolve(root, file), 'utf8')
  } catch (err) {
    refuse(`--${flag} ${file} could not be read: ${(err && err.message) || String(err)}`)
  }
  let value
  try {
    value = JSON.parse(text)
  } catch (err) {
    refuse(`--${flag} ${file} could not be parsed: ${(err && err.message) || String(err)}`)
  }
  if (!isObject(value)) refuse(`--${flag} ${file} is not a JSON object`)
  return value
}

/** Whether `at` lies strictly inside `top`, both absolute. */
function isInside(top, at) {
  const rel = relative(top, at)
  return !(rel === '' || rel.startsWith('..') || isAbsolute(rel))
}

/**
 * How many lines a repository file has, or null when the path names no regular
 * file inside the root. The citation rule's one view of the file system. A path
 * is checked twice: as written, and again once every symlink on it is resolved,
 * so a link to a file outside the repository reads as a path outside does, and a
 * link that stays inside still counts. The resolved file is the one read.
 */
function lineCounter(root) {
  const top = resolve(root)
  let realTop = null
  try {
    realTop = realpathSync(top)
  } catch {
    // A root that cannot be resolved holds no file to cite: every citation reads cited file not found.
  }
  return path => {
    const at = resolve(top, path)
    if (realTop === null || !isInside(top, at)) return null
    try {
      const real = realpathSync(at)
      if (!isInside(realTop, real)) return null
      if (!statSync(real).isFile()) return null
      const text = readFileSync(real, 'utf8')
      if (text === '') return 0
      const parts = text.split('\n')
      return text.endsWith('\n') ? parts.length - 1 : parts.length
    } catch {
      return null
    }
  }
}

// The worker's reply, checked against the record `conformance-brief --out` kept
// and the working tree (spec: review/settle-loop; design D9-D12, D22). The reply
// file is read and never written; the reply's head is copied, never judged here,
// because the assessment is what refuses a handoff for another head. A refused
// row is a count, not a failure: the command exits 0 whatever the counts say. A
// brief or a reply that cannot be read exits 1 and leaves nothing at `--out`, so
// an earlier pass's handoff is never read as this one's. `--head`, when given,
// refuses a briefing record kept for another commit, as `fixer-result --brief`
// does: its ids may not be the ones this head was briefed. It never judges the
// reply's head.
function handoffCheckCommand(io, root, flags, json) {
  const sub = 'handoff-check'
  requireFlags(io, sub, flags, ['brief', 'reply'])
  const out = flags.out === undefined ? DEFAULT_HANDOFF_PATH : strFlag(flags, 'out')
  if (!out) io.die(`settle ${sub}: --out needs a file\nusage: ${USAGE_LINES[sub]}`)
  const at = resolve(root, out)
  const refuse = message => {
    try {
      rmSync(at, { force: true })
    } catch {
      // A path that cannot be cleared is still refused; the reason is the input's.
    }
    io.die(message)
  }

  const briefFile = strFlag(flags, 'brief')
  const brief = readJsonObject(root, 'brief', briefFile, refuse)
  const hasId = e => isObject(e) && typeof e.id === 'string' && e.id.trim() !== ''
  if (!Array.isArray(brief.scenarios) || !brief.scenarios.every(hasId)) {
    refuse(`--brief ${briefFile} holds no list of briefed scenario ids: keep the record with "interlock settle conformance-brief --out <file>"`)
  }
  if (!isObject(brief.living) || !Array.isArray(brief.living.requirements) || !brief.living.requirements.every(hasId)) {
    refuse(`--brief ${briefFile} holds no living list: keep the record with "interlock settle conformance-brief --out <file>"`)
  }
  if (brief.scenarios.length === 0 && brief.living.requirements.length === 0) {
    refuse(`--brief ${briefFile} lists no id: a briefing with nothing to confirm keeps no record`)
  }
  const head = strFlag(flags, 'head')
  if (head && brief.head !== head) {
    refuse(`--brief ${briefFile} briefed another commit: it records ${JSON.stringify(brief.head)}, and the head is ${head}`)
  }
  const replyFile = strFlag(flags, 'reply')
  const reply = readJsonObject(root, 'reply', replyFile, refuse)

  const { handoff, lines } = checkHandoff({ brief, reply, lineCount: lineCounter(root) })
  try {
    mkdirSync(dirname(at), { recursive: true })
    writeFileSync(at, JSON.stringify(handoff, null, 2) + '\n')
  } catch (err) {
    refuse(`settle ${sub}: --out ${out} could not be written: ${(err && err.message) || String(err)}`)
  }
  io.emit(json, handoff, lines.map(l => `${l}\n`).join(''))
}

// --- description-brief, description-check --------------------------------------

/** A file's text, or null when it is absent or unreadable. */
function readOptional(path) {
  try {
    return existsSync(path) ? readFileSync(path, 'utf8') : null
  } catch {
    return null
  }
}

/**
 * The facts a pull request description is written from (spec:
 * review/pull-request-description). The change resolves as `conformance-brief`
 * resolves it, the archive read-only and announced; with no name it resolves
 * none, even when one change is open (design D15). The living list is the one
 * `interlock conformance --living` builds, and it never ends the command.
 */
function descriptionBriefCommand(io, root, positional, flags, json) {
  const sub = 'description-brief'
  const missing = []
  if (flags.changed === undefined) missing.push('--changed')
  if (!strFlag(flags, 'base')) missing.push('--base')
  if (missing.length) io.die(`settle ${sub} requires ${missing.join(', ')}\nusage: ${USAGE_LINES[sub]}`)
  const name = strFlag(flags, 'change') || (typeof positional[2] === 'string' ? positional[2].trim() : '')
  const changed = changedPaths(io, sub, flags)
  if (changed === null) io.die(`settle ${sub} requires --changed\nusage: ${USAGE_LINES[sub]}`)
  const base = strFlag(flags, 'base')

  let resolved = null
  if (name) {
    resolved = resolveChange(root, name, { archived: true })
    if (resolved.error) io.die(`change "${name}" could not be resolved: ${resolved.error}`)
  }
  const dir = resolved ? String(resolved.dir).replace(/\\/g, '/') : null
  // Spoken, never silent: an archived change is read, read-only, from the archive.
  if (resolved && resolved.archived === true) process.stderr.write(`CHANGE READ FROM ARCHIVE: ${dir}\n`)

  let requirements = []
  let sources = []
  if (resolved) {
    const at = resolve(root, dir)
    const specFiles = inspectChange(root, resolved.name, { dir }).specFiles
    requirements = deltaRequirements(
      specFiles
        .map(rel => ({ capability: capabilityOf(rel), text: readOptional(resolve(at, 'specs', rel)) }))
        .filter(f => f.capability && typeof f.text === 'string')
    )
    sources = locateSources({ proposal: readOptional(resolve(at, 'proposal.md')), design: readOptional(resolve(at, 'design.md')) })
  }

  // The same gather `interlock conformance --living` runs (design D14).
  const living =
    typeof io.livingListFor === 'function'
      ? io.livingListFor(root, flags, { change: resolved ? resolved.name : null, changed })
      : { skipped: 'the living-requirements gather is not available to this caller', partial: null, requirements: [], omitted: [], source: 'none' }

  const brief = assembleDescriptionBrief({
    change: resolved ? resolved.name : null,
    dir,
    archived: Boolean(resolved && resolved.archived === true),
    changedPaths: changed,
    base,
    requirements,
    living,
    sources
  })
  io.emit(json, brief.json, brief.text)
}

/**
 * Whether a description holds what the template asks for (spec:
 * review/pull-request-description). `--from-json <key>` reads the string at
 * one top-level key of a platform document, so a failed read of the platform
 * is a broken input and never a description with seven missing sections
 * (design D10). The incomplete verdict goes through `die` with
 * `INCOMPLETE_PREFIX`; with `--json` the object is printed first and the exit
 * code set afterwards, as `tree-check` does on a dirty tree (design D21).
 */
function descriptionCheckCommand(io, flags, json) {
  const sub = 'description-check'
  requireFlags(io, sub, flags, ['file'])
  const source = strFlag(flags, 'file')
  let raw
  if (source === '-') raw = io.readStdin()
  else {
    try {
      raw = readFileSync(source, 'utf8')
    } catch (err) {
      io.die(`--file ${source} could not be read: ${(err && err.message) || String(err)}`)
    }
  }
  let text = raw
  if (flags['from-json'] !== undefined) {
    const key = strFlag(flags, 'from-json')
    if (!key) io.die(`settle ${sub}: --from-json needs a key\nusage: ${USAGE_LINES[sub]}`)
    const shown = source === '-' ? '(stdin)' : source
    let doc
    try {
      doc = JSON.parse(raw)
    } catch (err) {
      io.die(`--file ${shown} is not JSON, so --from-json ${key} has nothing to read: ${(err && err.message) || String(err)}`)
    }
    if (!isObject(doc) || typeof doc[key] !== 'string') {
      io.die(`--file ${shown} holds no string at "${key}", so there is no description to check`)
    }
    text = doc[key]
  }

  const result = checkDescription(text, { change: strFlag(flags, 'change') || null })
  if (result.ok) {
    io.emit(json, result, `description complete: ${result.changeLine.line}\n`)
    return
  }
  const reason = `${INCOMPLETE_PREFIX}${result.problems.join('; ')}`
  if (!json) io.die(reason)
  io.emit(json, result, '')
  process.stderr.write(`interlock: ${reason}\n`)
  process.exitCode = 1
}

// --- validation -----------------------------------------------------------------

/** A record file, parsed; a file that cannot be read or parsed is refused naming the flag and the file. */
function readRecord(io, root, flag, file) {
  let text
  try {
    text = readFileSync(resolve(root, file), 'utf8')
  } catch (err) {
    io.die(`--${flag} ${file} could not be read: ${(err && err.message) || String(err)}`)
  }
  try {
    return JSON.parse(text)
  } catch (err) {
    io.die(`--${flag} ${file} is not JSON: ${(err && err.message) || String(err)}`)
  }
}

/** A record that must be one JSON object. */
function readObjectRecord(io, root, flag, file) {
  const value = readRecord(io, root, flag, file)
  if (!isObject(value)) io.die(`--${flag} ${file} is not a JSON object`)
  return value
}

/** The exec record `verify exec --record` appends to: one JSON object per line, every line read. */
function readExecRecord(io, root, file) {
  let text
  try {
    text = readFileSync(resolve(root, file), 'utf8')
  } catch (err) {
    io.die(`--exec ${file} could not be read: ${(err && err.message) || String(err)}`)
  }
  const entries = []
  text.split('\n').forEach((line, i) => {
    if (!line.trim()) return
    let entry
    try {
      entry = JSON.parse(line)
    } catch (err) {
      io.die(`--exec ${file} line ${i + 1} is not JSON: ${(err && err.message) || String(err)}`)
    }
    if (!isObject(entry)) io.die(`--exec ${file} line ${i + 1} is not a JSON object`)
    entries.push(entry)
  })
  return entries
}

// The comment `/interlock:settle --review` posts beside the findings, or with
// `--summary` the three lines `## Testing` carries (spec: review/validation-comment;
// post-the-proof-beside-the-findings D1, D2, D13). The verdict is the one required
// record that binds the comment to a commit: one that records another head, or
// none, is refused here, as `comment` refuses a review for another commit. An
// optional record for another commit is not refused: the renderer says so in its
// own section. A disagreement or a halt is said in the comment and exits 0,
// because the comment that says so has to be posted. Every optional record the
// caller names is read; one that cannot be read is refused, never dropped quietly.
function validationCommand(io, root, flags, json) {
  const sub = 'validation'
  requireFlags(io, sub, flags, ['head', 'plan', 'results', 'verify'])
  const summary = boolFlag(io, sub, flags, 'summary')
  const unposted = boolFlag(io, sub, flags, 'unposted')
  if (unposted && !summary) io.die(`settle ${sub}: --unposted is only read with --summary\nusage: ${USAGE_LINES[sub]}`)
  const head = strFlag(flags, 'head')
  // The head is the one caller string the comment's heading shows unquoted, so it must be a sha.
  if (!isCommitSha(head)) {
    io.die(`settle ${sub}: --head must be a commit sha, 7 to 64 hex digits (got ${JSON.stringify(flags.head)})\nusage: ${USAGE_LINES[sub]}`)
  }

  const plan = readObjectRecord(io, root, 'plan', strFlag(flags, 'plan'))
  const resultsFile = strFlag(flags, 'results')
  const results = readRecord(io, root, 'results', resultsFile)
  if (!Array.isArray(results)) io.die(`--results ${resultsFile} is not a list of results: verify judge reads an array`)
  const verifyFile = strFlag(flags, 'verify')
  const verify = readObjectRecord(io, root, 'verify', verifyFile)
  if (typeof verify.head !== 'string' || !verify.head) {
    io.die(`--verify ${verifyFile} records no head, so it is not bound to ${head}; judge it with "interlock verify judge --head ${head}"`)
  }
  if (verify.head !== head) io.die(`--verify ${verifyFile} describes another commit: it records ${verify.head}, and the head is ${head}`)

  const optional = flag => {
    if (flags[flag] === undefined) return null
    const file = strFlag(flags, flag)
    if (!file) io.die(`settle ${sub}: --${flag} needs a file\nusage: ${USAGE_LINES[sub]}`)
    return flag === 'exec' ? readExecRecord(io, root, file) : readObjectRecord(io, root, flag, file)
  }
  const review = optional('review')
  if (review?.source === 'posted') io.die(postedRefusal('--review', flags.review))
  const records = {
    head,
    plan,
    results,
    verify,
    exec: optional('exec'),
    pipeline: optional('pipeline'),
    handoff: optional('handoff'),
    review,
    coverage: optional('coverage'),
    evidence: optional('evidence'),
    proof: optional('proof'),
    changed: changedPaths(io, sub, flags)
  }

  if (summary) {
    const text = renderSummary(records, { unposted })
    io.emit(json, { head, unposted, lines: text.split('\n').filter(Boolean) }, text)
    return
  }
  const rendered = renderValidation(records)
  io.emit(json, rendered.json, rendered.text)
}

// --- dispatch -----------------------------------------------------------------

/** What lib/settle-answer-cli.mjs shares with the rest of the family. */
const ANSWER_SHARED = Object.freeze({
  strFlag,
  requireFlags,
  boolFlag,
  usage: sub => USAGE_LINES[sub],
  readFixerResult,
  checkPartition
})

/** What lib/settle-proof-cli.mjs shares with the rest of the family. */
const PROOF_SHARED = Object.freeze({ strFlag, requireFlags, boolFlag, changedPaths, usage: sub => USAGE_LINES[sub] })

/**
 * `interlock settle <subcommand>`. `positional[0]` is `settle`; `positional[1]` the
 * subcommand. `interlock settle --help` never reaches here: the entry file answers
 * `--help` for every command, with `SETTLE_HELP` for this one.
 */
export function settleCommand(io, root, positional, flags, json) {
  const sub = positional[1]
  switch (sub) {
    case 'help':
      process.stdout.write(SETTLE_HELP)
      return
    case 'comment':
      return commentCommand(io, flags, json)
    case 'replies':
      return repliesCommand(io, root, flags, json)
    case 'remediate-brief':
      return remediateBriefCommand(io, root, flags, json)
    case 'fixer-result':
      return fixerResultCommand(io, root, flags, json)
    case 'conformance-brief':
      return conformanceBriefCommand(io, root, positional, flags, json)
    case 'test-paths':
      return testPathsCommand(io, root, flags, json)
    case 'tree-check':
      return treeCheckCommand({ ...io, root }, flags, json)
    case 'staging-pathspecs':
      return stagingPathspecsCommand(io, root, flags)
    case 'archived-change':
      return archivedChangeCommand(io, flags, json)
    case 'description-brief':
      return descriptionBriefCommand(io, root, positional, flags, json)
    case 'description-check':
      return descriptionCheckCommand(io, flags, json)
    case 'handoff-check':
      return handoffCheckCommand(io, root, flags, json)
    case 'validation':
      return validationCommand(io, root, flags, json)
    case 'answer-comments':
      return answerCommentsCommand(io, root, flags, json, ANSWER_SHARED)
    case 'answer-cut':
      return answerCutCommand(io, root, flags, json, ANSWER_SHARED)
    case 'answer-reply':
      return answerReplyCommand(io, root, flags, json, ANSWER_SHARED)
    case 'proof-brief': {
      const change = strFlag(flags, 'change') || (typeof positional[2] === 'string' ? positional[2].trim() : '')
      return proofBriefCommand(io, root, flags, json, { ...PROOF_SHARED, change })
    }
    case 'merge-tree':
      return mergeTreeCommand(io, root, flags, json, PROOF_SHARED)
    case 'proof-run':
      return proofRunCommand(io, root, flags, json, PROOF_SHARED)
    case 'proof-check':
      return proofCheckCommand(io, root, flags, json, PROOF_SHARED)
    case 'proof':
      return proofCommand(io, root, flags, json, PROOF_SHARED)
    default:
      return io.die(
        sub === undefined
          ? `settle needs a subcommand: ${SETTLE_SUBCOMMANDS.join(', ')} (see interlock settle --help)`
          : `unknown settle subcommand ${JSON.stringify(sub)}: expected ${SETTLE_SUBCOMMANDS.join(', ')} (see interlock settle --help)`
      )
  }
}
