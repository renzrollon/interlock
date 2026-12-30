// The proof comment of the settle tester and its checks (design "7", change settle-tester-proof).
// Pure: the manifest, the upload answers, the transcripts and the home directory are handed in,
// so the same inputs render the same bytes.
//
// This module has no escaping of its own. Every text the CLI did not compute is written by one
// of two helpers, `span` or `block` in `writers`, which clean it first. Only the renderer writes
// an image embed or a link, for an artefact of the manifest, with the artefact's id as its text.

import { fenced } from './comment-parts.mjs'
import { LIMITS } from './limits.mjs'
import { inertSpan } from './merge-confidence.mjs'
import { cleanShown } from './proof-scan.mjs'
import { shellQuote } from './session-env.mjs'

// A plain path under `/uploads/`: nothing that could end the link or start markup.
const UPLOAD_URL = /^\/uploads\/[^\s()[\]{}<>"'`\\]+$/
/** Where each upload line redirects the platform's answer, from the repository's top. */
export const UPLOADS_DIR = '.claude/ship/proof/uploads'
// What a blocker's prose keeps while there are still owed rows to count instead.
const PROSE_FLOOR = 500

const list = v => (Array.isArray(v) ? v : [])
const short = sha => String(sha ?? '').slice(0, 7)
const longest = texts => Math.max(0, ...texts.map(t => String(t ?? '').length))

/** An artefact's path as a reader knows it: from its recipe's directory on. */
function nameOf(artefact) {
  const path = String(artefact.path ?? '')
  if (!path.startsWith('/')) return path
  const at = path.lastIndexOf(`/out/${artefact.recipe}/`)
  return at >= 0 ? path.slice(at + '/out/'.length) : path.slice(path.lastIndexOf('/') + 1)
}

/** At most `max` characters, never ending inside a surrogate pair. */
function cutText(text, max) {
  if (text.length <= max) return text
  const last = text.charCodeAt(max - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max)
}

/** Whether the Artefacts table has a row for it. A transcript is shown in its place, or left out and listed. */
const inTable = a => a.class !== 'transcript' || Boolean(a.leftOut)

/** The two ways a text enters the comment, and one count of the secrets both replaced. */
function writers(home) {
  const count = { replaced: 0 }
  const clean = text => {
    const result = cleanShown(String(text ?? ''), { home })
    count.replaced += result.replaced
    return result.text
  }
  const span = (text, inTable = false) => inertSpan(clean(text), { inTable })
  const block = (text, max, note) => {
    const whole = clean(text)
    const shown = max === null ? whole : cutText(whole, max)
    const lines = fenced(shown)
    if (shown.length < whole.length) lines.push(note(whole.length - shown.length))
    return lines
  }
  return { count, span, block }
}

// ---------------------------------------------------------------------------
// The render
// ---------------------------------------------------------------------------

/** Each artefact's upload answer, or why it has none. GitHub has no upload for a comment. */
function uploadsOf(manifest, uploads) {
  const urls = new Map()
  const notUploaded = []
  for (const a of list(manifest.artefacts)) {
    if (!inTable(a)) continue
    const url = uploads?.[a.id]?.url
    let reason = a.leftOut
    if (!reason && a.upload && manifest.platform === 'gitlab') {
      if (typeof url === 'string' && UPLOAD_URL.test(url)) urls.set(a.id, url)
      else reason = url === undefined ? 'no upload answer' : 'the answer names no path under /uploads/'
    }
    if (reason) notUploaded.push({ id: a.id, path: a.path, reason })
  }
  return { urls, notUploaded }
}

function resultLine(manifest, owedCount) {
  const blocking = list(manifest.gate).filter(g => g.blocking)
  const ran = blocking.filter(g => g.state !== 'not run').length
  const failed = list(manifest.gate).filter(g => !g.blocking && g.state === 'failed').length
  const tcs = list(manifest.tcs)
  const blockers = list(manifest.findings).filter(f => f.severity === 'blocker').length
  const parts = [`Gate ${manifest.gateState}`]
  if (ran < blocking.length) parts[0] += `, ${ran} of ${blocking.length} blocking steps ran`
  if (failed) parts.push(`${failed} ${failed === 1 ? 'step that does' : 'steps that do'} not block failed`)
  parts.push(
    tcs.length ? `${tcs.filter(t => t.state === 'captured').length} of ${tcs.length} test cases captured` : 'no test case',
    blockers ? `${blockers} ${blockers === 1 ? 'blocker' : 'blockers'}` : 'no blocker',
    `${owedCount} ${owedCount === 1 ? 'check' : 'checks'} owed by a person`
  )
  return `**Result:** ${parts.join('; ')}.`
}

function gateResult(row) {
  if (row.state === 'not run') return 'not run'
  const parts = [row.timedOut ? `${row.state}, timed out` : row.exitCode === null ? row.state : `${row.state}, exit ${row.exitCode}`]
  if (Number.isFinite(row.durationMs)) parts.push(`${(row.durationMs / 1000).toFixed(1)} s`)
  if (row.runs > 1) parts.push(`run ${row.runs} times`)
  if (!row.blocking) parts.push('does not block')
  return parts.join(', ')
}

/** The owed rows, and one for each owed test case that none of them names. */
function owedRows(manifest) {
  const rows = list(manifest.owed)
  const named = new Set(rows.map(r => r.tc))
  const rest = list(manifest.tcs)
    .filter(tc => tc.state === 'owed' && !named.has(tc.id))
    .map(tc => ({ before: 'merging', what: `${tc.id} ${tc.title} — ${tc.reason}` }))
  return [...rows, ...rest]
}

/** One rendering, at one level of cutting. */
function compose(manifest, { urls, transcripts, home }, cut) {
  const { count, span, block } = writers(home)
  const artefacts = list(manifest.artefacts)
  const byId = new Map(artefacts.map(a => [a.id, a]))
  const embeddable = new Set(
    artefacts
      .filter(a => a.class === 'image' && urls.has(a.id))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
      .slice(0, LIMITS.maxProofImages)
      .map(a => a.id)
  )
  const embedded = new Set()
  const placed = new Set()
  const embed = a => {
    embedded.add(a.id)
    return `![${a.id}](${urls.get(a.id)})`
  }
  /** An image where it belongs: embedded, or named so it is found under the artefacts. */
  const image = a => (embeddable.has(a.id) ? [embed(a), ''] : [`${span(a.id)} ${span(nameOf(a))} is under Artefacts.`, ''])

  const out = [`## Test proof: ${String(manifest.at).slice(0, 10)}`, '']
  out.push(`Head ${span(short(manifest.head))} into ${span(manifest.target)}, merge tree ${span(short(manifest.mergeTree))}.`)
  if (manifest.change) out.push(`Change ${span(manifest.change)}.`)
  for (const l of list(manifest.linked)) {
    const onto = l.baseSha ? ` onto ${span(l.target)} at ${span(short(l.baseSha))}` : ''
    const merged = l.gated === false ? 'merged, and nothing ran in it' : 'tested'
    const state = l.state === 'tested' ? `${merged}${onto}, merge tree ${span(short(l.mergeTree))}` : `not tested: ${span(l.reason)}`
    out.push(`Linked ${span(l.url)}${l.repo ? ` (${span(l.repo)})` : ''}: ${state}.`)
  }
  const owed = owedRows(manifest)
  out.push('', resultLine(manifest, owed.length), '', '### Gate', '')
  if (list(manifest.gate).length) {
    out.push('| Where | Command | Result |', '|---|---|---|')
    for (const g of manifest.gate) out.push(`| ${span(g.where, true)} | ${span(g.command, true)} | ${gateResult(g)} |`)
  } else out.push('No gate step.')

  out.push('', '### Not run', '')
  if (list(manifest.notRun).length) for (const n of manifest.notRun) out.push(`- ${span(n.what)}: ${span(n.why)}`)
  else out.push('Nothing was left out of the plan.')

  out.push('', '### Merge status', '')
  const behind = manifest.behind
  out.push(
    `The head merges cleanly onto ${span(manifest.target)} at ${span(short(manifest.baseSha))}; it is ${behind} ${behind === 1 ? 'commit' : 'commits'} behind.`
  )
  if (manifest.sameAsHead) out.push("The merge result is the head's own tree.")

  // --- screenshots ------------------------------------------------------------
  const transcript = a => {
    const label = `Transcript ${span(a.id)} ${span(nameOf(a))}`
    if (cut.noTranscripts) return [`${label}: not shown.`, '']
    const note = more => `Cut at ${LIMITS.maxProofTranscriptChars} characters: ${more} characters not shown.`
    return [`${label}:`, '', ...block(transcripts[a.id], LIMITS.maxProofTranscriptChars, note), '']
  }
  const shownImages = a => a.class === 'image' && !a.raw && !a.leftOut
  const shownLog = a => a.class === 'transcript' && !a.leftOut && typeof transcripts[a.id] === 'string'
  const group = own => {
    const fresh = own.filter(a => !placed.has(a.id))
    for (const a of fresh) placed.add(a.id)
    const [first, ...rest] = fresh.filter(shownImages)
    const lines = first ? image(first) : []
    if (rest.length && !cut.noDetails) {
      lines.push('<details>', `<summary>${rest.length} more</summary>`, '', ...rest.flatMap(image), '</details>', '')
    } else if (rest.length) lines.push(`${rest.length} more under Artefacts.`, '')
    for (const a of fresh.filter(shownLog)) lines.push(...transcript(a))
    return lines
  }

  out.push('', '### Screenshots', '')
  if (!artefacts.some(a => shownImages(a) || shownLog(a))) out.push('Nothing was captured.', '')
  else {
    for (const tc of list(manifest.tcs)) {
      const own = list(tc.artefacts).map(id => byId.get(id)).filter(Boolean)
      if (!own.some(a => shownImages(a) || shownLog(a))) continue
      out.push(`**${span(tc.id)}** ${span(tc.title)}`, '')
      if (tc.state === 'owed') out.push(`Owed: ${span(tc.reason)}`, '')
      const lines = group(own)
      out.push(...(lines.length ? lines : ['Shown with an earlier test case.', '']))
    }
    const untied = artefacts.filter(a => !placed.has(a.id) && (shownImages(a) || shownLog(a)))
    if (untied.length) out.push('**Not tied to a test case**', '', ...group(untied))
  }

  out.push('### What the renders show', '')
  if (cut.noChecks && list(manifest.checks).length) out.push(`${manifest.checks.length} check row(s) are not shown.`)
  else if (list(manifest.checks).length) {
    out.push("The session's reading of the images:", '')
    for (const c of manifest.checks) out.push(`- ${span(c.check)}: ${span(c.result)}`)
  } else out.push('No check was recorded.')

  // --- findings ---------------------------------------------------------------
  out.push('', '### Findings', '')
  const findings = list(manifest.findings)
  const ordered = [...findings.filter(f => f.severity === 'blocker'), ...findings.filter(f => f.severity !== 'blocker')]
  if (!ordered.length) out.push('No finding.')
  const note = what => n => `(${n} characters cut from the ${what})`
  for (const f of ordered) {
    const blocker = f.severity === 'blocker'
    const max = blocker ? cut.prose : cut.suggestionProse
    out.push(`**${f.id}** (${blocker ? 'blocker' : 'suggestion'}) ${span(f.where)}`, '')
    out.push('What:', '', ...block(f.what, max, note('description')), '')
    if (!blocker && cut.noEvidence) out.push('Evidence is not shown.', '')
    else out.push('Evidence:', '', ...block(f.evidence, max, note('evidence')), '')
  }

  // --- how the renders were made ------------------------------------------------
  out.push('', '<details>', '<summary>How the renders were made</summary>', '')
  for (const r of list(manifest.recipes)) {
    out.push(`- ${span(r.id)}: ${r.state}${r.reason ? `, ${span(r.reason)}` : ''}`)
    for (const c of list(r.corrections)) out.push(`  - ${span(c.id)}: ${c.text}`)
  }
  if (!list(manifest.recipes).length) out.push('No recipe.')
  const raws = artefacts.filter(a => a.class === 'image' && a.raw && !a.leftOut)
  if (raws.length) {
    out.push('', 'Uncorrected renders:', '')
    for (const a of raws) out.push(...(cut.noDetails ? [`${span(a.id)} ${span(nameOf(a))} is under Artefacts.`, ''] : image(a)))
  }
  out.push('', '</details>', '')

  // --- owed and artefacts -------------------------------------------------------
  out.push('### Still owed (by a person)', '')
  const rows = owed.slice(0, cut.owed ?? owed.length)
  if (rows.length) {
    out.push('| Before | What |', '|---|---|')
    for (const o of rows) out.push(`| ${span(o.before, true)} | ${span(o.what, true)} |`)
  } else if (!owed.length) out.push('Nothing.')
  if (rows.length < owed.length) out.push('', `${owed.length - rows.length} more owed row(s) are not shown.`)

  out.push('', '### Artefacts', '')
  const github = manifest.platform !== 'gitlab'
  const attachable = artefacts.filter(inTable)
  if (github && attachable.length) {
    out.push('GitHub has no upload call for a comment, so nothing was uploaded; a person can attach these files.', '')
  }
  const attached = { images: 0, files: 0 }
  const tabled = attachable.slice(0, cut.artefacts ?? attachable.length)
  if (tabled.length) {
    out.push('| Id | File | Size | sha256 | Status |', '|---|---|---|---|---|')
    for (const a of tabled) {
      const url = urls.get(a.id)
      const id = url && !embedded.has(a.id) ? `[${a.id}](${url})` : a.id
      const status = a.leftOut
        ? `left out: ${span(a.leftOut, true)}`
        : github
          ? 'not uploaded'
          : !url
            ? 'not uploaded'
            : embedded.has(a.id)
              ? 'shown above'
              : 'attached'
      if (url) attached[a.class === 'image' ? 'images' : 'files']++
      out.push(`| ${id} | ${span(nameOf(a), true)} | ${Number.isFinite(a.bytes) ? `${a.bytes} bytes` : '-'} | ${a.sha256 ? span(a.sha256.slice(0, 12), true) : '-'} | ${status} |`)
    }
  } else if (!attachable.length) out.push('No file.')
  if (tabled.length < attachable.length) out.push('', `${attachable.length - tabled.length} more file(s) are not listed.`)
  // An image embedded above and cut from the table is still attached.
  for (const a of attachable.slice(tabled.length)) if (embedded.has(a.id)) attached.images++

  const unchecked = list(manifest.privacy?.notChecked)
  out.push(
    '',
    `${manifest.privacy?.scanned ?? 0} file(s) scanned before upload; text inside images and on PDF pages was not scanned` +
      `${unchecked.length ? `; not checked: ${unchecked.join(', ')}` : ''}; ${count.replaced} secret(s) replaced.`
  )
  if (cut.dropped.length) {
    out.push(`CUT: ${cut.dropped.join(', ')}, to keep the comment within ${LIMITS.maxProofCommentChars} characters.`)
  }
  return { text: out.join('\n'), embedded: embedded.size, attached, replaced: count.replaced }
}

/** The largest number from `low` to `high` whose rendering fits, or null when none does. */
function largestThatFits(low, high, render) {
  let best = null
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const result = render(middle)
    if (result.text.length <= LIMITS.maxProofCommentChars) {
      best = middle
      low = middle + 1
    } else high = middle - 1
  }
  return best
}

