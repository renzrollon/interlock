// The rules of the answer pass `/interlock:settle --answer` drives over a review somebody
// posted on a pull request: which comments are read, how each posted severity is sorted into
// the cut the fix round takes, and the one reply that gives every posted finding a row
// (change answer-a-posted-review-in-settle, design "The three commands", "D6, D17" and
// "The reply").
//
// Pure: no node: import, no file is read or written. `lib/settle-answer-cli.mjs` does both.

import { findingId, findingKey } from './findings.mjs'
import { LIMITS } from './limits.mjs'
import { inertSpan } from './merge-confidence.mjs'
import { canonicalizePath } from './risk.mjs'
import { isCommitSha, sameCommit } from './settle-validation.mjs'

export const ANSWER_CUT_PREFIX = 'ANSWER CUT:'
export const ANSWER_WIDENED_PREFIX = 'ANSWER CUT WIDENED:'
export const ANSWER_TARGETS_PREFIX = 'ANSWER CUT TARGETS:'
export const ANSWER_UNCHECKED_PREFIX = 'ANSWER CUT NOT CHECKED:'
export const NO_FINDING_PREFIX = 'COMMENT YIELDED NO FINDING:'
export const REPLY_CUT_PREFIX = 'CUT:'

/** A posted severity word to the band it is sorted into. A word it lacks is never guessed. */
export const POSTED_BANDS = Object.freeze({
  critical: 'blocker',
  high: 'blocker',
  blocker: 'blocker',
  warning: 'warning',
  medium: 'suggestion',
  med: 'suggestion',
  low: 'suggestion',
  minor: 'suggestion',
  nit: 'suggestion',
  info: 'suggestion',
  suggestion: 'suggestion'
})

const RANK = { blocker: 3, warning: 2, suggestion: 1 }
const rankOf = band => RANK[band] ?? 0

// Words that say what the others are, and rank nothing.
const IGNORED_WORDS = new Set(['severity', 'priority'])

/** The band of a severity as written: the highest among its words, or null when not sorted. */
export function bandOf(severity) {
  const words = (String(severity ?? '').toLowerCase().match(/\p{L}+/gu) ?? []).filter(w => !IGNORED_WORDS.has(w))
  let best = null
  for (const word of words) {
    if (!Object.hasOwn(POSTED_BANDS, word)) return null
    if (rankOf(POSTED_BANDS[word]) > rankOf(best)) best = POSTED_BANDS[word]
  }
  return best
}

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isText = v => typeof v === 'string' && v.trim() !== ''
const list = v => (Array.isArray(v) ? v : [])

/** The number a comment reference names, or why it names none. */
export function commentNumberOf(ref) {
  const text = typeof ref === 'string' ? ref.trim() : ''
  if (/#(pullrequestreview-|discussion_r)/.test(text)) {
    return { refusal: `${text}: a review and a review thread are not read, only a conversation comment` }
  }
  const found = /^(\d+)$/.exec(text) ?? /^https?:\/\/\S+#issuecomment-(\d+)$/.exec(text)
  if (found) return { number: found[1] }
  return { refusal: `${JSON.stringify(text)} is neither a comment number nor a comment URL ending #issuecomment-<number>` }
}

const numberOfComment = c => /#issuecomment-(\d+)$/.exec(String(c?.url ?? ''))?.[1] ?? ''

function commentEntry(c, bodyPath) {
  const body = typeof c?.body === 'string' ? c.body : ''
  return {
    number: numberOfComment(c),
    url: c?.url ?? '',
    author: c?.author?.login ?? '',
    association: c?.authorAssociation ?? '',
    createdAt: c?.createdAt ?? '',
    chars: body.length,
    bodyPath,
    body
  }
}

const NOT_A_DOCUMENT = 'the document holds no "comments" list: it is not what "gh pr view <n> --json comments" prints'

