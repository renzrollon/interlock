// Which test files the lean tier leaves out, and the pure decisions around it.
//
// `npm test` runs the lean tier: every test file except the ones listed here.
// `npm run test:full` runs every file. The list names what is LEFT OUT rather
// than what is run, so a new test file is lean until someone lists it: a test a
// ship run adds must run at that run's own gate.
//
// The rule for the list: a file that takes more than PER_FILE_SECONDS alone is
// full-only. `node scripts/test.mjs times` prints the time of each file.
//
// Repository tooling. `scripts/` is not in package.json `files`, so none of
// this ships. No I/O here beyond listing `test/`; the runner is `test.mjs`.

import { readdirSync } from 'node:fs'
import { basename, extname, join } from 'node:path'

/** What a lean run should stay under. Going over is said, never a failure. */
export const LEAN_BUDGET_SECONDS = 30

/** How many files a lean run has going at a time, so it does not take every core. */
export const LEAN_JOBS = 6

/** A file slower than this on its own belongs on the list below. */
export const PER_FILE_SECONDS = 5

export const FULL_ONLY = Object.freeze([
  'test/hooks.test.mjs',
  'test/spine/artifact-brief.test.mjs',
  'test/spine/batch-cli.test.mjs',
  'test/spine/cli.test.mjs',
  'test/spine/close-unstarted.test.mjs',
  'test/spine/depends-cli.test.mjs',
  'test/spine/doctor.test.mjs',
  'test/spine/evals-capture.test.mjs',
  'test/spine/evidence-cli.test.mjs',
  'test/spine/github-workflows.test.mjs',
  'test/spine/grade-root.test.mjs',
  'test/spine/headless-root.test.mjs',
  'test/spine/headless-run.test.mjs',
  'test/spine/host-adapters.test.mjs',
  'test/spine/intake-cli.test.mjs',
  'test/spine/merge-confidence.test.mjs',
  'test/spine/merge-delivery.test.mjs',
  'test/spine/open-decisions.test.mjs',
  'test/spine/openspec-cli.test.mjs',
  'test/spine/postinstall-smoke.test.mjs',
  'test/spine/probe-cli.test.mjs',
  'test/spine/prompt-integrity.test.mjs',
  'test/spine/relay-input.test.mjs',
  'test/spine/relay-provenance.test.mjs',
  'test/spine/report.test.mjs',
  'test/spine/review-policy-suggest-cli.test.mjs',
  'test/spine/run-criteria-cli.test.mjs',
  'test/spine/run-evidence.test.mjs',
  'test/spine/run-spec-session.test.mjs',
  'test/spine/run.test.mjs',
  'test/spine/settle-answer-cli.test.mjs',
  'test/spine/settle-cli.test.mjs',
  'test/spine/settle-description.test.mjs',
  'test/spine/settle-proof-brief.test.mjs',
  'test/spine/settle-proof-check.test.mjs',
  'test/spine/settle-proof-post.test.mjs',
  'test/spine/settle-proof-run.test.mjs',
  'test/spine/ship-graders.test.mjs',
  'test/spine/ship-outcome-eval.test.mjs',
  'test/spine/ship-replay-git.test.mjs',
  'test/spine/ship-replay.test.mjs',
  'test/spine/verify-probe.test.mjs',
  'test/workflows.test.mjs'
])

/** Directories whose files do not share a name with the full-only test that covers them. */
const COVERED_BY = Object.freeze([
  ['cli/', 'test/spine/cli.test.mjs'],
  ['hooks/', 'test/hooks.test.mjs'],
  ['workflows/', 'test/workflows.test.mjs'],
  ['.github/workflows/', 'test/spine/github-workflows.test.mjs']
])

/**
 * Every `*.test.mjs` under `<root>/test`, repo-relative with forward slashes,
 * sorted. `.test.ts` files belong to `claude plugin test` and never match.
 */
export function collectTests(root) {
  const found = []
  const walk = rel => {
    for (const entry of readdirSync(join(root, rel), { withFileTypes: true })) {
      const next = `${rel}/${entry.name}`
      if (entry.isDirectory()) walk(next)
      else if (entry.isFile() && entry.name.endsWith('.test.mjs')) found.push(next)
    }
  }
  walk('test')
  return found.sort()
}

/** The files a tier runs, and the full-only ones it leaves out. */
export function selectTier(files, tier, fullOnly = FULL_ONLY) {
  if (tier === 'full') return { run: [...files], left: [] }
  const listed = new Set(fullOnly)
  return { run: files.filter(f => !listed.has(f)), left: files.filter(f => listed.has(f)) }
}

/**
 * The full-only test files a set of changed paths would have needed, each with
 * the changed path that names it: the test file itself, a source file of the
 * same name (`lib/run.mjs` and `run.test.mjs`), or a directory in COVERED_BY.
 */
export function fullOnlyFor(changed, fullOnly = FULL_ONLY) {
  const out = []
  for (const test of fullOnly) {
    const name = basename(test, '.test.mjs')
    const because =
      changed.find(path => path === test) ??
      changed.find(path => !path.startsWith('test/') && ['.mjs', '.js'].includes(extname(path)) && basename(path, extname(path)) === name) ??
      changed.find(path => COVERED_BY.some(([dir, covers]) => covers === test && path.startsWith(dir)))
    if (because) out.push({ test, because })
  }
  return out
}

/** `--test-concurrency` arrived in Node 18.19.0, 20.10.0 and 21.0.0; an older Node refuses it. */
export function capsJobs(version) {
  const [major, minor] = version.replace(/^v/, '').split('.').map(Number)
  if (major === 18) return minor >= 19
  if (major === 20) return minor >= 10
  return major >= 21
}