/**
 * The first rendering within the bound. It loses, in this order: transcript bodies, folded views,
 * check rows and suggestion evidence; then blocker prose is shortened, each to an equal share, and
 * owed rows are counted. A list still too long after that is counted the same way.
 */
function fitted(manifest, inputs) {
  let cut = { dropped: [], prose: null, suggestionProse: null, owed: null, artefacts: null }
  const attempt = extra => compose(manifest, inputs, { ...cut, ...extra })
  const fits = result => result.text.length <= LIMITS.maxProofCommentChars
  let result = attempt({})
  if (fits(result)) return { ...result, cut: false }

  for (const [flag, what] of [
    ['noTranscripts', 'transcript bodies'],
    ['noDetails', 'folded views'],
    ['noChecks', 'check rows'],
    ['noEvidence', "suggestions' evidence"]
  ]) {
    // Where there is nothing of that kind to take, nothing is taken and nothing is said.
    if (attempt({ [flag]: true }).text.length >= result.text.length) continue
    cut = { ...cut, [flag]: true, dropped: [...cut.dropped, what] }
    result = attempt({})
    if (fits(result)) return { ...result, cut: true }
  }

  const findings = list(manifest.findings)
  const blockers = findings.filter(f => f.severity === 'blocker')
  const others = findings.filter(f => f.severity !== 'blocker')
  const blockerProse = longest(blockers.flatMap(f => [f.what, f.evidence]))
  // Each step keeps what the one before it took: [field, what is said, low, high].
  const steps = [
    ['prose', "part of the blockers' text", PROSE_FLOOR, blockerProse],
    ['owed', 'owed rows', 0, owedRows(manifest).length],
    ['prose', "part of the blockers' text", 0, Math.min(PROSE_FLOOR, blockerProse)],
    ['suggestionProse', "part of the suggestions' text", 0, longest(others.map(f => f.what))],
    ['artefacts', 'artefact rows', 0, list(manifest.artefacts).filter(inTable).length]
  ]
  for (const [field, what, low, high] of steps) {
    if (high <= low) continue
    if (!cut.dropped.includes(what)) cut = { ...cut, dropped: [...cut.dropped, what] }
    const best = largestThatFits(low, high, n => attempt({ [field]: n }))
    if (best !== null) return { ...attempt({ [field]: best }), cut: true }
    cut = { ...cut, [field]: low }
  }
  throw new Error(`the proof comment cannot be cut to ${LIMITS.maxProofCommentChars} characters`)
}

