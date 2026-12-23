/**
 * The report's three figures that need a join the corpus alone cannot make:
 * the lean first-pass rate, whether a run's commit reached the mainline, and
 * whether a later `fix` touched a file that commit added.
 *
 * Pure. Git is reached only through the `exec(file, args, {cwd, maxBuffer})`
 * a caller hands `readHistory`; this module imports nothing, and every failure
 * is a value with a reason, never a throw. A count that needs a history read
 * that did not happen is `null`, never 0: an absent read must not look like a
 * history in which nothing landed.
 *
 * Name-keyed accumulators are a `Map` or `Object.create(null)`, so a halt
 * reason or a path called `constructor` is counted like any other.
 *
 * Spec: report/indicators, report/corpus-reading.
 */

import { isEvidenceRecordPath } from './run-evidence.mjs'

const DAY_SECONDS = 86_400

/** Refs tried for the mainline, after the target of `origin/HEAD`, in order. */
export const MAINLINE_REFS = Object.freeze([
  'refs/remotes/origin/HEAD',
  'refs/remotes/origin/main',
  'refs/remotes/origin/master',
  'refs/heads/main',
  'refs/heads/master'
])

const FALLBACK_ORDER = MAINLINE_REFS.slice(1)
const RS = '\x1e'
const US = '\x1f'
const NO_REASON = 'no reason recorded'

/** A rate as the parts of an indicator; `lib/report.mjs` adds the source. */
function rateOf(value, observedOf, notObserved, reason) {
  const seen = observedOf > 0
  return {
    value: seen ? Math.round(value * 10000) / 10000 : null,
    observedOf,
    notObserved,
    reason: seen ? null : reason
  }
}

/**
 * A halt reason with every run of digits as `N` and every run of whitespace or
 * control characters as one space. A halt reason can quote what an agent
 * reported, so a folded reason is what every surface prints.
 * @param {unknown} text
 * @returns {string}
 */
