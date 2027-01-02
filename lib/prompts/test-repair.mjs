// The briefing of the repair round (`lib/run-test-repair.mjs`): after a red final
// check, one agent may correct the test files this run created, and nothing else.
//
// The briefing asks; it proves nothing. What the round changed is read from the
// tree when it is judged, and any path but the round's files refuses the repair.

import { publishStageLine } from './stage.mjs'

const entry = (first, second) => ({
  type: 'object',
  required: [first, second],
  properties: { [first]: { type: 'string' }, [second]: { type: 'string' } }
})

/** What the round's agent reports: each file it changed and why, and each test it left and why. */
export const TEST_REPAIR_RESULT_SCHEMA = {
  type: 'object',
  required: ['repaired', 'left'],
  properties: {
    repaired: { type: 'array', items: entry('path', 'why') },
    left: { type: 'array', items: entry('test', 'why') },
    // The stage marker's failed write is reported here, as the stage line asks.
    note: { type: 'string' },
    detail: { type: 'string' }
  }
}

const asList = v => (Array.isArray(v) ? v : [])
const oneLine = v => String(v).replace(/\s+/g, ' ').trim()

/**
 * @param {object} input
 * @param {string} input.change
 * @param {number} input.index       the run's stage-marker write count
 * @param {string[]} input.files     the round's files, from the repository's top
 * @param {string[]} input.failing   the failing tests of the red check, by name
 * @param {string} input.specsDir    where the change's delta specs are
 * @returns {string}
 */
export function assembleTestRepairPrompt({ change, index, files, failing, specsDir }) {
  const tests = asList(failing).map(oneLine).filter(Boolean)
  return (
    publishStageLine('fix-tests', change, index) +
    `\nTest repair for change "${change}".\n` +
    `The final run of the unit suite was red. This run created the test files below, and you may correct them, ` +
    `one time, before the run halts.\n\n` +
    `Your files, and no other:\n${asList(files).map(f => `  - ${f}`).join('\n')}\n\n` +
    `The failing tests of that run:\n` +
    (tests.length ? tests.map(t => `  - ${t}`).join('\n') : '  (it named none; run your files to see which fail)') +
    `\n\nThe change's delta specs, which hold the scenarios the tests pin: ${specsDir}\n\n` +
    `The rules:\n` +
    `1. Correct a test only where its expectation or its fixture contradicts the scenario it pins, by the smallest ` +
    `edit that keeps or strengthens what it asserts.\n` +
    `2. Remove no test, skip no test and empty no test.\n` +
    `3. Leave a test that is right as it is, and say why: where the code is wrong, that is the answer.\n` +
    `4. Edit no other file, and create and delete none, by any tool or shell command. Any other change refuses the ` +
    `whole repair.\n\n` +
    `Report \`repaired\`, one entry per file you changed with its path as listed above and why, and \`left\`, one ` +
    `entry per failing test you did not correct with why. Do not commit. The final check runs again after you: ` +
    `whether the run may continue is not yours to say.`
  )
}