/**
 * The comment of a manifest. `uploads` maps an artefact id to the platform's upload answer and
 * `transcripts` maps an artefact id to its text.
 */
export function renderProof(manifest, { uploads = {}, transcripts = {}, home } = {}) {
  const { urls, notUploaded } = uploadsOf(manifest, uploads)
  const { text, embedded, attached, replaced, cut } = fitted(manifest, { urls, transcripts, home })
  return { text, chars: text.length, embedded, attached, notUploaded, replaced, cut }
}

// ---------------------------------------------------------------------------
// The description's line, the uploads and the two checks
// ---------------------------------------------------------------------------

/** The posted comment's address, or null when what the manifest holds is none on this pull request. */
export function addressOf({ pr, comment }) {
  const [page, note, ...more] = String(comment?.url ?? '').split('#')
  return page === pr?.url && /^[\w-]+$/.test(note ?? '') && !more.length ? comment.url : null
}

/** The one line `## Testing` carries. The seal does not cover `comment`, so its address is held to a shape. */
export function renderSummary(manifest) {
  const comment = manifest.comment
  const url = addressOf(manifest)
  const attached = comment?.attached ?? { images: 0, files: 0 }
  const listed = kind => list(manifest.artefacts).filter(a => a.class === kind).length
  const counts =
    attached.images || attached.files
      ? `${attached.images} image(s), ${attached.files} file(s)`
      : `nothing attached, ${listed('image')} image(s) and ${listed('file')} file(s) listed`
  const where = !comment?.url
    ? 'made and not posted'
    : !url
      ? 'posted, and its address could not be read'
      : comment.bodyMatches === false
        ? `${url} (the posted body is not the rendered one)`
        : url
  const untested = list(manifest.linked).filter(l => l.state !== 'tested' || l.gated === false).length
  const linked = untested ? `, ${untested} linked pull request(s) not tested` : ''
  return `- Proof: ${counts}, gate ${manifest.gateState}${linked}, head ${short(manifest.head)}, ${where}`
}

