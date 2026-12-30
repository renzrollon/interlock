#!/usr/bin/env node
// Runs this repository's test suite.
//
//   npm test                 the lean tier: every file but the full-only ones
//   npm run test:full        every test file
//   node scripts/test.mjs times [file...]   each file alone, slowest first
//
// `--jobs <n>` sets how many files run at a time, for any of the three. A quiet
// full run is `npm run test:full -- --jobs 4`.
//
// Lean is the quick gate that people, ship, settle and lane agents run. The full
// suite runs in CI on a push to main, which a release waits for, and on a branch
// when someone starts the CI workflow by hand (.github/workflows/ci.yml).
//
// The file list is always spelled out. `node --test` given no file runs
// everything it finds, fixtures included, and a glob collects nothing on Node 18
// and 20 and reports success, so an empty list is refused here.
//
// Around the one run it lists the `.claude` corpora before and after, and fails
// when the suite wrote into them (root-isolation.mjs).

import { execFileSync, spawn, spawnSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import os from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { CORPORA, difference, guardedRoots, snapshot } from './root-isolation.mjs'
import { FULL_ONLY, LEAN_BUDGET_SECONDS, LEAN_JOBS, PER_FILE_SECONDS, capsJobs, collectTests, fullOnlyFor, selectTier } from './test-tiers.mjs'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..')
const USAGE = 'usage: node scripts/test.mjs <lean|full> [--jobs <n>]\n       node scripts/test.mjs times [--jobs <n>] [file...]'

/**
 * The environment of a `node --test` started here. Inside another test run Node
 * sets NODE_TEST_CONTEXT, and a child that sees it skips its files and exits 0:
 * a green run of nothing.
 */
function childEnv() {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  return env
}

/** LEAN_JOBS, or fewer on a small machine: one core stays free, as in Node's own default. */
function leanJobs() {
  const cores = os.availableParallelism?.() ?? os.cpus().length
  return Math.max(1, Math.min(LEAN_JOBS, cores - 1))
}

/** Uncommitted paths, untracked ones included, and paths in commits ahead of origin/main. Throws when git cannot say. */
export function changedPaths(root) {
  const git = (...args) => {
    try {
      return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).split('\0').filter(Boolean)
    } catch (err) {
      throw new Error(String(err.stderr || err.message).trim().split('\n')[0])
    }
  }
  return [...new Set([
    ...git('diff', '--name-only', '-z', 'HEAD'),
    ...git('ls-files', '--others', '--exclude-standard', '-z'),
    ...git('diff', '--name-only', '-z', 'origin/main...HEAD')
  ])]
}

/** The corpora of every guarded checkout, or why they could not be listed. */
function listCorpora(root) {
  try {
    return { files: snapshot(guardedRoots(root)) }
  } catch (err) {
    return { reason: err.message }
  }
}

/**
 * Runs one tier under `root` and returns the exit code. The closing lines come
 * after Node's own summary, so the last thing printed says what did not run.
 */
export function runTier({ root = REPO, tier, jobs, fullOnly = FULL_ONLY, stdio = 'inherit', version = process.version, log = console.log }) {
  const all = collectTests(root)
  const { run, left } = selectTier(all, tier, fullOnly)
  if (!run.length) {
    log(`NO TEST FILES: the ${tier} tier found none under test/, so nothing was run`)
    return 1
  }

  const cap = jobs ?? (tier === 'lean' ? leanJobs() : undefined)
  const capped = cap === undefined || capsJobs(version)
  const args = ['--test', ...(cap !== undefined && capped ? [`--test-concurrency=${cap}`] : []), ...run]

  const before = listCorpora(root)
  const started = Date.now()
  const child = spawnSync(process.execPath, args, { cwd: root, stdio, env: childEnv() })
  const seconds = (Date.now() - started) / 1000
  const after = listCorpora(root)
  let code = child.status ?? 1

  if (child.error || child.signal) log(`TEST RUN DID NOT FINISH: ${child.error?.message ?? child.signal}`)
  if (!capped) log(`TEST JOBS NOT CAPPED: Node ${version} has no --test-concurrency, so it ran on its default`)

  const unread = before.reason ?? after.reason
  if (unread) log(`ROOT ISOLATION NOT CHECKED: ${unread}`)
  else {
    const touched = difference(before.files, after.files)
    if (touched.length) {
      log(
        `ROOT ISOLATION: files under ${CORPORA.join(', ')} changed while the suite ran. A test that spawned the binary ` +
          'against this repository rather than a temp root writes into the corpora the suite measures: pin `cwd` or pass ' +
          '`--root` at the spawn site. Another session at work in this checkout reads the same; then run it again.\n' +
          touched.map(line => `  ${line}`).join('\n')
      )
      code = code || 1
    }
  }

  if (tier === 'lean') {
    if (seconds > LEAN_BUDGET_SECONDS) log(`LEAN OVER BUDGET: ${Math.round(seconds)} s of ${LEAN_BUDGET_SECONDS}`)
    try {
      for (const { test, because } of fullOnlyFor(changedPaths(root), left)) {
        log(`FULL-ONLY TEST NOT RUN: ${test} (${because} changed). Run: node --test ${test}`)
      }
    } catch (err) {
      log(`CHANGED-FILE CHECK NOT RUN: ${err.message}`)
    }
  }
  const rest = left.length ? ` ${left.length} full-only files did not: npm run test:full, or CI once this is on main.` : ''
  log(`TEST TIER: ${tier}. ${run.length} of ${all.length} files ran in ${seconds.toFixed(1)} s.${rest}`)
  return code
}

/** Runs each file alone and prints its wall time, slowest first: how FULL_ONLY is cut. */
async function times({ files, jobs }) {
  const queue = files.length ? [...files] : collectTests(REPO)
  const rows = []
  const next = async () => {
    for (let file = queue.shift(); file; file = queue.shift()) {
      const started = Date.now()
      const code = await new Promise(done => {
        const child = spawn(process.execPath, ['--test', file], { cwd: REPO, stdio: 'ignore', env: childEnv() })
        child.on('error', () => done(1))
        child.on('close', status => done(status ?? 1))
      })
      rows.push({ file, code, seconds: (Date.now() - started) / 1000 })
    }
  }
  await Promise.all(Array.from({ length: jobs ?? leanJobs() }, next))
  for (const { file, code, seconds } of rows.sort((a, b) => b.seconds - a.seconds)) {
    const listed = FULL_ONLY.includes(file)
    const note = code ? 'FAILED' : seconds > PER_FILE_SECONDS === listed ? '' : listed ? 'under the line, listed as full-only' : 'over the line, runs in lean'
    console.log(`${seconds.toFixed(1).padStart(7)} s  ${listed ? 'full' : 'lean'}  ${file}${note ? `  (${note})` : ''}`)
  }
  return rows.some(r => r.code) ? 1 : 0
}

/** `{tier, jobs, files}`, or null for anything this does not know: a dropped argument would read as obeyed. */
export function parseArgs(argv) {
  const [tier, ...rest] = argv
  if (!['lean', 'full', 'times'].includes(tier)) return null
  const files = []
  let jobs
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--jobs') {
      if (!/^[1-9]\d*$/.test(rest[++i] ?? '')) return null
      jobs = Number(rest[i])
    } else if (tier === 'times' && !rest[i].startsWith('-')) files.push(rest[i])
    else return null
  }
  return { tier, jobs, files }
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const args = parseArgs(process.argv.slice(2))
  if (!args) {
    console.error(USAGE)
    process.exitCode = 2
  } else process.exitCode = args.tier === 'times' ? await times(args) : runTier(args)
}