/** The comments the references name, in the document's order, or the first reason one cannot be taken. */
export function selectComments(doc, refs, bodiesDir) {
  if (!isObject(doc) || !Array.isArray(doc.comments)) return { refusal: NOT_A_DOCUMENT }
  const known = new Map(doc.comments.map(c => [numberOfComment(c), c]))
  const wanted = new Set()
  for (const ref of list(refs)) {
    const { number, refusal } = commentNumberOf(ref)
    if (refusal) return { refusal }
    const found = known.get(number)
    if (!found) return { refusal: `no comment of the pull request has the number ${number}` }
    if (!isText(found.body)) return { refusal: `comment ${number} is empty` }
    wanted.add(found)
  }
  if (!wanted.size) return { refusal: 'no comment was named' }
  const dir = String(bodiesDir).replace(/\/+$/, '')
  return {
    comments: doc.comments.filter(c => wanted.has(c)).map(c => commentEntry(c, `${dir}/${numberOfComment(c)}.md`))
  }
}

/** Every comment of the document, oldest first: one line each, and the entries without bodies. */
export function listComments(doc) {
  if (!isObject(doc) || !Array.isArray(doc.comments)) return { refusal: NOT_A_DOCUMENT }
  const oldestFirst = doc.comments
    .map(c => commentEntry(c, null))
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))
  const lines = oldestFirst.map(
    c =>
      `${c.number}  ${c.author}  ${c.association}  ${String(c.createdAt).slice(0, 10)}  ` +
      `${c.chars} chars  ${inertSpan(c.body.split('\n')[0])}`
  )
  return {
    lines: lines.length ? lines : ['The pull request has no comment.'],
    comments: oldestFirst.map(({ body, ...rest }) => rest)
  }
}

// --- the cut -----------------------------------------------------------------