// A word the shell reads as it stands.
const word = text => (/^[A-Za-z0-9_./-]+$/.test(text) ? text : shellQuote(text))

/** One upload command for each artefact marked for upload; none on GitHub. */
export function uploadLines(manifest, { dir = UPLOADS_DIR } = {}) {
  if (manifest.platform !== 'gitlab') return []
  return list(manifest.artefacts)
    .filter(a => a.upload)
    .map(({ id, path }) => {
      const out = `${dir}/${id}.json`
      const line = `glab api --method POST --form ${shellQuote(`file=@${path}`)} projects/:id/uploads > ${word(out)}`
      return { id, path, out, line }
    })
}

/** Whether the platform's rendering shows as many images as the comment embeds. */
export function checkRendered(manifest, html) {
  const images = String(html ?? '').match(/<img\b/gi)?.length ?? 0
  const embedded = manifest.comment?.embedded ?? 0
  const ok = images === embedded
  const line = ok
    ? `render check: ${images} image(s)`
    : `PROOF RENDER MISMATCH: the platform rendered ${images} image(s), the comment embeds ${embedded}`
  return { ok, line, images }
}

/** Whether the posted body is the rendered one, and the comment's address either way. */
export function checkPosted(manifest, { rendered, answer }) {
  const trim = text => String(text ?? '').replace(/[\r\n]+$/, '')
  const want = trim(rendered)
  const got = trim(answer?.body)
  const note = manifest.platform === 'gitlab' && answer?.id !== undefined ? `${manifest.pr.url}#note_${answer.id}` : null
  const url = note ?? (typeof answer?.html_url === 'string' ? answer.html_url : null)
  const bodyMatches = want === got
  const comment = { ...manifest.comment, url, id: answer?.id ?? null, bodyMatches }
  const ok = bodyMatches && url !== null
  let at = 0
  while (at < want.length && want[at] === got[at]) at++
  const line = ok
    ? `proof posted: ${url}`
    : !bodyMatches
      ? `PROOF BODY DIFFERS: the posted body differs from the rendered one at character ${at + 1}${url ? ` (${url})` : ''}`
      : 'PROOF BODY DIFFERS: the answer names no comment, 0 characters compared'
  return { ok, line, comment }
}
