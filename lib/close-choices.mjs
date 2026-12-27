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
//   3. a question the repository answered: the evidence cites a file that is in it.
// Within a rank the ledger's own order stands. A row a person settled is not a
// choice made for them; those are counted and not listed. A row that says it is a
// default is one, whoever else it names.
//
// The same ledger says at run start what nobody has settled yet (`openDecisionLines`).
//
// Pure but for `closeChoiceLines`, which reads the ledger and asks the tree whether
// a cited file exists, and `openDecisionLines`, which reads the ledger. The bounds are `LIMITS.closeChoiceRows` and
// `LIMITS.closeChoiceCellChars`.

import { existsSync } from 'node:fs'
import { isAbsolute, join, relative } from 'node:path'
import { AGENT_RESOLVED, LEDGER_FILE, NEEDS_HUMAN, readLedger } from './ledger.mjs'
import { LIMITS } from './limits.mjs'
import { plainLine } from './verify.mjs'

export const CHOICES_HEADLINE = 'CHOICES MADE FOR YOU:'
const OPEN_HEADLINE = 'OPEN DECISIONS:'

const isText = v => typeof v === 'string' && v.trim() !== ''

// `human decision 2026-08-12`, `the owner answered 2026-11-23`, `decided by the user`: the ways a
// row cites a person. A standing instruction the agent worked under is not one.
const PERSON = '(?:human|owner|user|person)'
const BY =
  `\\b${PERSON}(?:['’]s)?\\s+(?:decision|answer(?:ed)?|request(?:ed)?|choice|chose|confirmed|decided|settled|asked for)\\b|` +
  `\\b(?:decided|answered|chosen|confirmed|settled|requested) by (?:the |a )?${PERSON}\\b`
const BY_A_PERSON = new RegExp(BY, 'i')
// A resolution is about the product, where "the user's choice" is something the product keeps. There a
// person's word counts only with its date beside it, in the same sentence.
const DATE = '\\b\\d{4}-\\d{2}-\\d{2}\\b'
const DATED_PERSON = new RegExp(`(?:${BY})[^.;|]{0,20}?${DATE}|${DATE}[^.;|]{0,20}?(?:${BY})`, 'i')

const SAYS_DEFAULT = /^\W*default\b/i

const settledByPerson = row =>
  isText(row.resolution) && !SAYS_DEFAULT.test(row.evidence) && (BY_A_PERSON.test(row.evidence) || DATED_PERSON.test(row.resolution))

// The change's own artifacts and the explore brief are where a default is written down, not what settled it.
const OWN = /^(?:openspec\/changes\/|\.claude\/|(?:proposal|design|tasks|decisions)\.md$)/i

// No path is longer than this, and holding a word to it keeps the trimming below cheap on any cell.
const LONGEST_PATH = 1024

// What a word is a location by when there is no tree to ask: a directory and a file with an extension, or a
// file name with a line. "i.e." and "Node.js" are neither.
const LOOKS_LIKE_A_FILE = path => /^(?:[\w@.()[\]-]+\/)+[\w@.[\]-]+\.\w+$/.test(path)

