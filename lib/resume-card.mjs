// The halt resume card: the one file a halted ship run leaves behind for the
// person who has to pick it up later.
//
// Everything a halt already records is machine-shaped and scattered — the
// trajectory under `.claude/ship/runs/`, the plan and its fingerprint under
// `.claude/ship/`, the leftover boxes in `tasks.md`, the reason in a summary
// printed to a terminal nobody was watching. A reader coming back in a new
// session, with none of that conversation in context, had to reassemble it. The
// card is that reassembly, written once at the close, in one place, in prose.
//
// Three rules it exists under, and all three are load-bearing:
//
// 1. **It is a record, not a trigger.** Nothing reads it back to decide.
//    `/interlock:ship` still decides whether to skip the classifier from the
//    plan fingerprint, not from this file, so a stale or hand-edited card
//    cannot make a later run reuse a plan it should have rebuilt. The card says
//    that about itself, in the file, because a markdown "resume" artifact that
//    nothing consumes is exactly the thing a reader would otherwise assume is
//    wired in. Two readers show it and nothing more
//    (show-preflight-and-interrupted-runs-at-session-start design D4): the
//    SessionStart preflight lists the cards of open changes from the stamp on
//    each card's first line (`listResumeCards`, below), and the hooks module's
//    `/interlock-handoff` renders one verbatim on request. Neither marks,
//    moves or deletes a card.
// 2. **It never throws.** A read-only checkout, a full disk, an unwritable
//    `.claude/` — each degrades to a no-op that *reports* itself through the
//    return value, and the close turns that into a degradation banner. The run
//    already halted; losing its card must not also change how it halted. This
//    is the outcome-corpus class of the repository's deliberately-different
//    corpus-loss semantics, not the trajectory's.
// 3. **It is bounded, and says where the unbounded copy is.** Every list it
//    prints is capped by `LIMITS.resumeCardListRows` and names the command that
//    prints the whole thing. Truncation is stated, never silent.
//
// Only on a halt. A clean run's summary already ends in `ARCHIVE PENDING` and
// there is nothing to resume.

import { closeSync, existsSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, statSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { LIMITS } from './limits.mjs'

/** Where the card lands, relative to the repo root. Already gitignored. */
export const HANDOFF_DIR = join('.claude', 'handoff')

/** Bump when the card's shape changes, so an older one stays identifiable. */
export const RESUME_CARD_SCHEMA = 'interlock.resume-card/1'

/**
 * What the filename says when the run halted before a plan was adopted and so
 * never got a run id. A literal rather than a timestamp: a card keyed to the
 * clock would accumulate one file per failed invocation, and the thing a reader
 * wants is the latest state of this change, not a pile of them.
 */
export const NO_RUN_ID = 'no-run-id'

/** Halt reasons are already bounded upstream; this is the backstop. */
const MAX_REASON_CHARS = 500

// A change name and a run id both reach us from a branch, a directory or a
// model, so both are untrusted as path components: `../` or a slash would put
// the card somewhere other than the handoff directory.
// Dropping the separators alone would leave `a/b/../c` as `a-b-..-c`: safe,
// because nothing can traverse without a separator, but a filename carrying a
// literal `..` invites the next reader to decide it is fine somewhere else. The
// run of dots collapses too, so no segment ever contains one.
function segment(value, fallback) {
  const s = typeof value === 'string' ? value.trim() : ''
  const safe = s
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '')
  return safe.slice(0, 80) || fallback
}

function clamp(value, max) {
  const s = typeof value === 'string' ? value.trim() : ''
  if (s.length <= max) return s
  return `${s.slice(0, max)}… (truncated)`
}

/**
 * The first `LIMITS.resumeCardListRows` of a list, plus a line saying how many
 * were left out and where the whole list is. Never a silent head.
 */
function rows(list, { whole }) {
  const all = Array.isArray(list) ? list.filter(Boolean) : []
  const cap = LIMITS.resumeCardListRows
  if (all.length <= cap) return { shown: all, note: null }
  return {
    shown: all.slice(0, cap),
    note: `_… and ${all.length - cap} more — the full list is in ${whole}._`
  }
}