const escapeRegExp = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const holdsToken = (body, token) => new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(token)}(?![\\p{L}\\p{N}])`, 'u').test(body)

/**
 * Why a path cannot name a file the fix round may edit, or null. The comment's author controls
 * the body, so a path being in the body says nothing about where it leads. A first segment that
 * opens with `~` or `$` is a relative path to `canonicalizePath`, and the home directory or a
 * variable to a shell and to a reader who normalises it. It is read from the canonical path, so
 * `./~/x` and `a/../~/x` are refused as `~/x` is. Git's own directory is inside the repository,
 * but git reports no edit there: the round's checks and its diff would never show one, and a
 * hook written there runs at the round's own commit. The case is folded because a file system
 * may ignore it.
 */
function pathFault(file) {
  if (/[\p{Cc}\u2028\u2029]/u.test(file)) return 'holds a line break or a control character'
  const path = canonicalizePath(file)
  if (path === null || /^[~$]/.test(path)) return 'is not a path inside the repository'
  if (path.split('/').some(segment => segment.toLowerCase() === '.git')) return "is inside git's own directory"
  return null
}

/** The files the entries name, canonical and one time each: what `git check-ignore` is asked about. */
export function entryPaths(entries) {
  const paths = new Set()
  for (const entry of list(entries)) {
    const file = isObject(entry) ? entry.file : null
    if (isText(file) && pathFault(file) === null) paths.add(canonicalizePath(file))
  }
  return [...paths]
}

const CHECK_IGNORE = 'git check-ignore --verbose --non-matching -z --stdin'

/**
 * What `git check-ignore --verbose --non-matching -z --stdin` printed: for each path it was
 * asked about, whether git ignores it. A record is four NUL-ended fields: the source of the
 * pattern, its line, the pattern and the path. A path no pattern matches has the first three
 * empty, and one whose pattern opens with `!` is taken back in, so neither is ignored.
 *
 * @returns {{answers: Map<string, boolean>}|{refusal: string}}
 */
export function ignoreAnswers(text) {
  const fields = String(text ?? '').split('\0')
  if (fields.at(-1) === '') fields.pop()
  if (fields.length % 4 !== 0) return { refusal: `is not what "${CHECK_IGNORE}" prints` }
  const answers = new Map()
  for (let i = 0; i < fields.length; i += 4) {
    const pattern = fields[i + 2]
    answers.set(fields[i + 3], pattern !== '' && !pattern.startsWith('!'))
  }
  return { answers }
}

/** Why an entry is refused, or null. `ignored` is git's answers, or null when nobody asked git. */
function entryFault(entry, bodies, seenRefs, ignored) {
  if (!isObject(entry)) return 'is not an object'
  const { comment, ref = null, severity, file = null, line = null, title } = entry
  if (!bodies.has(comment)) return `names comment ${JSON.stringify(comment)}, which the comments record does not hold`
  const body = bodies.get(comment)
  if (!isText(title) || /[\r\n\u2028\u2029]/.test(title)) return 'has a "title" that is not one non-empty line'
  if (!isText(severity)) return 'has a "severity" that is not a non-empty string'
  if (line !== null && !(Number.isInteger(line) && line > 0)) return 'has a "line" that is neither null nor a positive integer'
  if (file !== null) {
    if (!isText(file)) return 'has a "file" that is neither null nor a path'
    const outside = pathFault(file)
    if (outside) return `has "file" ${JSON.stringify(file)}, which ${outside}`
    if (!body.includes(file)) return `has "file" ${JSON.stringify(file)}, which the body of comment ${comment} does not hold`
    // Git reports no edit to a path it ignores, as it reports none inside its own directory.
    if (ignored?.get(canonicalizePath(file))) {
      return `has "file" ${JSON.stringify(file)}, which git ignores: an edit there would show in no diff`
    }
  }
  if (ref !== null) {
    if (!isText(ref) || !holdsToken(body, ref)) {
      return `has "ref" ${JSON.stringify(ref)}, which the body of comment ${comment} does not hold as a whole token`
    }
    const key = `${comment}\u0000${ref}`
    if (seenRefs.has(key)) return `gives "ref" ${JSON.stringify(ref)} of comment ${comment} a second time`
    seenRefs.add(key)
  }
  return null
}

/** Entries of one finding identity joined: the highest band, and the word of the entry that gave it. */
function joinEntries(entries) {
  const groups = new Map()
  for (const entry of entries) {
    const { comment, severity, title } = entry
    const ref = entry.ref ?? null
    // The canonical path: the string the round is briefed with is the string that was checked.
    const file = entry.file == null ? null : canonicalizePath(entry.file)
    const line = entry.line ?? null
    const key = findingKey({ file, title })
    const band = bandOf(severity)
    const group = groups.get(key)
    if (!group) {
      groups.set(key, { id: findingId({ file, title }), band, severity, refs: [{ comment, ref }], file, line, title })
      continue
    }
    group.refs.push({ comment, ref })
    group.line ??= line
    if (rankOf(band) > rankOf(group.band)) Object.assign(group, { band, severity })
  }
  return [...groups.values()]
}

function findingOf({ id, band, severity, refs, file, line, title }, bodyPaths, all) {
  const widened = all && band === 'suggestion'
  const sources = refs.map(({ comment, ref }) => `${bodyPaths.get(comment)} (${ref === null ? 'no reviewer id' : `reviewer id ${ref}`})`)
  return {
    id,
    ...(band ? { severity: widened ? 'warning' : band } : {}),
    postedSeverity: severity,
    refs,
    file,
    line,
    title,
    description: `Posted on the pull request. The reviewer's own words are in ${sources.join(' and in ')}.`,
    ...(widened ? { widened: true } : {})
  }
}

/**
 * One line per finding in a band the fix round takes, with its file and title as inert text, so
 * a person reads what the round is pointed at before any edit. The path is the canonical one
 * the record holds: `a/../b` is shown as the file it names.
 */
function targetsOf(surviving) {
  const taken = surviving.filter(f => rankOf(f.severity) > RANK.suggestion)
  if (!taken.length) return []
  return [
    `${ANSWER_TARGETS_PREFIX} ${taken.length} finding(s) in a band the fix round takes, each with the file it names`,
    ...taken.map(f => {
      const where = f.file === null ? '(no file)' : inertSpan(`${f.file}${f.line ? `:${f.line}` : ''}`)
      return `  ${f.id} ${f.severity} ${where} ${inertSpan(f.title)}`
    })
  ]
}

