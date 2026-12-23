// The briefing of the second look (`lib/run-second-look.mjs`): one agent runs each
// test file that timed out in the full run, one time, on its own.
//
// As in the red proof, the run program decides which files and which command each
// gets, the agent runs and reports, and the exit code that decides is the one
// `interlock verify exec` measured. The result schema is the red proof's.

import { publishStageLine } from './stage.mjs'
import { quote } from './verify.mjs'

const asList = v => (Array.isArray(v) ? v : [])

/**
 * @param {object} input
 * @param {string} input.change
 * @param {number} input.index       the run's stage-marker write count
 * @param {string} input.cwd         the unit working directory, relative to the root
 * @param {string} input.recordPath  where `verify exec` records each run
 * @param {Array<{ path: string, command: string }>} input.commands
 * @param {number|null} [input.timeoutMs]  the allowance for each run, the floor of the shell tool's own timeout
 * @returns {string}
 */
export function assembleSecondLookPrompt({ change, index, cwd, recordPath, commands, timeoutMs }) {
  const entries = asList(commands).filter(c => c && typeof c.command === 'string' && typeof c.path === 'string')
  const where = typeof cwd === 'string' && cwd.trim() && cwd.trim() !== '.' ? ` --cwd ${quote(cwd.trim())}` : ''
  const lines = entries
    .map(e => `  interlock verify exec --kind unit --record ${quote(recordPath)}${where} --command ${quote(e.command)}`)
    .join('\n')
  return (
    publishStageLine('fix-tests', change, index) +
    `\nThe final run of the unit suite for change "${change}" was red, and every failure it named was a timeout. ` +
    `Run each test file below on its own, one time, and report what each run did.\n\n` +
    `The files:\n${entries.map(e => `  - ${e.path}`).join('\n')}\n\n` +
    `Run these lines in order, each exactly as written, as one shell command, and start one only when the last has ended:\n${lines}\n\n` +
    (Number.isSafeInteger(timeoutMs) && timeoutMs > 0
      ? `Run each with your shell tool's timeout set to the larger of the tool's default and ${timeoutMs} ms, capped at the tool's own maximum.\n\n`
      : '') +
    `Each line runs its command as written, and the run is measured and recorded for you. Do not edit, create or ` +
    `delete any file, and never raise a test's own timeout. A failing command is an answer: do not run it again.\n\n` +
    `Report one entry per file with its path, its exitCode, the names of the tests that failed (names) and how many ` +
    `passed (passing). Give passing for every file, 0 when it ran none: a run can match no test and still exit 0. Report what each run did, not whether the run may continue: that verdict is not yours to render.`
  )
}
