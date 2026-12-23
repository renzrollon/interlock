// The commit briefing — the lean form.
//
// The Workflow driver appended an autonomy-ladder record under `--strict`. That
// belongs to the strict tail, which this change does not move (design D6), and
// the lean form never carried it. So this is the lean text alone, and the tail's
// own briefing gains the ladder line when `emit-strict-tail-from-cli` moves it.

import { publishStageLine } from './stage.mjs'

/**
 * @param {object} input
 * @param {string} input.change
 * @param {number} input.stageIndex  the run's monotonic marker write count
 * @param {string|null} [input.notesPath]  the compound-notes table the run appended to, when it did
 * @param {string|null} [input.evidencePath]  the run evidence record the run wrote, when it did
 * @returns {string}
 */
export function assembleCommitPrompt({ change, stageIndex, notesPath, evidencePath }) {
  return (
    `Commit change "${change}" as ONE feature-level commit.\n\n` +
    // The commit stage is the ONE stage guard-commit lets `git commit` through.
    // Publishing it first is what unblocks the commit below.
    publishStageLine('commit', change, stageIndex) +
    `Read the change artifacts and write a verb-phrase conventional-commit message with a short ` +
    `outcome summary. Stage only the files this run touched — never \`git add -A\`, never amend, ` +
    `never push. Report ok:true with the commit's own sha in \`sha\`: a commit with none is recorded as ` +
    `unknown. When git refuses the commit, report ok:false with git's own message in \`detail\`: ` +
    `never change a git setting, skip a hook or sign another way to get past it.` +
    (notesPath
      ? ` The run also touched \`${notesPath}\` (the compound-notes table its review appended to); ` +
        `it is one of the files this run touched.`
      : '') +
    (evidencePath ? ` Stage \`${evidencePath}\` too: the run wrote it as the record of the content it changed and of its final verdict.` : '')
  )
}
