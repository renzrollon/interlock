// The `interlock agents-md` subcommand: `show`, `check`, `write` and `remove`
// (change `offer-a-workflow-block-for-agents-md`, specs
// `instruction-file/target` and `instruction-file/workflow-block`, design §2 and
// §8). It mirrors `lib/depends-cli.mjs`.
//
// The decisions are `lib/instruction-file.mjs`'s. This module reads the
// arguments, calls those functions with this CLI's version, prints what they
// returned through the entry file's `emit`, and sets the exit code. The entry
// file's own output and exit helpers come in as `io` (`emit`, `die`), so stdout
// and exit codes stay exactly the CLI's.
//
// Every verb prints one object with `--json` and the same lines without it, on
// standard output, and exits 1 when its result holds an error. A missing or
// unknown word prints one line naming the four verbs and exits 1, with no object.

import { BLOCK_TEXT, checkInstructionFile, removeInstructionFile, writeInstructionFile } from './instruction-file.mjs'
import { cliVersion } from './version.mjs'

const VERBS_LINE = 'agents-md needs a verb: show, check, write or remove'

/** Print one result: its object with `--json`, its lines without; exit 1 when it holds an error. */
function finish(io, json, result) {
  io.emit(json, result, result.lines.length ? `${result.lines.join('\n')}\n` : '')
  if (result.errors.length) process.exit(1)
}

/** `show`: the block as a write would put it, markers included. Reads no project file. */
function showResult(version) {
  return { root: null, target: null, reach: null, state: null, found: [], written: [], errors: [], version, lines: BLOCK_TEXT.split('\n') }
}

/** `interlock agents-md show|check|write|remove`. The root is `--root` or the working directory. */
export function agentsMdCommand(io, root, positional, flags, json) {
  const verb = positional[1]
  const version = cliVersion() ?? 'unknown'
  switch (verb) {
    case 'show':
      finish(io, json, showResult(version))
      return
    case 'check':
      finish(io, json, checkInstructionFile(root, { version }))
      return
    case 'write':
      finish(io, json, writeInstructionFile(root, { version }))
      return
    case 'remove':
      finish(io, json, removeInstructionFile(root, { version }))
      return
    default:
      io.die(VERBS_LINE)
  }
}