/** Each severity word as written, with its band and how many entries gave it, in first-read order. */
function wordsOf(entries) {
  const words = new Map()
  for (const { severity } of entries) {
    const word = severity.trim()
    const seen = words.get(word)
    if (seen) seen.count += 1
    else words.set(word, { word, band: bandOf(word), count: 1 })
  }
  return [...words.values()]
}

/** The shortest the reply to this record can be: every droppable row dropped, every other one shortened. */
function shortestReply(record, bound) {
  // Two 64-digit ids stand for the longest heads, and `left for a person` is the longest status.
  const head = 'f'.repeat(64)
  const rows = [
    ...record.surviving.map(f => rowOfFinding(f, f.severity === 'suggestion' ? 'left' : 'left for a person')),
    ...record.unsorted.map(f => rowOfFinding(f, 'not sorted'))
  ]
  const posted = { ...record, head }
  return composeReply({ head, posted, round: 'kept-nothing', rows, bound, shortest: true }).text.length
}

/**
 * The cut of the entries the session copied from the named comments.
 *
 * `lines` is the summary and `targets` the findings it admits, one line each; the command prints both.
 * `ignored` is what `ignoreAnswers` read. With it, a file git ignores is refused, and so is a
 * cut git gave no answer for; without it the cut says that nobody asked git.
 *
 * @returns {{record, counts, words, lines, targets}|{refusal: string}}
 */
export function cutFindings(commentsRecord, entries, { head, all = false, ignored = null } = {}) {
  if (!isCommitSha(head)) return { refusal: `--head ${JSON.stringify(head)} is not a commit sha` }
  const comments = list(commentsRecord?.comments)
  if (!comments.length) return { refusal: 'the comments record holds no comment' }
  if (!Array.isArray(entries) || !entries.length) return { refusal: 'the findings file holds no finding' }

  const bodies = new Map(comments.map(c => [c.number, String(c.body ?? '')]))
  const seenRefs = new Set()
  for (const [i, entry] of entries.entries()) {
    const fault = entryFault(entry, bodies, seenRefs, ignored)
    if (fault) return { refusal: `entry ${i + 1} ${fault}` }
  }
  const named = entryPaths(entries)
  const unanswered = ignored ? named.filter(path => !ignored.has(path)) : []
  if (unanswered.length) {
    // Names no entry: nothing in the findings file is wrong, so there is nothing in it to correct.
    return {
      refusal:
        `--ignored holds no answer for ${unanswered.map(p => JSON.stringify(p)).join(', ')}: ` +
        `pipe what --paths prints through "${CHECK_IGNORE}"`
    }
  }

  const bodyPaths = new Map(comments.map(c => [c.number, c.bodyPath]))
  const joined = joinEntries(entries)
  const surviving = joined.filter(g => g.band).map(g => findingOf(g, bodyPaths, all))
  const unsorted = joined.filter(g => !g.band).map(g => findingOf(g, bodyPaths, all))
  const record = {
    source: 'posted',
    head,
    all: Boolean(all),
    comments: comments.map(({ body, ...rest }) => rest),
    surviving,
    unsorted
  }

  const shortest = shortestReply(record, LIMITS.maxAnswerReplyChars)
  if (shortest > LIMITS.maxAnswerReplyChars) {
    return {
      refusal:
        `the shortest reply to this cut is ${shortest} characters and a reply holds ${LIMITS.maxAnswerReplyChars}: ` +
        'name fewer comments or leave out --all'
    }
  }

  const inBand = band => surviving.filter(f => f.severity === band).length
  const counts = {
    read: entries.length,
    blockers: inBand('blocker'),
    warnings: inBand('warning'),
    suggestions: inBand('suggestion'),
    unsorted: unsorted.length,
    widened: surviving.filter(f => f.widened).length,
    admitted: inBand('blocker') + inBand('warning')
  }
  const words = wordsOf(entries)
  const yielded = new Set(entries.map(e => e.comment))
  const lines = [
    `${ANSWER_CUT_PREFIX} ${counts.read} entries read from ${comments.length} comment(s) at ${head}`,
    `  in a band the fix round takes: ${counts.blockers} blocker(s), ${counts.warnings} warning(s); it defers one in a protected test path`,
    `  left, one row each in the reply: ${counts.suggestions}`,
    `  not sorted, one row each in the reply: ${counts.unsorted}`,
    `  words read: ${words.map(w => `${inertSpan(w.word)} → ${w.band ?? 'not sorted'} ×${w.count}`).join('; ')}`,
    ...(all ? [`${ANSWER_WIDENED_PREFIX} --all records ${counts.widened} finding(s) of the suggestion band as warnings`] : []),
    ...comments.filter(c => !yielded.has(c.number)).map(c => `${NO_FINDING_PREFIX} ${c.number}`),
    ...(!ignored && named.length
      ? [`${ANSWER_UNCHECKED_PREFIX} no --ignored input was given, so git was not asked whether it ignores the ${named.length} file(s) named`]
      : [])
  ]
  return { record, counts, words, lines, targets: targetsOf(surviving) }
}

