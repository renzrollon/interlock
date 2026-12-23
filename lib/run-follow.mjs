// What `interlock run-log follow` decides on each read of a trajectory.
//
// The verb waits on one ship run and prints a line when the run halts or
// completes (make-the-run-surfaces-interactive design D8, D15, D19). Everything
// it decides lives here as a pure step, so a test calls it with a clock and a
// wait passed in and makes each decision without a real one; the CLI glue
// (`lib/run-follow-cli.mjs`) only reads the file, sleeps and prints.
//
// The terminal events are `run-halt` and `run-complete`, the same two
// `checkRunLog` (`lib/run-log.mjs`) treats as a run's end. There is no quiet
// line: the trajectory records the CLI's steps, not every tool call, so a wave of
// implementers leaves it silent for longer than any quiet threshold in an
// ordinary run. The one clock decision is the give-up: a trajectory last written
// longer ago than the bound the caller passes, with no terminal event, is a run
// with no recorded end. The bound is passed in; this module holds no number.
//
// Node-free and import-free, like the other modules the panes share. Pure:
// records in, a decision out.

/** One line of text from any value; whitespace collapsed. */
function oneLine(value) {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : ''
}

/** The first non-empty string `key` among the records, last to first. */
function recorded(records, key, terminal) {
  if (terminal && oneLine(terminal[key])) return oneLine(terminal[key])
  for (let i = records.length - 1; i >= 0; i--) {
    const value = oneLine(records[i] && records[i][key])
    if (value) return value
  }
  return ''
}

/** How many lines the reader set aside: a count, or the reader's own list. */
function skippedCount(skipped) {
  if (Array.isArray(skipped)) return skipped.length
  return Number.isFinite(skipped) && skipped > 0 ? Math.floor(skipped) : 0
}

/**
 * What the reader set aside, as one sentence: unparseable lines, and lines
 * another release wrote under a schema this CLI does not read (a degradation
 * is spoken, never dropped). Empty when it set nothing aside.
 */
function skippedSentence(count, foreign = 0) {
  const parts = []
  if (count > 0) parts.push(count === 1 ? '1 unparseable line was skipped' : `${count} unparseable lines were skipped`)
  if (foreign > 0) {
    parts.push(
      foreign === 1
        ? '1 foreign-schema line, written by another release, was set aside'
        : `${foreign} foreign-schema lines, written by another release, were set aside`
    )
  }
  return parts.length ? ` ${parts.join('; ')}.` : ''
}

/** How the close's headline names each `commitProblem` of a `run-complete` event. */
const COMMIT_WORDS = Object.freeze({ __proto__: null, refused: 'NOT COMMITTED', unknown: 'COMMIT UNKNOWN' })

/** A reason as the end of a sentence: one closing period, never two. */
function sentenceEnd(text) {
  return /[.!?]$/.test(text) ? text : `${text}.`
}

/**
 * The terminal event that ends the run: the last `run-halt` or `run-complete`
 * after the last `run-start`. A halted run is picked up by a new `/interlock:ship`
 * run under a new run id and a new trajectory, so one file normally holds one
 * start and one end; should a file hold more (a halted manifest stepped again),
 * the newest end is the run's end, never the first one ever written.
 */
function terminalOf(events) {
  let start = -1
  for (let i = events.length - 1; i >= 0; i--) {
    if (events[i].type === 'run-start') {
      start = i
      break
    }
  }
  for (let i = events.length - 1; i > start; i--) {
    if (events[i].type === 'run-halt' || events[i].type === 'run-complete') return events[i]
  }
  return null
}

/** The time of the last event the trajectory holds, as the record wrote it; else the file's mtime. */
function lastEventTime(records, lastWriteMs) {
  for (let i = records.length - 1; i >= 0; i--) {
    const ts = records[i] && records[i].ts
    if (typeof ts === 'string' && ts.trim()) return ts.trim()
  }
  if (Number.isFinite(lastWriteMs)) return new Date(lastWriteMs).toISOString()
  return 'an unrecorded time'
}

/**
 * One read of the followed trajectory.
 *
 * Returns `{ done: false, exit: null, line: null }` for a run at work, which is
 * nothing to print. Otherwise `done` is true and `exit` is the verb's exit code:
 * 0 after a halt line or a complete line (the verb reports and gates nothing,
 * design D19), 1 after the give-up line. A complete line says when the commit the
 * run owed is not on record. A halt line ends by saying it is a
 * record and asks for no relaunch, because a session's monitor may hand the line
 * to a model.
 *
 * @param {Array<object>} records  the trajectory's parsed events, in file order
 * @param {{ skipped?: number|Array<unknown>, foreign?: number|Array<unknown>,
 *           lastWriteMs?: number|null,
 *           nowMs?: number, maxAgeMs?: number }} [clock]
 * @returns {{ done: boolean, exit: number|null, line: string|null }}
 */
export function followStep(records, { skipped = 0, foreign = 0, lastWriteMs = null, nowMs, maxAgeMs } = {}) {
  const events = Array.isArray(records) ? records.filter(r => r && typeof r === 'object') : []
  const terminal = terminalOf(events)
  const count = skippedCount(skipped)
  const foreignCount = skippedCount(foreign)
  const run = recorded(events, 'runId', terminal) || 'unknown run'
  const change = recorded(events, 'change', terminal) || 'change not recorded'

  if (terminal && terminal.type === 'run-halt') {
    const reason = oneLine(terminal.reason) || 'no reason recorded'
    return {
      done: true,
      exit: 0,
      line:
        `Run ${run} (${change}) halted: ${sentenceEnd(reason)}${skippedSentence(count, foreignCount)} ` +
        'This line is a record of the halt; it asks for no relaunch.'
    }
  }
  if (terminal) {
    // Finished, and the commit it owed is not on record: the summary's own words,
    // and exit 0 as after a halt, because this verb reports and gates nothing.
    const word = COMMIT_WORDS[terminal.commitProblem]
    const commit = word ? `, ${word}: ${sentenceEnd(oneLine(terminal.commitProblemReason) || 'no reason recorded')}` : '.'
    return {
      done: true,
      exit: 0,
      line: `Run ${run} (${change}) complete${commit}${skippedSentence(count, foreignCount)}`
    }
  }

  const stale =
    Number.isFinite(lastWriteMs) &&
    Number.isFinite(nowMs) &&
    Number.isFinite(maxAgeMs) &&
    nowMs - lastWriteMs > maxAgeMs
  if (stale) {
    return {
      done: true,
      exit: 1,
      line:
        `Stopped following run ${run} (${change}): its last event was at ${lastEventTime(events, lastWriteMs)} ` +
        `and the trajectory records no end, so the run may have crashed.${skippedSentence(count, foreignCount)}`
    }
  }
  return { done: false, exit: null, line: null }
}
