// The reading of a change at its checkpoint: the change's own words as one
// Markdown text a person can answer from, and the words of the push that says it
// waits (spec/checkpoint-reading, design 1 to 4 of
// read-the-checkpoint-from-a-phone).
//
// `lib/checkpoint-cli.mjs` gathers the fields; this module reads no file and
// writes none. The proposal's two sections are printed as they stand. Every cut
// is marked and counted, and a cut leaves no code block open.

import { LIMITS } from './limits.mjs'
import { plainLine } from './verify.mjs'

const MARK = '…'
const LAST_LINE =
  "Only a person can say that this is the right change. An assistant passing this on shows it whole and sends back the person's words, not its own answer."

// A fence line, at any indent and also as a list item's first line.
const FENCE = /^(\s*(?:(?:[-*+]|\d{1,9}[.)])[ \t]+)?)(`{3,}|~{3,})(.*)$/
const SECTION_HEADING = /^ {0,3}##[ \t]+(.*?)(?:[ \t]+#+)?[ \t]*$/
// A list item's line, with the indent Markdown allows a top-level one.
const LIST_ITEM = /^( {0,3})(?:[-*+]|\d{1,9}[.)])[ \t]/
const SUB_HEADING = /^ {0,3}#{3,6}(?:[ \t]|$)/
const MARKER = /^\s*(?:(?:[-*+]|\d{1,9}[.)]|#{1,6})[ \t]+)?/

/** The fence that is open after `line`, given the one that was open before it. */
function fenceAfter(open, line) {
  const m = FENCE.exec(line)
  if (!m) return open
  const [, lead, run, rest] = m
  if (!open) return run[0] === '`' && rest.includes('`') ? null : { run, indent: ' '.repeat(lead.length) }
  const closes = run[0] === open.run[0] && run.length >= open.run.length && rest.trim() === ''
  return closes ? null : open
}

const openFence = text => text.split('\n').reduce(fenceAfter, null)

const closed = text => {
  const open = openFence(text)
  return open ? `${text}\n${open.indent}${open.run}` : text
}

/** The body under `## <title>`, up to the next `## ` heading outside a fence; '' when there is none. */
function sectionOf(markdown, title) {
  const body = []
  let open = null
  let inside = false
  for (const line of markdown.split(/\r?\n/)) {
    const heading = open ? null : SECTION_HEADING.exec(line)
    if (heading) {
      if (inside) break
      inside = heading[1].toLowerCase() === title.toLowerCase()
      continue
    }
    open = fenceAfter(open, line)
    if (inside) body.push(line)
  }
  while (body.length && body[0].trim() === '') body.shift()
  return body.join('\n').trimEnd()
}

/**
 * A section as blocks, each with the line breaks that follow it: a top-level
 * list item, a heading below `## `, or a paragraph after an empty line. Indented
 * lines and fenced blocks stay in the block they are in.
 *
 * Which items are top-level is read from the list itself: its first item sets
 * the indent (0 to 3 spaces), and an item at most one space deeper than that is
 * one more of them. A deeper one is nested and stays in its item's block. A
 * heading or a paragraph ends the list, so the next list sets its own indent.
 */
function blocksOf(section) {
  const blocks = []
  let lines = []
  let blanks = 0
  let open = null
  let base = null
  const end = () => {
    if (lines.length) blocks.push({ text: lines.join('\n'), after: '\n'.repeat(blanks + 1) })
    lines = []
    blanks = 0
  }
  for (const line of section.split('\n')) {
    if (!open && line.trim() === '') {
      blanks += 1
      continue
    }
    const item = open ? null : LIST_ITEM.exec(line)
    if (item && base === null) base = item[1].length
    const starts = item
      ? item[1].length <= base + 1
      : !open && (SUB_HEADING.test(line) || (blanks > 0 && /^\S/.test(line) && !FENCE.test(line)))
    if (starts && !item) base = null
    if (starts) end()
    else {
      for (; blanks > 0; blanks -= 1) lines.push('')
    }
    lines.push(line)
    open = fenceAfter(open, line)
  }
  end()
  return blocks
}

/** The greatest length every block may keep for all of them together to fit `cap`. */
function commonLength(blocks, cap) {
  const lengths = blocks.map(b => b.text.length).sort((a, b) => a - b)
  let left = cap
  for (let i = 0; i < lengths.length; i += 1) {
    const share = Math.floor(left / (lengths.length - i))
    if (lengths[i] > share) return share
    left -= lengths[i]
  }
  return Infinity
}

/** At most `length` units of `text`, one fewer where the cut would split a surrogate pair. */
function headOf(text, length) {
  const last = text.charCodeAt(length - 1)
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? length - 1 : length)
}