/** The words of an evidence cell that could be a path, each without its line and the brackets around it. */
function locationsOf(evidence) {
  const out = []
  for (const word of String(evidence).split(/[\s"'`|,;]+/)) {
    if (word.length > LONGEST_PATH || !/[./]/.test(word)) continue
    // A markdown link names its file twice; the target is the path.
    const link = word.indexOf('](')
    const bare = (link === -1 ? word : word.slice(link + 2)).replace(/[)>\]}:.]+$/, '')
    const path = bare.replace(/[:#]L?\d[\dL:-]*$/, '').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
    // With its own first bracket too, for a path that begins `(group)/` or `[id]`.
    for (const at of new Set([path, path.replace(/^[(<[{]+/, '').replace(/^(?:\.\/)+/, '')])) {
      if (at && !OWN.test(at)) out.push({ at, line: path !== bare })
    }
  }
  return out
}

function citesRepository(evidence, exists) {
  return locationsOf(evidence).some(({ at, line }) =>
    typeof exists === 'function' ? exists(at) : LOOKS_LIKE_A_FILE(at) || (line && /^[\w-]+(?:\.[\w-]+)*\.\w+$/.test(at))
  )
}

const RANKS = Object.freeze(['open', 'default', 'repository'])

function rankOf(row, exists) {
  if (row.class !== AGENT_RESOLVED || !isText(row.resolution)) return 'open'
  if (SAYS_DEFAULT.test(row.evidence) || !citesRepository(row.evidence, exists)) return 'default'
  return 'repository'
}

/**
 * The choices of one ledger.
 *
 * @param {object} ledger  from `readLedger` or `parseLedger`
 * @param {{exists?: (path: string) => boolean}} [options]  is this repository path in the tree
 * A row the audit refuses (`interlock ledger`) keeps its place and carries
 * `invalid`, so the close and the start's `OPEN DECISIONS:` speak of one row alike.
 *
 * @returns {{unknown: string|null, byPerson: number, invalidByPerson?: string[],
 *   rows: Array<{id: string, question: string, resolution: string, rank: 'open'|'default'|'repository', invalid?: true}>}}
 */
export function choicesOf(ledger, { exists } = {}) {
  const l = ledger && typeof ledger === 'object' ? ledger : {}
  if (l.exists === false) return { unknown: `this change has no ${LEDGER_FILE}`, byPerson: 0, rows: [] }
  if (l.parseable === false) return { unknown: `${LEDGER_FILE} holds no table that can be read`, byPerson: 0, rows: [] }
  const all = (Array.isArray(l.rows) ? l.rows : []).filter(r => r && isText(r.question))
  const mine = all.filter(r => !settledByPerson(r))
  const theirs = all.filter(r => settledByPerson(r) && r.valid === false).map(r => r.id)
  const rows = mine.map(r => ({
    id: r.id,
    question: r.question,
    resolution: r.resolution || '',
    rank: rankOf(r, exists),
    ...(r.valid === false ? { invalid: true } : {})
  }))
  rows.sort((a, b) => RANKS.indexOf(a.rank) - RANKS.indexOf(b.rank))
  return { unknown: null, byPerson: all.length - mine.length, ...(theirs.length ? { invalidByPerson: theirs } : {}), rows }
}

const plain = cell => plainLine(cell, LIMITS.closeChoiceCellChars)

/** What marks a row `interlock ledger` refuses, at the start of a run and at its close. */
const NOT_VALID = '(row not valid)'

function rowLine({ id, question, resolution, rank, invalid }) {
  const what = `  ${plain(id)} `
  const mark = invalid ? ` ${NOT_VALID}` : ''
  if (rank === 'open') return `${what}still open, nobody answered${mark}: ${plain(question)}`
  return `${what}${rank === 'default' ? 'by default' : 'from the repository'}${mark}: ${plain(question)} — ${plain(resolution)}`
}

/**
 * The block the close prints. Always at least its headline: a silent one would
 * read as "nothing was chosen". `everyDefault` lists every open row and every
 * default, whatever the cap: a headless run settled them with nobody there, and
 * this block is where they are first read.
 */
export function choiceLines(choices, path = LEDGER_FILE, { everyDefault = false } = {}) {
  const { unknown, byPerson, invalidByPerson = [], rows } = choices
  if (unknown) return [`${CHOICES_HEADLINE} not known — ${unknown}`]
  const theirs = invalidByPerson.length ? `, ${invalidByPerson.map(plain).join(' and ')} ${NOT_VALID}` : ''
  const settled = byPerson ? ` (${byPerson} more settled by a person${theirs})` : ''
  if (!rows.length) return [`${CHOICES_HEADLINE} none in ${path}${settled}`]
  // The rows are in rank order, so the ones past the cap that stay are one run of them.
  const shown = rows.filter((row, i) => i < LIMITS.closeChoiceRows || (everyDefault && row.rank !== 'repository'))
  const rest = rows.length - shown.length
  return [
    `${CHOICES_HEADLINE} ${rows.length} in ${path}${settled} — each can still be changed`,
    ...shown.map(rowLine),
    ...(rest > 0 ? [`  and ${rest} more in that file`] : [])
  ]
}

/** The block for one change, read from disk. A ledger that cannot be read says so and stops nothing. */
export function closeChoiceLines(root, change, options) {
  // Inside the root only: an absolute path elsewhere, or one that climbs out, is no file of this repository.
  const exists = path => {
    const at = isAbsolute(path) ? relative(root, path) : path
    return Boolean(at) && !isAbsolute(at) && !at.split(/[\\/]/).includes('..') && !OWN.test(at) && existsSync(join(root, at))
  }
  try {
    return choiceLines(choicesOf(readLedger(root, change), { exists }), `openspec/changes/${change}/${LEDGER_FILE}`, options)
  } catch (err) {
    return [`${CHOICES_HEADLINE} not known — ${LEDGER_FILE} could not be read (${(err && err.message) || String(err)})`]
  }
}

/**
 * The `OPEN DECISIONS:` banner of one change: one line, or none when no row is
 * open (spec: ship/run-program). A row is open when it is `needs_human` or
 * invalid, and is counted once when it is both. An invalid one is marked: a person
 * may have answered it, and the close then says so. A ledger that is missing or
 * cannot be read is `not known`, never none. Said, and it stops nothing.
 */
export function openDecisionLines(root, change) {
  const unknown = reason => [`${OPEN_HEADLINE} not known — ${reason}`]
  try {
    const ledger = readLedger(root, change)
    if (!ledger.exists) return unknown(`this change has no ${LEDGER_FILE}`)
    if (!ledger.parseable) return unknown(`${LEDGER_FILE} holds no table that can be read`)
    const open = ledger.rows.filter(r => !r.valid || r.class === NEEDS_HUMAN)
    if (!open.length) return []
    const ids = open.slice(0, LIMITS.closeChoiceRows).map(r => `${plain(r.id) || `line ${r.line}`}${r.valid ? '' : ` ${NOT_VALID}`}`)
    if (open.length > ids.length) ids.push(`and ${open.length - ids.length} more`)
    const audit = open.some(r => !r.valid) ? `; interlock ledger ${change} says what is not valid` : ''
    return [`${OPEN_HEADLINE} ${open.length} in openspec/changes/${change}/${LEDGER_FILE} — ${ids.join(', ')}${audit}`]
  } catch (err) {
    return unknown(`${LEDGER_FILE} could not be read (${(err && err.message) || String(err)})`)
  }
}
