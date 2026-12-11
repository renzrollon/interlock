// The briefing of the red proof: one agent runs each leading test file one
// time, through `interlock verify exec`, and reports what each run printed.
//
// The run program decides which files and which command each gets
// (`lib/run-red-proof.mjs`); this module only says it. The agent is told to run
// and report, never to judge: the exit code that decides a file's outcome is the
// one `verify exec` measured, and the agent's own code is never read for it.
//
// A schema of its own, because `VERIFY_RESULT_SCHEMA` reports per kind and
// several unit commands in one plan would be ambiguous there.

import { publishStageLine } from './stage.mjs'
import { quote } from './verify.mjs'

/** What the proof's agent reports: one entry per file it ran. */
export const RED_PROOF_RESULT_SCHEMA = {
  type: 'object',
  required: ['files'],
  properties: {
    files: {
      type: 'array',
      items: {
        type: 'object',
        required: ['path', 'exitCode'],
        properties: {
          path: { type: 'string' },
          exitCode: { type: 'integer' },
          names: { type: 'array', items: { type: 'string' } },
          passing: { type: 'integer' }
        }
      }
    },
    // The stage marker's failed write is reported here, as the stage line asks.
    note: { type: 'string' },
    detail: { type: 'string' }
  }
}

const asList = v => (Array.isArray(v) ? v : [])

// One line per file: the command verbatim inside `interlock verify exec`, the
// record path and the working directory quoted the way the verify briefing
// quotes its own. The line is the shell command and nothing else.
function execLine(cwd, recordPath, entry) {
  const where = typeof cwd === 'string' && cwd.trim() && cwd.trim() !== '.' ? ` --cwd ${quote(cwd.trim())}` : ''
  return `  interlock verify exec --kind unit --record ${quote(recordPath)}${where} --command ${quote(entry.command)}`
}

/**
 * @param {object} input
 * @param {string} input.change
 * @param {number} input.wave   the failing-test wave being proved
 * @param {number} input.index  the run's stage-marker write count
 * @param {string} input.cwd    the unit working directory, relative to the root
 * @param {string} input.recordPath  where `verify exec` records each run
 * @param {Array<{ path: string, command: string }>} input.commands
 * @returns {string}
 */
export function assembleRedProofPrompt({ change, wave, index, cwd, recordPath, commands }) {
  const entries = asList(commands).filter(c => c && typeof c.command === 'string' && typeof c.path === 'string')
  const lines = entries.map(entry => execLine(cwd, recordPath, entry)).join('\n')
  const files = entries.map(entry => `  - ${entry.path}`).join('\n')
  return (
    publishStageLine('fix-tests', change, index) +
    `\nProve the failing tests of wave ${wave} for change "${change}": run each test file below one time, ` +
    `before any of the change's implementation exists, and report what each run did.\n\n` +
    `The files:\n${files}\n\n` +
    `Run these lines, in order, each exactly as written, as one shell command:\n${lines}\n\n` +
    `Each line runs its command unchanged: the output and exit code are the command's own, and the run is ` +
    `measured and recorded for you.\n\n` +
    `Run each line one time. Do not edit, create or delete any file. A failing command is the expected ` +
    `result here: do not run it again and do not try to make it pass. Never weaken a test.\n\n` +
    `Report one entry per file with its path, its exitCode, the names of the tests that failed (names) and, ` +
    `when the runner printed a count, how many passed (passing). Report what each run did, not whether the ` +
    `run may continue: that verdict is not yours to render.`
  )
}
