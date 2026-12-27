#!/usr/bin/env node
// A fixture `openspec` CLI, for the runs of the headless runner: it answers the two
// calls the runner makes, `--version` and `validate <change> --type change`, in the words and with
// the exit codes of OpenSpec 2.0.0. No test here reaches a registry, and a machine
// with no OpenSpec runs the same code as one that has it.
//
//   FAKE_OPENSPEC=invalid  `validate` refuses the change, as it does for a MODIFIED
//                          requirement that lost a living scenario
//   FAKE_OPENSPEC=broken   nothing runs, as under a Node older than OpenSpec's floor
//   FAKE_OPENSPEC=dies     `--version` answers and `validate` is killed by a signal

import { existsSync } from 'node:fs'

const [verb, change, ...type] = process.argv.slice(2)
const mode = process.env.FAKE_OPENSPEC

if (mode === 'broken') {
  process.stderr.write('fake-openspec: OpenSpec needs a newer Node.js\n')
  process.exit(1)
}
if (verb === '--version') {
  process.stdout.write('2.0.0\n')
} else if (verb === 'validate' && mode === 'dies') {
  process.kill(process.pid, 'SIGKILL')
} else if (verb === 'validate' && type.join(' ') === '--type change' && existsSync(`openspec/changes/${change}`)) {
  if (mode === 'invalid') {
    process.stdout.write(
      `Change '${change}' has issues\n` +
        '✗ [ERROR] flag/spec.md: MODIFIED requirement "The tool SHALL accept a verbose flag" omits a scenario of its living spec\n' +
        'Next steps:\n  - Copy every living scenario\n'
    )
    process.exit(1)
  }
  process.stdout.write(`Change '${change}' is valid\n`)
} else {
  process.stderr.write(`fake-openspec: unexpected call: ${process.argv.slice(2).join(' ')}\n`)
  process.exit(64)
}