// --- the rows and the reply --------------------------------------------------

const findingsOf = posted => [...list(posted?.surviving), ...list(posted?.unsorted)]

function rowOfFinding(finding, status, reason = null) {
  return {
    id: finding.id,
    refs: list(finding.refs),
    postedSeverity: finding.postedSeverity,
    band: finding.severity ?? null,
    status,
    reason
  }
}

/** Why the inputs do not belong to one answer pass, or null. The fixer result's shape is the caller's to check. */
function replyFault(posted, { head, brief, result }) {
  if (posted?.source !== 'posted') {
    return 'the record is not a posted record: "interlock settle answer-cut" writes one'
  }
  if (!isCommitSha(head)) return `--head ${JSON.stringify(head)} is not a commit sha`
  if (!brief !== !result) return `${brief ? '--result' : '--brief'} is missing: the two are given together`
  if (!brief) {
    return sameCommit(head, posted.head)
      ? null
      : `the head moved from ${posted.head} to ${head}: the round's --brief and --result are missing`
  }
  if (brief.round !== 1) return `the briefing record is for round ${brief.round}, and an answer pass runs round 1 only`
  if (!sameCommit(brief.head, posted.head)) {
    return `the briefing record is for head ${brief.head}, and the posted record was read at ${posted.head}`
  }
  const held = new Set(findingsOf(posted).map(f => f.id))
  const named = [...list(brief.findings), ...list(brief.deferred).map(d => d?.id)]
  const foreign = [...new Set(named.filter(id => !held.has(id)))]
  return foreign.length ? `the briefing record names ${foreign.join(', ')}, which the posted record does not hold` : null
}

/**
 * One row per posted finding with its status. `pushed` is read from the two heads: a round
 * that committed moved the head.
 *
 * @returns {{round: 'none'|'kept-nothing'|'pushed', rows: object[]}|{refusal: string}}
 */
export function answerRows(posted, { head, brief, result } = {}) {
  const refusal = replyFault(posted, { head, brief, result })
  if (refusal) return { refusal }
  const round = !brief ? 'none' : sameCommit(head, posted.head) ? 'kept-nothing' : 'pushed'
  const fixed = new Set(list(result?.fixed))
  const declined = new Map(list(result?.notFixed).map(e => [e.id, e.reason ?? null]))
  const deferred = new Map(list(brief?.deferred).map(e => [e.id, e.reason ?? null]))
  const unsorted = new Set(list(posted.unsorted))
  const rows = findingsOf(posted).map(f => {
    if (unsorted.has(f)) return rowOfFinding(f, 'not sorted')
    if (fixed.has(f.id)) return rowOfFinding(f, round === 'pushed' ? 'fixed' : 'open')
    if (declined.has(f.id)) return rowOfFinding(f, 'declined', declined.get(f.id))
    if (deferred.has(f.id)) return rowOfFinding(f, 'left for a person', deferred.get(f.id))
    return rowOfFinding(f, f.severity === 'suggestion' ? 'left' : 'open')
  })
  return { round, rows }
}