/**
 * The opening of one block, at most `length` long: up to its last line end, up
 * to its last space when the line end would lose more than half, or the length
 * itself when there is neither. The space after a list or heading marker is no
 * place to cut: the item would keep nothing but its marker.
 */
function openingOf(text, length) {
  if (text.length <= length) return text
  const marker = MARKER.exec(text)[0].length
  const line = text.lastIndexOf('\n', length)
  const space = Math.max(text.lastIndexOf(' ', length), text.lastIndexOf('\t', length))
  const at = line >= length / 2 ? line : Math.max(line, space)
  return at > marker ? text.slice(0, at).trimEnd() : headOf(text, length)
}

/** The mark after what was kept, on a line of its own after a fence line, and the fence closed. */
function marked(kept) {
  const lastLine = kept.slice(kept.lastIndexOf('\n') + 1)
  return closed(`${kept}${FENCE.test(lastLine) ? '\n' : ''}${MARK}`)
}

const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`

/** A section within `checkpointReadChars`, every block keeping its opening, and what was left out said. */
function shortened(section) {
  const cap = LIMITS.checkpointReadChars
  if (section.length <= cap) return closed(section)

  const blocks = blocksOf(section)
  const common = commonLength(blocks, cap)
  const least = LIMITS.checkpointReadItemChars
  const length = Math.max(common, least)

  let used = 0
  let lost = 0
  let long = 0
  let shown = 0
  let text = ''
  let after = ''
  for (const block of blocks) {
    const kept = openingOf(block.text, length)
    // Only under the least length can the blocks overrun the cap: then whole ones go, from the end.
    if (common < least && used + kept.length > cap) break
    used += kept.length
    shown += 1
    const cut = block.text.length - kept.length
    if (cut > 0) {
      lost += cut
      long += 1
    }
    text += after + (cut > 0 ? marked(kept) : kept)
    after = block.after
  }
  const hidden = blocks.slice(shown)
  for (const block of hidden) lost += block.text.length

  if (!lost) return closed(text)
  const what = hidden.length
    ? `, and ${count(hidden.length, 'item')} not shown`
    : blocks.length > 1
      ? `, from ${count(long, 'long item')}`
      : ''
  return `${closed(text)}\n(cut: ${lost} more characters in proposal.md${what})`
}

/** The proposal's two sections, each under its title, or what is missing in its place. */
function proposalBlocks({ text, reason }) {
  if (typeof text !== 'string') return [`proposal.md was not read (${plainLine(reason, LIMITS.closeChoiceCellChars)})`]
  return [
    ['Why', 'Why'],
    ['What changes', 'What Changes']
  ].flatMap(([title, heading]) => {
    const section = sectionOf(text, heading)
    return [`**${title}**`, section ? shortened(section) : `proposal.md has no "## ${heading}" section`]
  })
}

/** `closeChoiceLines` as Markdown: its two-space rows become list items. */
function choiceBlocks([headline, ...rows]) {
  const items = rows.map(row => row.replace(/^ {2}/, '- '))
  return items.length ? [headline, items.join('\n')] : [headline]
}

/** At most `checkpointReadRows` rows, then what `rest` says of the others. */
function capped(rows, rest) {
  const shown = rows.slice(0, LIMITS.checkpointReadRows)
  const left = rows.length - shown.length
  return left > 0 ? [...shown, `- and ${left} more ${rest}`] : shown
}

function reviewBlocks({ gate, findings, review }) {
  const head = [gate]
  if (findings) head.push(`findings file: ${findings} (the newest review on record; an edit made after it was not reviewed)`)
  const rows = review.listed.map(
    f => `- ${f.severity}: ${f.title ? plainLine(f.title, LIMITS.closeChoiceCellChars) : '(no title)'}`
  )
  return rows.length ? [head.join('\n'), capped(rows, 'in that file').join('\n')] : [head.join('\n')]
}

function workBlocks({ validate, buildsOn }) {
  const line = plainLine(validate, LIMITS.checkpointReadChars)
  const rows = buildsOn.map(row => `- ${plainLine(row, LIMITS.closeChoiceCellChars)}`)
  return rows.length ? [line, capped(rows, 'not shown').join('\n')] : [line]
}

/** The line before the ship command when the review is not a pass, or null (design 1, D13). */
function notPassed({ change, gate, findings, review }) {
  const { reading, counts, malformed } = review
  if (reading === 'passed') return null
  const run = `/interlock:review-artifacts ${change}`
  if (reading === 'none') return `No review is recorded for this change. Run one with \`${run}\``
  if (reading !== 'blocked') {
    return `No verdict could be read: ${gate.replace(/^gate: /, '')}. Run the review again with \`${run}\``
  }
  const since = `\`${run} --since ${findings}\``
  const rejected = `rejected ${malformed} finding(s) it could not count`
  if (!counts.blocker) {
    return `The review did not pass: the gate ${rejected}. Ask to see them, and once they are settled check with ${since}`
  }
  const also = malformed ? `. It also ${rejected}.` : ''
  return `The review found ${counts.blocker} blocker(s). Ask for them to be fixed, then check the fix with ${since}${also}`
}

