// What a `run` subcommand reads from a file a relay wrote.
//
// On the Workflow host a small model writes `--results` by copying JSON out of its
// prompt, and where a copy goes wrong is the pile of brackets at its end: of 162 such
// writes on record, 6 did not parse, and all 6 had lost or repeated two closing brackets
// and nothing else. The refusal was no help. The driver relays the call once more with the same
// prompt, and on 2026-12-28 the second copy lost the same two characters, so a run halted
// on work that was finished and whole.
//
// So that one fault is mended, and nothing wider. Only the envelope's own closers, the
// `]` of its list and its last `}`, may be missing: every result before them is then
// closed by its own bracket, so nothing in it can have been cut. A file cut anywhere
// else, a bare input, and any other fault are refused as before. A list that lacks a
// whole result is not seen here, nor was it when the copy closed its brackets: the
// subcommand compares the results with what it dispatched. A list that stops at its
// opening `[` is refused: it may have lost every result, and read as empty it would
// record finished tasks as failed. The driver writes no empty list of results.
//
// A mend is spoken: the run's banners carry it to the summary.

import { runIsOver } from './close-unstarted.mjs'
import { answeredInput, isAnswerEnvelope, writeManifest } from './run.mjs'

const CLOSER = Object.freeze({ '{': '}', '[': ']' })

/** What may be missing at the end: the envelope's brace, or that and its list's bracket. */
const OWN_CLOSERS = Object.freeze(['}', ']}'])

function envelopeFrom(text, fault) {
  try {
    const input = JSON.parse(text)
    return isAnswerEnvelope(input) ? { input, fault } : null
  } catch {
    return null
  }
}

/**
 * The `{ answers, value }` envelope in a text that does not parse, when the closing
 * brackets at its end are all that is wrong with it.
 *
 * @param {string} text
 * @returns {{ input: { answers: number, value: unknown }, fault: string } | null}
 */
export function mendEnvelope(text) {
  const source = text.trim()
  const open = []
  let inString = false
  for (let i = 0; i < source.length; i++) {
    const c = source[i]
    if (inString) {
      if (c === '\\') i += 1
      else if (c === '"') inString = false
    } else if (c === '"') {
      inString = true
    } else if (CLOSER[c]) {
      open.push(CLOSER[c])
    } else if (c === '}' || c === ']') {
      if (open.pop() !== c) return null
      if (open.length) continue
      const rest = source.slice(i + 1)
      return /^[\s\]}]+$/.test(rest) ? envelopeFrom(source.slice(0, i + 1), 'repeated its closing brackets') : null
    }
  }
  const lost = open.reverse().join('')
  // An end that closes nothing may be the middle of something: `1` of `12`. A `null`, which
  // stands for an agent that returned nothing, cannot be.
  if (inString || !OWN_CLOSERS.includes(lost) || !/(?:["\]}]|\bnull)$/.test(source)) return null
  return envelopeFrom(source + lost, `lost its closing \`${lost}\``)
}

/**
 * The payload of a driver's input file, or why it is refused: not JSON, or written for
 * another step (`answeredInput`). A mend is recorded on the manifest of a run that is
 * still open, after the step check, so a refused file changes nothing.
 *
 * @param {string} root
 * @param {object|null} manifest
 * @param {string} text
 * @param {{ what: string, from: string, close?: boolean }} given
 *   `what` is the flag as its usage spells it, `from` the value it was given
 * @returns {{ value: unknown } | { problem: string }}
 */
export function relayedInput(root, manifest, text, { what, from, close = false }) {
  const name = `${what.split(' ')[0]} ${from === '-' ? '(stdin)' : from}`
  let input
  let mended = null
  try {
    input = JSON.parse(text)
  } catch (err) {
    mended = mendEnvelope(text)
    if (!mended) return { problem: `${what} is not valid JSON: ${err.message}` }
    input = mended.input
  }
  const answered = answeredInput(manifest, input, { what: name, close })
  if (answered.problem || !mended || runIsOver(manifest)) return answered
  const banner =
    `RELAY COPY MENDED: ${name} (for step ${input.answers}) ${mended.fault}; ` +
    'everything in it is whole, so it was read and the run went on'
  const banners = Array.isArray(manifest.banners) ? manifest.banners : []
  if (!banners.includes(banner)) writeManifest(root, Object.assign(manifest, { banners: [...banners, banner] }))
  return answered
}