export function foldReason(text) {
  if (typeof text !== 'string') return NO_REASON
  const folded = text
    .replace(/\d+/g, 'N')
    .replace(/[\s\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ')
    .trim()
  return folded || NO_REASON
}

/**
 * What a first-pass rate did with the runs whose owed commit is missing, one line
 * per kind that occurred. Shared by both rates and both surfaces.
 * @param {{refused: number, unknown: number}|undefined} commits
 * @returns {string[]}
 */
export function commitCountLines(commits) {
  const { refused = 0, unknown = 0 } = commits || {}
  return [
    ...(refused > 0 ? [`commit refused: ${refused} run(s), counted and not a first pass`] : []),
    ...(unknown > 0 ? [`commit unknown: ${unknown} run(s), not observed`] : [])
  ]
}

/**
 * The lean first-pass parts over the digest's runs.
 * @param {object[]} runs
 * @param {{maxReasons: number}} bounds
 */
export function leanFirstPass(runs, { maxReasons }) {
  const list = Array.isArray(runs) ? runs : []
  let receipts = 0
  let notLean = 0
  let notObserved = 0
  let notHalted = 0
  let halted = 0
  const commits = { refused: 0, unknown: 0 }
  const reasons = new Map()
  for (const run of list) {
    if (!run || run.hasReceipt !== true) continue
    receipts++
    if (run.strict === true || typeof run.remediationRounds === 'number') {
      notLean++
      continue
    }
    if (run.strict !== false) {
      notObserved++
      continue
    }
    if (run.halted === true) {
      halted++
      const reason = foldReason(run.haltReason)
      reasons.set(reason, (reasons.get(reason) || 0) + 1)
    } else if (run.commitProblem === 'refused') {
      // Finished with no commit: a run that did not ship, and not a halt either.
      commits.refused++
    } else if (run.commitProblem === 'unknown') {
      commits.unknown++
      notObserved++
    } else {
      notHalted++
    }
  }
  const observedOf = notHalted + halted + commits.refused
  const ordered = [...reasons.entries()]
    .map(([reason, count]) => ({ reason, runs: count }))
    .sort((a, b) => b.runs - a.runs || (a.reason < b.reason ? -1 : a.reason > b.reason ? 1 : 0))
  const cap = Number.isInteger(maxReasons) && maxReasons > 0 ? maxReasons : ordered.length
  const listed = ordered.slice(0, cap)
  const left = ordered.slice(cap)
  const reason = receipts === 0 ? 'no run has written a receipt' : 'no receipt belongs to a run that recorded a lean start'
  return {
    rate: rateOf(notHalted / (observedOf || 1), observedOf, notObserved, reason),
    runs: notHalted,
    commits,
    notLean,
    halts: {
      runs: halted,
      reasons: listed,
      omitted: { reasons: left.length, runs: left.reduce((sum, r) => sum + r.runs, 0) }
    },
    note:
      'A lean run has no review step, and a fix attempt inside a run does not count against this figure. ' +
      'A --review, --handoff or --conformance run records a lean start and, when it halts before its review, ' +
      'no remediation count, so it counts as lean. This is not the first-pass ship rate.'
  }
}

/**
 * The mainline from the `for-each-ref` text: the target of `origin/HEAD`, then
 * the four fallbacks in order. `null` when none exists.
 * @param {string} text
 * @returns {{ref: string, tip: string}|null}
 */
export function pickMainline(text) {
  const refs = new Map()
  for (const line of String(text || '').split('\n')) {
    const [ref, symref, sha] = line.split('\0')
    if (ref && sha) refs.set(ref, { symref: symref || '', sha: sha.trim() })
  }
  const head = refs.get('refs/remotes/origin/HEAD')
  if (head && head.symref) {
    const target = refs.get(head.symref)
    return { ref: head.symref, tip: target ? target.sha : head.sha }
  }
  for (const ref of FALLBACK_ORDER) {
    const found = refs.get(ref)
    if (found) return { ref, tip: found.sha }
  }
  return null
}

const TYPED = /^(?:[a-z]+(?:\([^)]*\))?!?: \S|Revert ")/
const SQUASH_STYLE = /\(#\d+\)\s*$/
const SHA = /^[0-9a-f]{40}$/

/**
 * Parse the `git log -z --name-status` text of design section 2.
 * @param {string} text
 * @param {number} maxCommits
 * @param {string} [tip]
 */
export function parseHistory(text, maxCommits, tip) {
  const commits = new Map()
  const order = []
  let skipped = 0
  let records = 0
  for (const chunk of String(text || '').split(RS).slice(1)) {
    records++
    const fields = chunk.split(US)
    const sha = fields[0]
    const at = Number(fields[2])
    if (fields.length < 6 || !SHA.test(sha) || !Number.isInteger(at)) {
      skipped++
      continue
    }
    const tokens = fields
      .slice(5)
      .join(US)
      .split('\0')
      .map(token => token.trim())
      .filter(Boolean)
    if (tokens.length % 2 !== 0) {
      skipped++
      continue
    }
    const files = []
    for (let i = 0; i < tokens.length; i += 2) files.push({ status: tokens[i], path: tokens[i + 1] })
    commits.set(sha, {
      parents: fields[1].split(' ').filter(Boolean),
      at,
      subject: fields[3],
      body: fields[4],
      files
    })
    order.push(sha)
  }
  const firstParent = []
  let cur = tip && commits.has(tip) ? tip : order[0]
  const seen = new Set()
  while (cur && commits.has(cur) && !seen.has(cur)) {
    seen.add(cur)
    firstParent.push(cur)
    cur = commits.get(cur).parents[0]
  }
  let squashStyle = 0
  for (const sha of firstParent) {
    const commit = commits.get(sha)
    if (commit.parents.length === 1 && SQUASH_STYLE.test(commit.subject)) squashStyle++
  }
  let read = 0
  let typed = 0
  for (const commit of commits.values()) {
    if (commit.parents.length >= 2) continue
    read++
    if (TYPED.test(commit.subject)) typed++
  }
  return {
    commits,
    firstParent,
    truncated: records >= maxCommits,
    skipped,
    squashStyle,
    subjects: { read, typed }
  }
}

function firstLine(error) {
  const text = error && typeof error.message === 'string' ? error.message : String(error)
  return text.split('\n')[0].trim() || 'unknown error'
}

function failure(call, error, bounds) {
  const code = error && error.code
  if (code === 'ENOBUFS') {
    return {
      ok: false,
      reason: `git ${call} read exceeded its byte bound (${bounds.maxBytes}); narrow it with interlock report --since <iso>`
    }
  }
  if (code === 'ETIMEDOUT' || (error && error.killed && error.signal === 'SIGTERM')) {
    return {
      ok: false,
      reason: `git ${call} read outlived its time bound; interlock report --since <iso> shortens the read`
    }
  }
  return { ok: false, reason: `git ${call} read failed: ${firstLine(error)}` }
}

/**
 * Two git calls through `exec`: the refs, then the log. Never throws.
 * @param {(file: string, args: string[], opts: object) => string} exec
 * @param {string} cwd
 * @param {{since: number|null, maxCommits: number, maxBytes: number}} bounds
 */
export function readHistory(exec, cwd, bounds) {
  try {
    let refText
    try {
      refText = String(
        exec('git', ['for-each-ref', '--format=%(refname)%00%(symref)%00%(objectname)', ...MAINLINE_REFS], { cwd })
      )
    } catch (error) {
      return failure('refs', error, bounds)
    }
    const mainline = pickMainline(refText)
    if (!mainline) {
      return {
        ok: false,
        reason: `git found no mainline ref (${MAINLINE_REFS.join(', ')}); git remote set-head origin --auto sets origin/HEAD`
      }
    }
    const args = [
      '-c',
      'log.showSignature=false',
      'log',
      '-z',
      '--no-renames',
      '--name-status',
      `--max-count=${bounds.maxCommits}`
    ]
    if (Number.isFinite(bounds.since)) args.push(`--since=@${Math.floor(bounds.since)}`)
    args.push(`--format=%x1e%H%x1f%P%x1f%ct%x1f%s%x1f%b%x1f`, mainline.ref)
    let logText
    try {
      logText = String(exec('git', args, { cwd, maxBuffer: bounds.maxBytes }))
    } catch (error) {
      return failure('history', error, bounds)
    }
    const parsed = parseHistory(logText, bounds.maxCommits, mainline.tip)
    const tipCommit = parsed.commits.get(mainline.tip)
    return {
      ok: true,
      mainline: {
        ref: mainline.ref,
        tip: mainline.tip,
        tipAt: tipCommit ? new Date(tipCommit.at * 1000).toISOString() : null
      },
      // The start bound the log was asked with, or null: what the read cannot hold.
      since: Number.isFinite(bounds.since) ? Math.floor(bounds.since) : null,
      ...parsed
    }
  } catch (error) {
    return { ok: false, reason: `git history read failed: ${firstLine(error)}` }
  }
}

const FIX_SUBJECT = /^(?:fix|revert)(?:\([^)]*\))?!?:/
const isFix = subject => FIX_SUBJECT.test(subject) || subject.startsWith('Revert "')
const REVERT_SUBJECT = /^revert(?:\([^)]*\))?!?:/
const isRevertSubject = subject => REVERT_SUBJECT.test(subject) || subject.startsWith('Revert "')
const REVERTS_LINE = /^This reverts commit ([0-9a-f]{7,40})/gim
/** The commit ids a body names with a `This reverts commit <id>` line. */
const revertedIds = body => [...String(body || '').matchAll(REVERTS_LINE)].map(m => m[1].toLowerCase())
const prefixOf = (a, b) => typeof a === 'string' && typeof b === 'string' && a.length >= 7 && b.length >= 7 && (a.startsWith(b) || b.startsWith(a))

function resolveCommit(raw, commits) {
  const value = String(raw).trim().toLowerCase()
  if (SHA.test(value)) return { id: value }
  if (/^[0-9a-f]{7,39}$/.test(value)) {
    const hits = []
    for (const key of commits.keys()) {
      if (key.startsWith(value)) hits.push(key)
      if (hits.length > 1) break
    }
    if (hits.length === 1) return { id: hits[0] }
    if (hits.length === 0) return { id: null }
    let n = 0
    for (const key of commits.keys()) if (key.startsWith(value)) n++
    return { reason: `the commit id ${value} matches ${n} commits in the history read` }
  }
  return { reason: `the receipt's commit ${String(raw).trim().slice(0, 40)} is not a commit id` }
}

function prOf(commit) {
  const merge = /^Merge pull request #(\d+)/.exec(commit.subject || '')
  if (merge) return Number(merge[1])
  // GitLab's merge-commit trailer; `[ ]` keeps the residue test's phrase out.
  const trailer = /^See merge[ ]request\s+\S+!(\d+)/m.exec(commit.body || '')
  return trailer ? Number(trailer[1]) : null
}

const NO_START_REASON =
  'the run recorded no start time, and the history read starts one day before the earliest recorded start, so a commit absent from it may still have merged'
const LANDING_NOTE =
  'Not on the mainline reads three ways here and ancestry cannot tell them apart: the commit was never merged, ' +
  'it was rewritten or squashed before its pull request merged, or the clone is shallow and holds no history past its boundary. ' +
  'It is never read as unmerged alone.'
const REVERT_NOTE =
  'A later revert is a commit after the landing, inside the window, with fewer than two parents, that is a revert by subject on a file the run commit added, ' +
  'or that names the run in a "This reverts commit" line. It is counted for every landed run whose window has closed, ' +
  'including a run that added no file, which the later-fix figure leaves out. A window the mainline tip has not passed is not observed.'
const LATER_NOTE =
  'A later fix is a fix or revert commit after the landing, inside the window, on a file the run commit added. ' +
  'A renamed file loses its later fixes. A window the mainline tip has not passed is not observed.'

/**
 * The landing and later-fix parts over the digest's runs and one history read.
 * @param {object[]} runs
 * @param {object|null} read  readHistory's return, or null when no read was made
 * @param {{maxListed: number, windowDays: number}} bounds
 */
export function landingFigures(runs, read, bounds) {
  const { laterFixList, ...figures } = figuresAndFixes(runs, read, bounds)
  return figures
}

/**
 * Each landed run whose window is closed and whose commit added a file, with the
 * commits its later-fix count counted. Built in the loop that counts them.
 * @param {object[]} runs
 * @param {object|null} read  readHistory's return, or null when no read was made
 * @param {{windowDays: number}} bounds
 * @returns {{runId: string, change: string|null, commit: string, landedAt: string, fixes: string[]}[]}
 */
export function laterFixCommits(runs, read, { windowDays }) {
  return figuresAndFixes(runs, read, { maxListed: 0, windowDays }).laterFixList
}

function figuresAndFixes(runs, read, { maxListed, windowDays }) {
  const list = Array.isArray(runs) ? runs : []
  const withCommit = []
  let withoutCommit = 0
  for (const run of list) {
    if (!run || run.hasReceipt !== true) continue
    if (typeof run.commit === 'string' && run.commit.trim()) withCommit.push(run)
    else withoutCommit++
  }
  const made = Boolean(read && read.ok)
  const placed = withCommit.map(run => ({ run, state: 'not-observed', landing: null, landedAt: null, pr: null, laterFixes: null, reason: null, added: null, landAt: null }))

  const windowSeconds = windowDays * DAY_SECONDS
  let squashReason = null
  if (made) {
    if (read.truncated) squashReason = `the history read stopped at its commit bound`
    const children = new Map()
    for (const [sha, commit] of read.commits) {
      for (const parent of commit.parents) {
        if (!read.commits.has(parent)) continue
        if (!children.has(parent)) children.set(parent, [])
        children.get(parent).push(sha)
      }
    }
    const index = new Map(read.firstParent.map((sha, i) => [sha, i]))
    for (const entry of placed) {
      const resolved = resolveCommit(entry.run.commit, read.commits)
      if (resolved.reason) {
        entry.reason = resolved.reason
        continue
      }
      if (!resolved.id || !read.commits.has(resolved.id)) {
        if (read.truncated) {
          entry.reason = `the history read stopped at its commit bound`
        } else if (read.squashStyle > 0) {
          entry.reason = `the mainline holds ${read.squashStyle} squash-style commit(s), so a commit absent from its history may still have merged`
        } else if (Number.isFinite(read.since) && !Number.isFinite(Date.parse(entry.run.startedAt))) {
          // The bound was taken from the other runs' starts, so it says nothing
          // about how old this run's commit may be.
          entry.reason = NO_START_REASON
        } else {
          entry.state = 'not-on-mainline'
        }
        continue
      }
      let best = null
      const seen = new Set([resolved.id])
      const queue = [resolved.id]
      while (queue.length) {
        const sha = queue.pop()
        if (index.has(sha) && (best === null || index.get(sha) > index.get(best))) best = sha
        for (const child of children.get(sha) || []) {
          if (!seen.has(child)) {
            seen.add(child)
            queue.push(child)
          }
        }
      }
      if (best === null) {
        entry.reason = 'the commit is in the history read but no first-parent commit reaches it'
        continue
      }
      const landing = read.commits.get(best)
      entry.state = 'landed'
      entry.resolved = resolved.id
      entry.landing = best
      entry.landAt = landing.at
      entry.landedAt = new Date(landing.at * 1000).toISOString()
      entry.pr = prOf(landing)
      // The run's own evidence record is a file the harness wrote. Counting it would give every
      // run an added file, and a run that only modified files would enter the later-fix figure.
      entry.added = new Set(
        read.commits.get(resolved.id).files.filter(f => f.status === 'A' && !isEvidenceRecordPath(f.path)).map(f => f.path)
      )
    }
  }
  const noRead = !made
  const noReadReason = read && read.ok === false ? read.reason : 'git history was not read'

  const landed = placed.filter(e => e.state === 'landed')
  const notOnMainline = placed.filter(e => e.state === 'not-on-mainline').length
  const notObservedEntries = placed.filter(e => e.state === 'not-observed')
  const observedOf = landed.length + notOnMainline

  let landingReason = null
  if (withCommit.length === 0) landingReason = 'no receipt carries a commit'
  else if (noRead) landingReason = noReadReason
  else if (notObservedEntries.length) landingReason = notObservedEntries[0].reason
  else landingReason = 'nothing observed this value'

  // --- the later fix ---
  const typedCount = made ? read.subjects.typed : 0
  const fixes = []
  if (made && typedCount > 0) {
    for (const [sha, commit] of read.commits) {
      if (commit.parents.length >= 2 || !isFix(commit.subject)) continue
      fixes.push({ sha, at: commit.at, paths: new Set(commit.files.map(f => f.path)) })
    }
  }
  let tipTime = null
  if (made && read.mainline) {
    const tipCommit = read.commits.get(read.mainline.tip)
    if (tipCommit) tipTime = tipCommit.at
    else if (read.mainline.tipAt) tipTime = Date.parse(read.mainline.tipAt) / 1000
  }
  let windowOpen = 0
  let noFileAdded = 0
  let withFix = 0
  let observedFix = 0
  const fixShas = new Set()
  const laterFixList = []
  const fixable = made && typedCount > 0
  if (fixable) {
    for (const entry of landed) {
      if (tipTime === null || tipTime < entry.landAt + windowSeconds) {
        windowOpen++
        continue
      }
      if (entry.added.size === 0) {
        noFileAdded++
        continue
      }
      observedFix++
      const hits = fixes.filter(
        f => f.at > entry.landAt && f.at <= entry.landAt + windowSeconds && [...f.paths].some(p => entry.added.has(p))
      )
      entry.laterFixes = hits.length
      laterFixList.push({
        runId: entry.run.runId,
        change: entry.run.change ?? null,
        commit: entry.run.commit,
        landedAt: entry.landedAt,
        fixes: hits.map(f => f.sha)
      })
      if (hits.length) withFix++
      for (const f of hits) fixShas.add(f.sha)
    }
  }

  // --- the later revert: the same history, the same window; no git call ---
  const reverting = made
    ? [...read.commits].filter(([, commit]) => commit.parents.length < 2)
    : []
  let revWindowOpen = 0
  let revObserved = 0
  let revWith = 0
  const revShas = new Set()
  for (const entry of landed) {
    if (tipTime === null || tipTime < entry.landAt + windowSeconds) {
      revWindowOpen++
      entry.windowClosed = false
      continue
    }
    entry.windowClosed = true
    revObserved++
    const ids = [entry.run.commit, entry.resolved, entry.landing].map(v => (typeof v === 'string' ? v.trim().toLowerCase() : null))
    const hits = []
    for (const [sha, commit] of reverting) {
      if (!(commit.at > entry.landAt && commit.at <= entry.landAt + windowSeconds)) continue
      const bySubject = isRevertSubject(commit.subject) && commit.files.some(f => entry.added.has(f.path))
      const byName = !bySubject && revertedIds(commit.body).some(id => ids.some(own => prefixOf(id, own)))
      if (bySubject || byName) hits.push(sha)
    }
    entry.reverts = hits.length
    if (hits.length) revWith++
    for (const sha of hits) revShas.add(sha)
  }
  let revertReason = null
  if (!made || landed.length === 0) revertReason = landingReason
  else revertReason = 'no landed run has a closed window'
  const laterReverts = {
    windowDays,
    rate: rateOf(revWith / (revObserved || 1), revObserved, revWindowOpen, revertReason),
    runsReverted: made ? revWith : null,
    revertCommits: made ? revShas.size : null,
    windowOpen: made ? revWindowOpen : null,
    note: REVERT_NOTE
  }
  // The unprinted per-run list the grouped report figure reads; not bounded by `maxListed`.
  const placedList = placed.map(e => ({
    runId: e.run.runId,
    state: e.state,
    laterFixes: e.laterFixes,
    reverts: e.reverts ?? null,
    windowClosed: e.windowClosed === true
  }))

  const byStart = [...placed].sort((a, b) => {
    const ta = Date.parse(a.run.startedAt)
    const tb = Date.parse(b.run.startedAt)
    const na = Number.isNaN(ta) ? -Infinity : ta
    const nb = Number.isNaN(tb) ? -Infinity : tb
    return nb - na || (String(a.run.runId) < String(b.run.runId) ? -1 : 1)
  })
  const cap = Number.isInteger(maxListed) && maxListed >= 0 ? maxListed : byStart.length
  const perRun = byStart.slice(0, cap).map(e => {
    const item = {
      runId: e.run.runId,
      change: e.run.change ?? null,
      commit: e.run.commit,
      state: e.state,
      landing: e.landing,
      landedAt: e.landedAt,
      pr: e.pr,
      laterFixes: e.laterFixes
    }
    if (e.state === 'not-observed') item.reason = e.reason || noReadReason
    return item
  })

  const prs = landed.map(e => e.pr).filter(pr => pr !== null)
  const perPr = new Map()
  for (const pr of prs) perPr.set(pr, (perPr.get(pr) || 0) + 1)

  const landing = {
    mainline: made ? read.mainline : null,
    rate: rateOf(landed.length / (observedOf || 1), observedOf, notObservedEntries.length, landingReason),
    landed: made ? landed.length : null,
    notOnMainline: made ? notOnMainline : null,
    withoutCommit,
    pullRequests: made
      ? {
          named: prs.length,
          distinct: perPr.size,
          withMoreThanOneRun: [...perPr.values()].filter(n => n > 1).length,
          unnamed: landed.length - prs.length
        }
      : { named: null, distinct: null, withMoreThanOneRun: null, unnamed: null },
    history: made
      ? {
          truncated: read.truncated,
          skipped: read.skipped,
          squashStyle: read.squashStyle,
          noStart: placed.filter(e => e.reason === NO_START_REASON).length
        }
      : null,
    perRun,
    perRunOmitted: byStart.length - perRun.length,
    note: LANDING_NOTE
  }
  if (!made) {
    landing.mainline = null
    landing.landed = null
    landing.notOnMainline = null
  }

  let laterReason = null
  if (!made) laterReason = landingReason
  else if (typedCount === 0) laterReason = 'no commit subject in the history read carries a conventional type'
  else if (landed.length === 0) laterReason = landingReason
  else laterReason = 'no landed run has both a closed window and a file its commit added'
  const laterFixes = {
    windowDays,
    rate: rateOf(withFix / (observedFix || 1), observedFix, windowOpen + noFileAdded, laterReason),
    runsWithALaterFix: fixable ? withFix : null,
    fixCommits: fixable ? fixShas.size : null,
    windowOpen: fixable ? windowOpen : null,
    noFileAdded: fixable ? noFileAdded : null,
    subjects: made ? { read: read.subjects.read, typed: read.subjects.typed } : null,
    note: LATER_NOTE
  }
  return { landing, laterFixes, laterReverts, placed: placedList, laterFixList }
}