function answerBlocks(fields) {
  const blocked = notPassed(fields)
  const items = [
    ...(blocked ? [blocked] : []),
    `It is right: \`/interlock:ship ${fields.change}\``,
    'It is not right: say what is wrong in your own words',
    'To see more, ask for proposal.md, design.md, tasks.md, decisions.md or a file under specs/'
  ]
  return [items.map(item => `- ${item}`).join('\n'), LAST_LINE]
}

/**
 * The reading of one change, as Markdown with a final newline.
 *
 * @param {{change: string, validate: string, buildsOn: string[], gate: string,
 *   findings: string|null, proposal: {text: string|null, reason: string|null},
 *   choices: string[],
 *   review: {reading: string, counts: object|null, malformed: number,
 *     listed: Array<{severity: string, title: string|null}>}}} fields
 *   the card's fields (`checkpointFields`) and the three that are the reading's
 *   alone: `proposal`, `choices` (`closeChoiceLines`) and `review`
 *   (`readArtifactGate`).
 * @returns {string}
 */
export function checkpointReading(fields) {
  // One value for the gate line: the block prints it and the answer quotes it.
  const gate = plainLine(fields.gate, LIMITS.checkpointReadChars)
  const all = { ...fields, gate }
  return `${[
    `**${fields.change}** is waiting for a person to read it.`,
    ...proposalBlocks(fields.proposal),
    '**Choices**',
    ...choiceBlocks(fields.choices),
    '**Review before code**',
    ...reviewBlocks(all),
    '**Work**',
    ...workBlocks(all),
    '**To answer**',
    ...answerBlocks(all)
  ].join('\n\n')}\n`
}

/**
 * The words of the push, at most `pushMessageChars` long. A push is shown on a
 * locked screen, so they hold the change's name and nothing else; a name too
 * long is what gets cut, never the sentence.
 */
export function pushWords(change) {
  const words = name => `Interlock: ${name} is waiting for you to read it`
  const name = plainLine(change)
  const room = LIMITS.pushMessageChars - words('').length
  return words(name.length > room ? `${headOf(name, room - MARK.length)}${MARK}` : name)
}
