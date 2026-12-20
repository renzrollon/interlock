// `interlock evidence check` (spec: review/pipeline-evidence; design section 4 of
// carry-run-evidence-to-the-merge).
//
//   interlock evidence check --base <ref> [--head <ref>] [--require] [--json]
//
// It places every path of the diff from the merge base to the head against the run evidence
// records the diff brings, and says how many read `verified`, `changed since` and `unrecorded`.
// It reads git objects and writes nothing. By default it reports and exits 0: a settle fix round
// or a hand edit after the run is true and common, and a check that failed on it would be red on
// most settled pull requests. `--require` exits 1 on any path not verified or on a check that
// could not run. It prints no verdict word and no score. What only the entry file has (its output
// and exit helpers, the ref checks) comes in as `io`, as for every `*-cli` module.

import { LIMITS } from './limits.mjs'
import { checkEvidence } from './run-evidence.mjs'

const stat = v => v ?? 'not run'

function format(result) {
  if (!result.checked) return `EVIDENCE NOT CHECKED: ${result.reason}\n`
  const { verified, changedSince, unrecorded } = result.counts
  const lines = [`Run evidence: ${verified} verified, ${changedSince} changed since, ${unrecorded} unrecorded.`]
  if (!result.runs.length) lines.push('No run evidence record was found for this diff.')
  for (const r of result.runs) lines.push(`  run ${r.runId} (change ${r.change}): unit ${stat(r.unit)}, end-to-end ${stat(r.e2e)}`)
  for (const u of result.unreadable) lines.push(`  unreadable record ${u.file}: ${u.reason}; it covers nothing`)
  lines.push(
    '"verified" means the content at the head is the content a record lists. It does not say a suite passed, that the merge base was verified, or that a run wrote the record.'
  )
  const shown = result.notVerified.slice(0, LIMITS.maxEvidencePaths)
  for (const p of shown) lines.push(`  ${p.path}  ${p.state}${p.runId ? ` (run ${p.runId})` : ''}`)
  if (result.notVerified.length > shown.length) lines.push(`  and ${result.notVerified.length - shown.length} more`)
  return `${lines.join('\n')}\n`
}

export function evidenceCommand(io, root, positional, flags, json) {
  if (positional[1] !== 'check') io.die(`unknown evidence subcommand: ${positional[1] ?? '(none)'}; the one is "check"`)
  const base = io.baseRefOf(root, flags)
  if (base === null) io.die('evidence check needs --base <ref>')
  let head = 'HEAD'
  if (flags.head !== undefined) {
    if (flags.head === true) io.die('--head needs a ref')
    head = String(flags.head)
    if (!io.commitOf(root, head)) io.die(`--head ${head}: cannot resolve it to a commit`)
  }
  const result = checkEvidence({ root, base, head, gitText: io.gitText })
  io.emit(json, result, format(result))
  const fails = !result.checked || result.notVerified.length > 0
  // Not process.exit: it cuts off a piped stdout that has not drained, and the reader of a failure
  // is the one that needs the whole JSON.
  if (flags.require === true && fails) process.exitCode = 1
}