// A label or an outcome printed inside a backticked span on one list row: a
// backtick or a newline from a plan or a host would break the row apart.
function inline(value, max) {
  return clamp(typeof value === 'string' ? value.replace(/[`\r\n]+/g, ' ') : '', max)
}

// A session id is pasted into a shell command, so it is printed only when it is
// a plain identifier: no whitespace, no shell syntax, and no leading `-` that
// `claude` would read as a flag. The host's ids are UUIDs.
function isResumableId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value)
}

// Whether the state home names the directory the close ran in. Text only —
// trailing separators ignored, nothing read from disk — so a home reached
// through a symlink prints a line naming a real path rather than losing one.
function samePath(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false
  const trim = p => (p.length > 1 ? p.replace(/[\\/]+$/, '') || p.slice(0, 1) : p)
  return trim(a) === trim(b)
}

/**
 * Where this change's card lives, relative to the repo root.
 *
 * One card per change per run. A second halt of the same run overwrites its own
 * card, which is correct: the card describes the run's final state, and two
 * cards for one run would only ask a reader to work out which is current.
 *
 * @param {{change?: string, runId?: string}} [input]
 * @returns {string} repo-relative path
 */
export function resumeCardPath({ change, runId } = {}) {
  return join(HANDOFF_DIR, `ship-${segment(change, 'unnamed')}-${segment(runId, NO_RUN_ID)}.md`)
}

/**
 * Render the card. Pure: every fact is passed in, nothing is read from disk and
 * nothing is inferred about a future run.
 *
 * In particular this never predicts whether the next ship will reuse the plan.
 * It reports what is stored now and what the reuse rule is; the recomputation
 * happens at the next `run start`, against artifacts that may change in
 * between, and a card that guessed would be wrong exactly when it mattered.
 *
 * `cwd` is the directory the close ran in and `stateHome` the directory its
 * corpora went to (design D14); the two differ for a run in a linked worktree,
 * where this card is written under the main checkout. `laneSessions` is every
 * lane for which the host recorded a session id, with that lane's outcome.
 *
 * @param {object} input
 * @param {Array<{label?: string, sessionId?: string, outcome?: string}>} [input.laneSessions]
 * @param {string|null} [input.stateHome]
 * @returns {string} the markdown body
 */
export function formatResumeCard({
  change,
  runId = null,
  halted = null,
  leftoverTaskIds = [],
  plan = null,
  planStored = false,
  waves = [],
  laneSessions = [],
  degradations = [],
  projectSlug = null,
  cwd = null,
  stateHome = null
} = {}) {
  const name = typeof change === 'string' && change.trim() ? change.trim() : 'unnamed'
  const reason = clamp(halted, MAX_REASON_CHARS) || 'the run halted without recording a reason'
  const hasRun = typeof runId === 'string' && runId.length > 0
  const elsewhere = typeof stateHome === 'string' && stateHome.length > 0 && !samePath(stateHome, cwd)
  const lines = []

  // The stamp `parseResumeCardStamp` reads back: change it and the parser together.
  lines.push(`<!-- ${RESUME_CARD_SCHEMA} change=${name} run=${hasRun ? runId : NO_RUN_ID} -->`)
  lines.push(`# Ship halted — ${name}`)
  lines.push('')
  lines.push(reason)
  lines.push('')
  lines.push(
    'This file is a record, not a trigger. Nothing reads it back: the next ship decides ' +
      'what to skip from the stored plan fingerprint, never from this card. ' +
      '**Do not start another ship run unless the user asks.**'
  )
  lines.push('')

  lines.push('## Where this run stopped')
  lines.push('')
  lines.push(`- change: \`${name}\``)
  lines.push(
    hasRun
      ? `- run: \`${runId}\``
      : '- run: none — the run halted before a plan was adopted, so no trajectory was opened'
  )
  if (projectSlug) lines.push(`- project: \`${projectSlug}\``)
  if (cwd) lines.push(`- cwd: \`${cwd}\``)
  // Only when it differs, so a main-checkout card is byte-identical to one
  // written before the state home existed. When it does differ, the corpora are
  // not in the tree the run worked on, and a reader in either tree needs to be
  // told which relative paths mean which.
  if (elsewhere) {
    lines.push(
      `- state home: \`${stateHome}\` — the trajectory, the outcome line and this card were written ` +
        'here; the other relative paths in this card are relative to the cwd above'
    )
  }
  if (hasRun) {
    lines.push(
      `- trajectory: \`${elsewhere ? join(stateHome, '.claude', 'ship', 'runs', `${runId}.jsonl`) : `.claude/ship/runs/${runId}.jsonl`}\``
    )
    lines.push('')
    lines.push('Read the whole walk that led here rather than re-deriving it:')
    lines.push('')
    lines.push('```bash')
    lines.push(`interlock run-log show ${runId}`)
    lines.push(`interlock run-log query --run ${runId} --halted`)
    lines.push('```')
  }
  lines.push('')

  lines.push('## Leftover tasks')
  lines.push('')
  const leftover = rows(leftoverTaskIds, { whole: `\`openspec/changes/${name}/tasks.md\`` })
  if (!leftover.shown.length) {
    lines.push(
      `Every box in \`openspec/changes/${name}/tasks.md\` is ticked. The halt was not about ` +
        'unfinished tasks — read the reason above. A ship run that reuses this plan finds no work, and ' +
        'tests and commits nothing.'
    )
  } else {
    lines.push('Boxes still unchecked in `openspec/changes/' + name + '/tasks.md`:')
    lines.push('')
    for (const id of leftover.shown) lines.push(`- \`${id}\``)
    if (leftover.note) {
      lines.push('')
      lines.push(leftover.note)
    }
    lines.push('')
    // Deliberately NOT paste-ready over the whole list. Most of these ids were
    // never dispatched — the run halted — and `interlock tasks tick` is
    // mechanical: it flips a marker by id and verifies nothing. A command that
    // ticked all of them would delete the only on-disk record of what is left to
    // do, which is the outcome the halt that wrote this card exists to prevent.
    lines.push(
      'Some of these are done on disk and only unticked; the rest were never attempted, ' +
        'because the run stopped. Tick **only** the ones you have checked are implemented — ' +
        'ticking the rest is how unimplemented work ships behind a `[x]`:'
    )
    lines.push('')
    lines.push('```bash')
    lines.push(`interlock tasks tick ${name} --ids <the ids above you verified are done>`)
    lines.push('```')
  }
  lines.push('')

  lines.push('## The plan')
  lines.push('')
  if (plan && typeof plan === 'object') {
    lines.push(
      plan.reused
        ? `This run **reused** the stored plan (${plan.status}): ${plan.reason}`
        : `This run **rebuilt** the plan (${plan.status}): ${plan.reason}`
    )
  } else {
    lines.push(
      'This run ended before the plan-reuse check reported, so whether the classifier ran ' +
        'was never observed.'
    )
  }
  lines.push('')
  if (planStored) {
    lines.push(
      'A plan and its fingerprint are on disk at `.claude/ship/plan.json` and ' +
        '`.claude/ship/plan-fingerprint.json`, and they name this change. The next ship ' +
        'skips the wave classifier only if a fingerprint recomputed from the current ' +
        'artifacts still matches — ticking a checkbox does not break it; editing an ' +
        'artifact, or adding, removing, reordering or rewording a task does, and so does ' +
        'passing a different `--solo` / `--waves` / `--tdd` shape.'
    )
  } else {
    lines.push(
      'No stored plan on disk names this change, so the next ship classifies the waves ' +
        'again. That is the normal cost of a first run, not a fault.'
    )
  }
  lines.push('')

  lines.push('## Waves, as far as they got')
  lines.push('')
  const waveRows = rows(
    (Array.isArray(waves) ? waves : []).map(w =>
      w && typeof w === 'object'
        ? `- wave ${w.wave ?? '?'} (${w.kind ?? 'unknown'}): ${w.ok ?? '?'} ok, ${w.failed ?? '?'} failed`
        : null
    ),
    { whole: hasRun ? `\`interlock run-log show ${runId}\`` : 'the run receipt' }
  )
  if (!waveRows.shown.length) lines.push('No wave was recorded — the run halted before or during the first one.')
  else {
    for (const row of waveRows.shown) lines.push(row)
    if (waveRows.note) {
      lines.push('')
      lines.push(waveRows.note)
    }
  }
  // A task whose handoff packet was rejected is counted ok in the rows above, so a
  // reader who trusts the counts would trust work nobody validated. Said here, by id.
  const rejectedIds = [
    ...new Set(
      (Array.isArray(waves) ? waves : []).flatMap(w =>
        w && typeof w === 'object' && Array.isArray(w.reportRejected)
          ? w.reportRejected.filter(id => typeof id === 'string' && id.length > 0)
          : []
      )
    )
  ]
  if (rejectedIds.length) {
    lines.push('')
    lines.push(
      `Note, handoff reports rejected: ${inline(rejectedIds.join(', '), 400)}. These tasks were ` +
        'recorded as done, but their handoff packets failed validation, so nothing checked ' +
        'what they report. Read their paths before trusting them.'
    )
  }
  lines.push('')

  lines.push('## Lanes with a host session')
  lines.push('')
  // Only a lane whose host recorded a session id is listed, and only an id that
  // is safe to paste gets a command: a command a reader cannot run is worse
  // than its absence. An id that was recorded but is not a plain identifier is
  // said, not dropped. The Workflow host records no lane session, so a run
  // there always lands on the absence sentence.
  const recorded = (Array.isArray(laneSessions) ? laneSessions : []).filter(
    lane => lane && typeof lane === 'object' && typeof lane.sessionId === 'string' && lane.sessionId.length > 0
  )
  const laneRows = rows(
    recorded.map(lane => {
      const label = inline(lane.label, 120) || 'unlabelled lane'
      const outcome = inline(lane.outcome, 200) || 'outcome not recorded'
      return isResumableId(lane.sessionId)
        ? `- \`${label}\` (${outcome}): \`claude --resume ${lane.sessionId} --fork-session\``
        : `- \`${label}\` (${outcome}): the recorded session id is not a safe identifier, so no resume command is printed for it`
    }),
    {
      whole: hasRun
        ? `\`interlock run-log query --run ${runId} --type agent-result\``
        : 'the run manifest, `.claude/ship/run.json`'
    }
  )
  if (!laneRows.shown.length) {
    lines.push('No lane recorded a host session, so there is no session to resume.')
  } else {
    for (const row of laneRows.shown) lines.push(row)
    if (laneRows.note) {
      lines.push('')
      lines.push(laneRows.note)
    }
    if (recorded.some(lane => isResumableId(lane.sessionId))) {
      lines.push('')
      lines.push(
        'Each command works only if the session still exists: the host deletes transcripts after ' +
          'its retention period, and a session deleted in the desktop app is gone with its ' +
          'transcript. `--fork-session` resumes into a new session, so the recorded one is left as ' +
          'it was.'
      )
    }
  }
  lines.push('')

  lines.push('## Degraded before the halt')
  lines.push('')
  const bannerRows = rows(
    (Array.isArray(degradations) ? degradations : []).map(b => (typeof b === 'string' ? `- ${b}` : null)),
    { whole: 'the printed summary' }
  )
  if (!bannerRows.shown.length) lines.push('No degradation banners were raised.')
  else {
    for (const row of bannerRows.shown) lines.push(row)
    if (bannerRows.note) {
      lines.push('')
      lines.push(bannerRows.note)
    }
  }
  lines.push('')

  lines.push('## Picking it up')
  lines.push('')
  lines.push('1. Fix what the halt reason names. A halt is a gate that failed closed, not a flake.')
  if (leftover.shown.length) {
    lines.push('2. Tick anything already done but unticked, with the command above.')
    lines.push(
      `3. In a new session, when a person asks for it: \`/interlock:ship ${name}\`. A stored ` +
        'plan whose fingerprint still matches is reused, so the wave classifier is not paid ' +
        'for twice. Add `--apply-only` if you want the waves alone and will review and commit ' +
        'yourself.'
    )
    lines.push('')
    lines.push(
      'The wave cursor and the previous wave\'s handoff packets are **not** resumed: ' +
        '`.claude/ship/state.json` is replaced at wave 0 by the next run. Work that was ' +
        'written but never ticked can therefore be dispatched again, which is why step 2 is ' +
        'not optional.'
    )
  } else {
    lines.push('2. Run the suite, and commit yourself what `git status` still shows of this change.')
    lines.push(
      '3. To have a task run again instead, untick it in `tasks.md` first; then, in a new session, ' +
        `when a person asks for it: \`/interlock:ship ${name}\`. With every box ticked that command ` +
        'dispatches nothing.'
    )
  }
  lines.push('')

  return lines.join('\n')
}

// The writer's first line, read back. Anchored on the schema, so a card of
// another shape is no card; a change or run carrying a separator is refused.
const SCHEMA_PATTERN = RESUME_CARD_SCHEMA.replace(/[.\/]/g, '\\$&')
const STAMP = new RegExp(`^<!-- ${SCHEMA_PATTERN} change=([^\\s/\\\\]+) run=([^\\s/\\\\]+) -->$`)

/**
 * The change and run id a card's first line names, or `null` when the line is
 * not this schema's stamp. The inverse of the stamp `formatResumeCard` writes.
 *
 * @param {string} line
 * @returns {{change: string, runId: string} | null}
 */
export function parseResumeCardStamp(line) {
  if (typeof line !== 'string') return null
  const m = STAMP.exec(line.replace(/\r$/, ''))
  if (!m || m[1] === '.' || m[1] === '..') return null
  return { change: m[1], runId: m[2] }
}

/** How much of a card the listing reads: the stamp line, never the body. */
const STAMP_BYTES = 512

function firstLine(path) {
  const fd = openSync(path, 'r')
  try {
    const buffer = Buffer.alloc(STAMP_BYTES)
    const n = readSync(fd, buffer, 0, STAMP_BYTES, 0)
    return buffer.toString('utf8', 0, n).split('\n')[0]
  } finally {
    closeSync(fd)
  }
}

const messageOf = err => (err && err.message) || String(err)

/**
 * The halt resume cards under each root's handoff directory, as the
 * SessionStart preflight lists them (design D4). A card whose change still has
 * a directory under `changesDir` is listed with its absolute path, change, run
 * id and modification time; the cards of other changes are counted under
 * `archived`; a `ship-*.md` without a readable stamp is named under
 * `unreadable`. Every handoff directory opened or found absent is recorded
 * under `lookedIn`, and two roots naming one real directory are read once.
 *
 * Reads the first line of each card and nothing past it; marks, moves and
 * deletes nothing. Never throws.
 *
 * @param {{roots?: string[], changesDir?: string}} [input]
 * @returns {{listed: Array<{path: string, change: string, runId: string, writtenAt: string|null}>, archived: number, unreadable: Array<{path: string, reason: string}>, lookedIn: string[]}}
 */
export function listResumeCards({ roots = [], changesDir } = {}) {
  const out = { listed: [], archived: 0, unreadable: [], lookedIn: [] }
  try {
    const seen = new Set()
    for (const root of Array.isArray(roots) ? roots : []) {
      if (typeof root !== 'string' || !root) continue
      const dir = resolve(root, HANDOFF_DIR)
      let real = dir
      try {
        real = realpathSync(dir)
      } catch {
        // An absent directory is still one directory, named as given.
      }
      if (seen.has(real)) continue
      seen.add(real)
      out.lookedIn.push(dir)
      let names
      try {
        names = readdirSync(dir)
      } catch (err) {
        if (!(err && err.code === 'ENOENT')) out.unreadable.push({ path: dir, reason: messageOf(err) })
        continue
      }
      for (const name of names.filter(n => n.startsWith('ship-') && n.endsWith('.md')).sort()) {
        const path = join(dir, name)
        let stamp
        try {
          stamp = parseResumeCardStamp(firstLine(path))
        } catch (err) {
          out.unreadable.push({ path, reason: messageOf(err) })
          continue
        }
        if (!stamp) {
          out.unreadable.push({ path, reason: `the first line is not an ${RESUME_CARD_SCHEMA} stamp` })
          continue
        }
        let open = false
        try {
          open = typeof changesDir === 'string' && statSync(join(changesDir, stamp.change)).isDirectory()
        } catch {
          open = false
        }
        if (!open) {
          out.archived++
          continue
        }
        let writtenAt = null
        try {
          writtenAt = statSync(path).mtime.toISOString()
        } catch {
          writtenAt = null
        }
        out.listed.push({ path, change: stamp.change, runId: stamp.runId, writtenAt })
      }
    }
  } catch (err) {
    out.unreadable.push({ path: String(roots), reason: messageOf(err) })
  }
  return out
}

/**
 * Write the card for a halted run.
 *
 * Never throws — see the module header. The caller gets a reason, never an
 * exception, and turns it into a degradation banner.
 *
 * @param {string} root repo root; `.claude/handoff` is created beneath it
 * @param {object} [input] everything `formatResumeCard` takes
 * @returns {{written: boolean, path: string|null, reason: string|null}}
 */
export function writeResumeCard(root, input = {}) {
  try {
    if (typeof root !== 'string' || !root.trim()) {
      return { written: false, path: null, reason: 'no root directory given' }
    }
    if (!existsSync(root)) {
      return { written: false, path: null, reason: `root does not exist: ${root}` }
    }
    const rel = resumeCardPath(input)
    const dest = join(root, rel)
    mkdirSync(join(root, HANDOFF_DIR), { recursive: true })
    writeFileSync(dest, formatResumeCard(input))
    // The repo-relative path, not the absolute one: it is printed in a summary
    // a person reads next to a `cwd:` row, and it is what they type.
    return { written: true, path: rel, reason: null }
  } catch (err) {
    // Deliberately swallowed: see the module header.
    return { written: false, path: null, reason: (err && err.message) || String(err) }
  }
}
