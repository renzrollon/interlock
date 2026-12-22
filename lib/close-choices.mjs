// The choices a run's close names for the owner: which open questions of the
// change were settled without them.
//
// The decision ledger holds every one (`decisions.md`, shared/DECISION-LEDGER.md),
// and the ship summary, which is the last thing an owner reads, named none. So a
// choice nobody asked them about was on disk, was in the shipped code, and reached
// them only if they opened the file.
//
// The order is what the ledger can tell without an opinion:
//   1. a question still open: nobody answered it and the change was built anyway;
//   2. a default: the evidence says so (`default:`), or cites nothing of the repository;
//   3. a question the repository answered: the evidence cites a file of it.
// Within a rank the ledger's own order stands. A row a person settled is not a
// choice made for them; those are counted and not listed.
//
// Pure: a read ledger in, lines out. The bounds are `LIMITS.closeChoiceRows` and
// `LIMITS.closeChoiceCellChars`.

import { AGENT_RESOLVED, LEDGER_FILE, readLedger } from './ledger.mjs'
import { LIMITS } from './limits.mjs'

export const CHOICES_HEADLINE = 'CHOICES MADE FOR YOU:'

const isText = v => typeof v === 'string' && v.trim() !== ''

// `human decision 2026-08-12`, `the owner answered 2026-11-23`, `decided by the user`: the ways a
// row cites a person. A standing instruction the agent worked under is not one.
const PERSON = '(?:human|owner|user|person)'
const BY_A_PERSON = new RegExp(
  `\\b${PERSON}(?:['’]s)?\\s+(?:decision|answer(?:ed)?|request(?:ed)?|choice|chose|confirmed|decided|settled|asked for)\\b|` +
    `\\b(?:decided|answered|chosen|confirmed|settled|requested) by (?:the |a )?${PERSON}\\b`,
  'i'
)

// A repository location in an evidence cell: a path, or a file name with an extension. The
// change's own artifacts and the explore brief are where a default is written down, not what settled it.
const LOCATION = /(?:[\w@.-]+\/)+[\w@.[\]-]+|\b[\w-]+\.[a-z][a-z0-9]{0,4}\b/gi
const OWN = /^(?:openspec\/changes\/|\.claude\/|(?:proposal|design|tasks|decisions)\.md$)/i

function citesRepository(evidence) {
  return (String(evidence).match(LOCATION) || []).some(at => !OWN.test(at))
}

const RANKS = Object.freeze(['open', 'default', 'repository'])

function rankOf(row) {
  if (row.class !== AGENT_RESOLVED || !isText(row.resolution)) return 'open'
  if (/^\W*default\b/i.test(row.evidence) || !citesRepository(row.evidence)) return 'default'
  return 'repository'
}

/**
 * The choices of one ledger.
 *
 * @param {object} ledger  from `readLedger` or `parseLedger`
 * @returns {{unknown: string|null, byPerson: number,
 *   rows: Array<{id: string, question: string, resolution: string, rank: 'open'|'default'|'repository'}>}}
 */
export function choicesOf(ledger) {
  const l = ledger && typeof ledger === 'object' ? ledger : {}
  if (l.exists === false) return { unknown: `this change has no ${LEDGER_FILE}`, byPerson: 0, rows: [] }
  if (l.parseable === false) return { unknown: `${LEDGER_FILE} holds no table that can be read`, byPerson: 0, rows: [] }
  const all = (Array.isArray(l.rows) ? l.rows : []).filter(r => r && isText(r.question))
  const mine = all.filter(r => !(isText(r.resolution) && BY_A_PERSON.test(`${r.resolution} ${r.evidence}`)))
  const rows = mine.map(r => ({ id: r.id, question: r.question, resolution: r.resolution || '', rank: rankOf(r) }))
  rows.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))
  return { unknown: null, byPerson: all.length - mine.length, rows }
}

/** One line of a cell: control characters gone, spaces made one, cut at the bound with the cut marked. */
function plain(cell) {
  const line = String(cell).replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim()
  const cap = LIMITS.closeChoiceCellChars
  return line.length > cap ? `${line.slice(0, cap - 1).trimEnd()}…` : line
}

function rowLine({ id, question, resolution, rank }) {
  const what = `  ${plain(id)} `
  if (rank === 'open') return `${what}still open, nobody answered: ${plain(question)}`
  return `${what}${rank === 'default' ? 'by default' : 'from the repository'}: ${plain(question)} — ${plain(resolution)}`
}

/** The block the close prints. Always at least its headline: a silent one would read as "nothing was chosen". */
export function choiceLines(choices, path = LEDGER_FILE) {
  const { unknown, byPerson, rows } = choices
  if (unknown) return [`${CHOICES_HEADLINE} not known — ${unknown}`]
  const settled = byPerson ? ` (${byPerson} more settled by a person)` : ''
  if (!rows.length) return [`${CHOICES_HEADLINE} none in ${path}${settled}`]
  const shown = rows.slice(0, LIMITS.closeChoiceRows)
  const rest = rows.length - shown.length
  return [
    `${CHOICES_HEADLINE} ${rows.length} in ${path}${settled} — each can still be changed`,
    ...shown.map(rowLine),
    ...(rest > 0 ? [`  and ${rest} more in that file`] : [])
  ]
}

/** The block for one change, read from disk. A ledger that cannot be read says so and stops nothing. */
export function closeChoiceLines(root, change) {
  try {
    return choiceLines(choicesOf(readLedger(root, change)), `openspec/changes/${change}/${LEDGER_FILE}`)
  } catch (err) {
    return [`${CHOICES_HEADLINE} not known — ${LEDGER_FILE} could not be read (${(err && err.message) || String(err)})`]
  }
}