/** Every status a row of the reply can carry, in the order the reply counts them. */
export const STATUSES = Object.freeze(['fixed', 'declined', 'left for a person', 'left', 'not sorted', 'open'])
const ROUND_LINES = { none: 'No fix round ran.', 'kept-nothing': 'The round kept no change.' }

const cell = text => inertSpan(text, { inTable: true })

function fullRow(row, finding) {
  const refs = row.refs.map(r => r.ref).filter(isText)
  const where = finding.file ? cell(`${finding.file}${finding.line ? `:${finding.line}` : ''}`) : '—'
  return (
    `| ${row.id} | ${refs.length ? cell(refs.join(', ')) : '—'} | ${cell(row.postedSeverity)} | ${row.status} | ` +
    `${where} | ${cell(finding.title)} | ${row.reason ? cell(row.reason) : ''} |`
  )
}

const shortRow = row => `| ${row.id} |  |  | ${row.status} |  |  |  |`

function composeReply({ head, posted, round, rows, bound, shortest = false }) {
  const count = status => rows.filter(r => r.status === status).length
  const preamble = [
    `## Answer to the posted review — ${head}`,
    '',
    `Findings read at ${posted.head} from comment(s) ${list(posted.comments).map(c => c.number).join(', ')}.`,
    `${STATUSES.map(s => `${count(s)} ${s}`).join(', ')}.`,
    "`fixed` is the fixer's claim: no review read the answer, so it is not a confirmation.",
    '`left` was not briefed: its severity is below the cut. `not sorted` carries a severity the cut does not know. ' +
      '`open` is above the cut, and no change of this pass answers it.',
    ...(ROUND_LINES[round] ? [ROUND_LINES[round]] : []),
    '',
    '| id | ref | severity | status | where | finding | note |',
    '|---|---|---|---|---|---|---|'
  ].join('\n')

  const findings = new Map(findingsOf(posted).map(f => [f.id, f]))
  const table = rows.map(row => fullRow(row, findings.get(row.id) ?? {}))
  const dropped = { left: 0, 'not sorted': 0 }
  let shortened = 0
  // Each line of the comment with its newline, kept current as rows are dropped or shortened.
  let size = preamble.length + 1 + table.reduce((n, line) => n + line.length + 1, 0)
  const cutLine = () =>
    dropped.left || dropped['not sorted'] || shortened
      ? `${REPLY_CUT_PREFIX} ${dropped.left} left row(s) and ${dropped['not sorted']} not sorted row(s) dropped, ` +
        `${shortened} row(s) shortened to fit ${bound} characters`
      : ''
  const over = () => {
    const last = cutLine()
    return shortest || size + (last ? last.length + 1 : 0) > bound
  }

  for (const status of ['left', 'not sorted']) {
    for (let i = rows.length - 1; i >= 0 && over(); i -= 1) {
      if (rows[i].status !== status) continue
      size -= table[i].length + 1
      table[i] = null
      dropped[status] += 1
    }
  }
  for (let i = rows.length - 1; i >= 0 && over(); i -= 1) {
    if (table[i] === null) continue
    const short = shortRow(rows[i])
    if (short.length >= table[i].length) continue
    size -= table[i].length - short.length
    table[i] = short
    shortened += 1
  }

  const last = cutLine()
  const text = `${[preamble, ...table.filter(line => line !== null), ...(last ? [last] : [])].join('\n')}\n`
  return { text, dropped: dropped.left + dropped['not sorted'], shortened }
}

/** The one comment posted back: within `bound`, never without the row of a briefed or deferred finding. */
export function renderAnswerReply({ head, posted, round, rows, bound }) {
  return composeReply({ head, posted, round, rows, bound })
}
