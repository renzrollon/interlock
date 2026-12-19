// The CLI is the only path from the dynamic-workflow runtime into lib/: that
// runtime cannot import a module, so a policy that is not reachable as a
// subcommand is a policy the model will improvise. Everything in lib/ is
// already covered at module level; what is NOT covered by those tests is the
// wiring — a mistyped flag name, a `process.exit` that never fires, a `--json`
// that emits something unparseable. So these tests execute the real binary in a
// child process and assert on stdout, stderr and the exit status.
//
// Exit status is the load-bearing assertion. The workflow branches on it, so a
// gate that prints "HALT" and exits 0 is worse than one that crashes.

import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, chmodSync, rmSync, existsSync, realpathSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { LIMITS, MERGE_BANDS, SPAWN_ROUTING, REVIEW_DEPTH, EFFORT } from '../../lib/limits.mjs'
import { resolveRouting } from '../../lib/routing.mjs'
// A namespace import, so a missing session-advice export is reported by the
// suggest pins by name instead of failing the whole file at link time.
import * as limitsModule from '../../lib/limits.mjs'
import { changedRanges } from '../../lib/review-scope.mjs'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'interlock')

let dir

/**
 * Run the real binary. Never throws on a non-zero exit — that is the assertion.
 *
 * `cwd` is pinned to the per-test temp dir on purpose. The CLI's `--root`
 * defaults to `.`, so a subcommand invoked without an explicit `--root` — and
 * plenty here are, because the flag is not what they are testing — resolves its
 * root from the child's cwd. Left unpinned that is the repository itself, and
 * every `wave-state create` in this file appends to the developer's live
 * `.claude/ship/runs/`. The suite would then be writing into the corpus that
 * `interlock report` reads, which is both a measurement defect and a way for a
 * test to pass on accumulated state it never wrote.
 */
function run(args, opts = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], {
    cwd: opts.cwd === undefined ? dir : opts.cwd,
    encoding: 'utf8',
    input: opts.input === undefined ? '' : opts.input,
    // Push configuration is environment-only (design D2), so the tests that
    // exercise it set it here. An `env` of `{INTERLOCK_NTFY_TOPIC: ''}` is how
    // a test asserts the UNSET path regardless of what the developer running
    // the suite happens to have exported.
    env: opts.env ? { ...process.env, ...opts.env } : process.env
  })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

/** Run and parse --json, asserting the exit code first so a failure reads well. */
function runJson(args, expectedCode = 0) {
  const r = run([...args, '--json'])
  assert.equal(r.code, expectedCode, `expected exit ${expectedCode}, got ${r.code}: ${r.stderr}`)
  let parsed
  assert.doesNotThrow(() => {
    parsed = JSON.parse(r.stdout)
  }, `--json did not emit parseable JSON for: ${args.join(' ')}\n${r.stdout}`)
  return parsed
}

function file(name, contents) {
  const p = join(dir, name)
  mkdirSync(dirname(p), { recursive: true })
  writeFileSync(p, typeof contents === 'string' ? contents : JSON.stringify(contents))
  return p
}

/**
 * A task result claiming success. `record-batch` rejects the report of a task
 * that claims ok:true without a valid handoff, so the packet is part of the
 * fixture, not an optional extra.
 */
const okTask = id => ({
  id,
  ok: true,
  handoff: {
    schema: 'interlock.wave-handoff/1',
    taskId: id,
    status: 'ok',
    summary: `did ${id}`,
    evidence: [`src/${id}.ts:1-10`],
    next: `the next wave can build on ${id}`,
    blocker: null
  }
})

// --- fixtures -------------------------------------------------------------

const FINDINGS = [
  { dimension: 'typescript', severity: 'blocker', title: 'unchecked null deref', file: 'src/a.ts' },
  { dimension: 'typescript', severity: 'warning', title: 'missing return type', file: 'src/a.ts' },
  { dimension: 'qa', severity: 'suggestion', title: 'add an empty-case test', file: 'src/b.ts' }
]

const CLEAN_FINDINGS = [
  { dimension: 'qa', severity: 'suggestion', title: 'add an empty-case test', file: 'src/b.ts' }
]

// Two implementation tasks per group on purpose: a group holding one task is
// folded onto the wave before it, so a one-task group 2 would leave this
// fixture with a single implementation wave and no inter-wave boundary for the
// wave-state tests below to walk across.
const CLASSIFIED = {
  tasks: [
    { id: '1.1', group: 1, description: 'sessions table', tier: 3, model: 'opus', isTestTask: false },
    { id: '1.2', group: 1, description: 'login route', tier: 2, model: 'sonnet', isTestTask: false },
    { id: '2.1', group: 2, description: 'middleware', tier: 3, model: 'sonnet', isTestTask: false },
    { id: '2.2', group: 2, description: 'logout route', tier: 2, model: 'sonnet', isTestTask: false },
    { id: '3.1', group: 3, description: 'session tests', tier: 2, model: 'sonnet', isTestTask: true }
  ]
}

const PROFILE = {
  version: 1,
  unit: { command: 'npm test', timeout_ms: 120000 },
  coverage: { enabled: false },
  e2e: { enabled: false }
}

let paths

before(() => {
  dir = mkdtempSync(join(tmpdir(), 'interlock-cli-'))

  paths = {
    findings: file('findings.json', FINDINGS),
    cleanFindings: file('clean-findings.json', CLEAN_FINDINGS),
    // The not-real verdicts cite evidence: a refutation without one does not
    // dismiss, and these fixtures exist to exercise resolution, not that gate.
    verdicts: file('verdicts.json', [
      { findingTitle: 'unchecked null deref', isReal: true, refinedSeverity: 'blocker', qualityScore: 9 },
      { findingTitle: 'unchecked null deref', isReal: true, qualityScore: 8 },
      { findingTitle: 'missing return type', isReal: false, qualityScore: 3, evidence: 'src/a.ts:12' },
      { findingTitle: 'add an empty-case test', isReal: false, qualityScore: 2, evidence: 'src/b.ts:5' }
    ]),
    classified: file('classified.json', CLASSIFIED),
    profile: file('profile.json', PROFILE),
    redTypecheck: file('results-red-tc.json', [
      { kind: 'typecheck', exitCode: 2 },
      { kind: 'unit', exitCode: 0, total: 10, passed: 10, failed: 0 }
    ]),
    greenResults: file('results-green.json', [
      { kind: 'typecheck', exitCode: 0 },
      { kind: 'unit', exitCode: 0, total: 10, passed: 10, failed: 0 }
    ]),
    redUnit: file('results-red-unit.json', [
      {
        kind: 'unit',
        exitCode: 1,
        total: 10,
        passed: 8,
        failed: 2,
        failures: [
          'AssertionError: expected 1 to equal 2 at src/a.test.ts:12:3',
          'AssertionError: expected 1 to equal 2 at src/b.test.ts:44:1'
        ]
      }
    ]),
    unitResult: file('unit-result.json', {
      exitCode: 1,
      total: 10,
      passed: 8,
      failed: 2,
      failures: ['AssertionError: expected 1 to equal 2 at src/a.test.ts:12:3']
    }),
    failures: file('failures.json', [
      'AssertionError: expected 1 to equal 2 at src/a.test.ts:12:3',
      'AssertionError: expected 1 to equal 2 at src/b.test.ts:44:1',
      'TypeError: x is not a function at src/c.ts:9:1'
    ])
  }

  // A repo root with one OpenSpec change, for risk / ledger / metrics.
  const change = join(dir, 'repo', 'openspec', 'changes', 'add-auth')
  mkdirSync(join(change, 'specs', 'auth'), { recursive: true })
  writeFileSync(
    join(change, 'proposal.md'),
    '# Add user authentication\n\nSession tokens and a login endpoint, plus a database migration.\n'
  )
  writeFileSync(join(change, 'design.md'), '# Design\nOpaque session token in the cookie.\n')
  writeFileSync(join(change, 'tasks.md'), '- [ ] 1.1 sessions table\n- [ ] 1.2 login route\n')
  writeFileSync(join(change, 'specs', 'auth', 'spec.md'), '## ADDED Requirements\n')
  paths.root = join(dir, 'repo')
  paths.change = change
})

after(() => {
  rmSync(dir, { recursive: true, force: true })
})

// --- usage, help, unknown commands ---------------------------------------

test('--help and -h print the full USAGE and exit 0', () => {
  for (const args of [['--help'], ['-h']]) {
    const r = run(args)
    assert.equal(r.code, 0, `exit for "${args.join(' ')}"`)
    assert.match(r.stdout, /^interlock — deterministic decisions/)
    assert.match(r.stdout, /Exit codes:/)
  }
})

// spec: cli/arguments "Bare interlock SHALL print a grouped index"
test('a bare invocation and `help` print the index, not the full usage', () => {
  for (const args of [[], ['help']]) {
    const r = run(args)
    assert.equal(r.code, 0, `exit for "${args.join(' ')}"`)
    assert.match(r.stdout, /^interlock — deterministic decisions/)
    assert.match(r.stdout, /interlock help <command>/)
    assert.match(r.stdout, /interlock --help --all/)
    assert.doesNotMatch(r.stdout, /Exit codes:/)
    assert.equal(r.stdout, run([]).stdout)
  }
})

test('the index is at most 30 lines and names every top-level command in USAGE', () => {
  const index = run([]).stdout
  assert.ok(index.trimEnd().split('\n').length <= 30, 'the index must stay within 30 lines')
  const usage = run(['--help']).stdout
  const commands = [...new Set([...usage.matchAll(/^ {2}interlock ([a-z][a-z0-9-]*)/gm)].map(m => m[1]))]
  assert.ok(commands.length >= 30, `expected to parse the synopsis, found ${commands.length}`)
  const listed = new Set(index.split(/\s+/))
  for (const c of commands) assert.ok(listed.has(c), `the index must name "${c}"`)
})

// change record-the-tier-and-lane-a-change-would-take, task 1.7 (red until 3.1): the verb is in the index.
test('intake verb — the help index names intake, and its usage names both forms', () => {
  const index = run([]).stdout
  assert.ok(new Set(index.split(/\s+/)).has('intake'), 'the index must name "intake"')
  const usage = run(['--help']).stdout
  assert.match(usage, /^ {2}interlock intake <change>/m)
  assert.match(usage, /interlock intake record --point/)
})

test('`help <command>` prints exactly what `<command> --help` prints', () => {
  for (const name of ['doctor', 'validate', 'settle', 'run']) {
    const viaHelp = run(['help', name])
    const viaFlag = run([name, '--help'])
    assert.equal(viaHelp.code, 0, name)
    assert.equal(viaHelp.stdout, viaFlag.stdout, name)
    assert.equal(viaHelp.stderr, '', name)
  }
})

test('`help <command>` prints the command\'s own flag sections, and a prose-only section stays in --help --all', () => {
  const report = run(['help', 'report'])
  assert.equal(report.code, 0)
  for (const flag of ['--since', '--change', '--max-runs', '--html']) assert.match(report.stdout, new RegExp(`^  ${flag}`, 'm'), flag)
  assert.match(report.stdout, /^report:$/m)
  const mc = run(['help', 'merge-confidence'])
  assert.match(mc.stdout, /^merge-confidence:$/m, 'the section its synopsis points to ("see merge-confidence: below") follows it')
  for (const flag of ['--run', '--require-merge', '--markdown', '--label-names']) assert.match(mc.stdout, new RegExp(`^  ${flag}`, 'm'), flag)
  assert.doesNotMatch(mc.stdout, /^report:$/m, 'no other command\'s section')
  assert.doesNotMatch(mc.stdout, /Exit codes:/)
  const verify = run(['help', 'verify']).stdout
  for (const header of ['verify plan:', 'verify judge:', 'verify coverage:']) assert.ok(verify.includes(`\n${header}`), header)
  const doctor = run(['help', 'doctor']).stdout
  assert.doesNotMatch(doctor, /^doctor:$/m, 'doctor\'s section is prose and names no flag')
  for (const out of [report.stdout, mc.stdout, doctor]) assert.match(out, /interlock --help --all\n$/)
})

test('`--all` prints the full usage only when no subcommand leads', () => {
  const full = run(['--help']).stdout
  for (const args of [['help', '--all'], ['--help', '--all'], ['-h', '--all']]) {
    const r = run(args)
    assert.equal(r.code, 0, args.join(' '))
    assert.equal(r.stdout, full, args.join(' '))
  }
  const sub = run(['review-policy', 'suggest', '--all', '--help'])
  assert.equal(sub.code, 0)
  assert.equal(sub.stdout, run(['review-policy', '--help']).stdout)
  assert.doesNotMatch(sub.stdout, /Exit codes:/)
})

// spec: cli/arguments "An unknown subcommand SHALL name the closest command"
test('an unknown command keeps its first line, names the closest command and never prints the full usage', () => {
  for (const [args, closest] of [[['valdiate'], 'validate'], [['help', 'valdiate'], 'validate'], [['xyzzy-plugh'], null]]) {
    const r = run(args)
    const label = args.join(' ')
    assert.equal(r.code, 1, label)
    assert.equal(r.stdout, '', label)
    assert.ok(r.stderr.startsWith('Unknown command: '), label)
    assert.match(r.stderr, /interlock help/, label)
    assert.doesNotMatch(r.stderr, /Exit codes:/, label)
    if (closest) assert.match(r.stderr, new RegExp(`Did you mean: interlock ${closest}\\?`), label)
    else assert.doesNotMatch(r.stderr, /Did you mean/, label)
  }
})

test('a line with flags and no command names the flag, never "undefined"', () => {
  for (const [args, want] of [
    [['--verbose'], /^No command given, and no command takes --verbose\.$/m],
    [['--verbose', 'doctor'], /read "doctor" as its value, and doctor takes no --verbose\.\nWithout the flag: interlock doctor$/m],
    [['--strict', 'run'], /read "run" as its value\.\nPut the flag after the command: interlock run --strict$/m],
    [['--json'], /--json is a flag\. Put it after a command: interlock <command> --json$/m],
    [['--root', '.'], /interlock <command> --root \.$/m],
    [[''], /^No command given\.$/m]
  ]) {
    const r = run(args)
    const label = args.join(' ')
    assert.equal(r.code, 1, label)
    assert.equal(r.stdout, '', label)
    assert.match(r.stderr, want, label)
    assert.match(r.stderr, /Run `interlock help` to list the commands\.\n$/, label)
    assert.doesNotMatch(r.stderr, /undefined|Unknown command/, label)
  }
})

test('USAGE documents every subcommand this file exercises', () => {
  const { stdout } = run(['--help'])
  for (const name of [
    'interlock limits',
    'interlock remediate',
    'interlock review',
    'interlock risk',
    'interlock ledger',
    'interlock verify plan',
    'interlock verify judge',
    'interlock verify unit',
    'interlock verify cluster',
    'interlock verify repair',
    'interlock wave-state create',
    'interlock wave-state next',
    'interlock wave-state record-batch',
    'interlock wave-state record-verify',
    'interlock wave-state replan',
    'interlock tasks tick',
    'interlock tasks coverage',
    'interlock merge-confidence',
    'interlock verify baseline',
    'interlock verify coverage',
    'interlock domain-context',
    'interlock spec-audit'
  ]) {
    assert.ok(stdout.includes(name), `USAGE is missing "${name}"`)
  }
})

test('an unknown command names itself and exits non-zero', () => {
  const r = run(['definitely-not-a-command'])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /Unknown command: definitely-not-a-command/)
  assert.doesNotMatch(r.stderr, /at .*\n\s+at /) // not a stack trace
})

test('an unknown subcommand names the ones that exist', () => {
  const verify = run(['verify', 'wat'])
  assert.notEqual(verify.code, 0)
  assert.match(verify.stderr, /unknown verify subcommand: wat/)
  assert.match(verify.stderr, /plan\|judge\|unit\|spill\|cluster\|repair/)

  const wave = run(['wave-state', 'wat'])
  assert.notEqual(wave.code, 0)
  assert.match(wave.stderr, /unknown wave-state subcommand: wat/)
  assert.match(wave.stderr, /create\|next\|record-batch/)
})

test('a missing required flag is an actionable message, not a stack trace', () => {
  for (const args of [
    ['remediate'],
    ['review', '--findings', paths.findings],
    ['verify', 'judge', '--results', paths.greenResults],
    ['wave-state', 'next']
  ]) {
    const r = run(args)
    assert.notEqual(r.code, 0, `"${args.join(' ')}" should fail`)
    assert.match(r.stderr, /^interlock: --[a-z-]+ .*is required/m, `message for "${args.join(' ')}"`)
    assert.doesNotMatch(r.stderr, /\n\s+at /) // no stack frames
  }
})

test('only one input per invocation may be read from stdin', () => {
  const r = run(['review', '--findings', '-', '--verdicts', '-'], { input: '[]' })
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /only one input per invocation may be "-"/)
})

// --- limits ---------------------------------------------------------------

test('limits prints the caps and emits them as JSON', () => {
  const text = run(['limits'])
  assert.equal(text.code, 0)
  assert.match(text.stdout, /remediation rounds/)
  assert.match(text.stdout, /runtime ceilings: 16 concurrent/)

  const out = runJson(['limits'])
  assert.equal(out.limits.remediationRounds, 2)
  assert.equal(out.limits.maxParallel, 8)
  assert.equal(out.runtime.maxConcurrentAgents, 16)
  // The lane-cap table and the solo envelope are their own top-level groups, not
  // entries of the iteration-count limits — the JSON surface the spec requires.
  assert.deepEqual(out.laneCaps.byTier, { 1: 8, 2: 8, 3: 6, 4: 4, 5: 8 })
  assert.equal(out.laneCaps.cohesionMaxTier, 3)
  assert.equal(out.solo.maxTasks, 20)
  assert.equal(out.limits.maxTasksPerAgent, undefined, 'the scalar lane cap is gone, not aliased')
})

// --- waves --mode ---------------------------------------------------------

test('waves --mode solo plans one lane, and both modes together are rejected', () => {
  const solo = runJson(['waves', '--classified', paths.classified, '--mode', 'solo'])
  assert.equal(solo.mode, 'solo')
  assert.equal(solo.modeSource, 'flag')
  assert.equal(solo.laneCount, 1, 'a solo plan is one lane holding the whole change')

  const both = run(['waves', '--classified', paths.classified, '--mode', 'solo', '--mode', 'waves'])
  assert.equal(both.code, 1, both.stdout)
  assert.match(both.stderr, /contradictory mode overrides \(solo and waves\)/)
})

// --- remediate ------------------------------------------------------------

test('remediate plans a fix round and exits 0', () => {
  const plan = runJson(['remediate', '--findings', paths.findings, '--round', '1'])
  assert.equal(plan.round, 1)
  assert.equal(plan.halt, false)
  assert.equal(plan.counts.fixing, 2)
  assert.equal(plan.fix.byFile.length, 1)
  assert.equal(plan.fix.byFile[0].file, 'src/a.ts')
})

test('the remediate verdict round exits 1 when blockers survive', () => {
  const r = run(['remediate', '--findings', paths.findings, '--round', '3'])
  assert.equal(r.code, 1, r.stderr)
  assert.match(r.stdout, /REMEDIATION VERDICT after 2 round\(s\) — 1 blocker\(s\) unresolved/)
  assert.match(r.stdout, /HALT:/)

  const plan = runJson(['remediate', '--findings', paths.findings, '--round', '3'], 1)
  assert.equal(plan.halt, true)
  assert.equal(plan.isFinalRound, true)
})

test('the remediate verdict round exits 0 when no blocker survives', () => {
  const plan = runJson(['remediate', '--findings', paths.cleanFindings, '--round', '3'], 0)
  assert.equal(plan.halt, false)
  assert.equal(plan.isFinalRound, true)
})

test('remediate rejects a round past the cap with a message naming the cap', () => {
  const r = run(['remediate', '--findings', paths.findings, '--round', '9'])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /exceeds the cap/)
  assert.doesNotMatch(r.stderr, /\n\s+at /)
})

// --- review ---------------------------------------------------------------

test('review resolves findings against verdicts and exits 0', () => {
  const out = runJson(['review', '--findings', paths.findings, '--verdicts', paths.verdicts])
  assert.equal(out.counts.raised, 3)
  assert.equal(out.counts.dismissed, 2)
  assert.equal(out.counts.surviving, 1)
  assert.equal(out.surviving[0].title, 'unchecked null deref')
})

test('review --metrics writes the counts and reports the path', () => {
  const root = join(dir, 'metrics-root')
  mkdirSync(root, { recursive: true })
  const out = runJson([
    'review', '--findings', paths.findings, '--verdicts', paths.verdicts,
    '--metrics', 'add-auth', '--root', root
  ])
  assert.equal(out.metrics.written, true)
  assert.match(out.metrics.path, /\.claude\/metrics\/review-add-auth-.*\.json$/)
})

test('review --metrics still exits 0 when the metrics directory is unwritable', () => {
  const root = join(dir, 'readonly-root')
  mkdirSync(root, { recursive: true })
  chmodSync(root, 0o500)
  try {
    const r = run([
      'review', '--findings', paths.findings, '--verdicts', paths.verdicts,
      '--metrics', 'add-auth', '--root', root
    ])
    // The review itself succeeded, so the exit code must be untouched by
    // bookkeeping — and the reason must still be visible.
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /REVIEW — 1 of 3 finding\(s\) survived/)
    assert.match(r.stderr, /metrics not written:/)

    const out = runJson([
      'review', '--findings', paths.findings, '--verdicts', paths.verdicts,
      '--metrics', 'add-auth', '--root', root
    ])
    assert.equal(out.metrics.written, false)
    assert.ok(out.metrics.reason, 'a failed metrics write must carry a reason')
  } finally {
    chmodSync(root, 0o700)
  }
})

test('review --metrics without a change name is an actionable error', () => {
  const r = run(['review', '--findings', paths.findings, '--verdicts', paths.verdicts, '--metrics'])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /--metrics requires a change name/)
})

// --- review --out / --head / --dimensions ---------------------------------
//
// The verdict reads review evidence from a file, and a file that names the
// commit it reviewed is how the command, not the caller's discipline, tells a
// review of this head from an older one (close-the-merge-request-loop).

const DIMENSIONS = {
  selected: ['language', 'architecture', 'qa', 'devops', 'security', 'lead', 'domain', 'blast-radius'],
  ran: ['language', 'architecture', 'qa', 'devops', 'security', 'lead', 'domain'],
  unavailable: [],
  skipped: [{ name: 'blast-radius', reason: 'no graph at .claude/graph/graph.json' }]
}
const REVIEW_HEAD = '0123456789abcdef0123456789abcdef01234567'

test('review --out writes the same JSON --json prints, with its head and its dimension record', () => {
  const out = join(dir, 'review-out', 'deeper', 'review-r0.json')
  assert.equal(existsSync(join(dir, 'review-out')), false, 'the directory does not exist yet')
  const r = run([
    'review', '--findings', paths.findings, '--verdicts', paths.verdicts,
    '--head', REVIEW_HEAD, '--dimensions', file('review-dimensions.json', DIMENSIONS),
    '--out', out, '--json'
  ])
  assert.equal(r.code, 0, r.stderr)
  assert.ok(existsSync(out), 'the file exists and its directories were created')
  const written = JSON.parse(readFileSync(out, 'utf8'))
  assert.deepEqual(written, JSON.parse(r.stdout), 'the file is the output')
  assert.equal(written.surviving.length, 1)
  assert.equal(written.head, REVIEW_HEAD)
  assert.deepEqual(written.dimensions, { ...DIMENSIONS, completed: true })
})

test('review --out under an existing regular file exits 1 naming the path and leaves nothing there', () => {
  const blocker = file('review-out-blocker', 'a regular file, not a directory')
  const out = join(blocker, 'review.json')
  const r = run([
    'review', '--findings', paths.findings, '--verdicts', paths.verdicts, '--out', out, '--json'
  ])
  assert.equal(r.code, 1, r.stdout)
  assert.ok(r.stderr.includes(out) || r.stderr.includes(blocker), `standard error names the path: ${r.stderr}`)
  assert.equal(existsSync(out), false, 'no partial file remains at the path')
  assert.equal(readFileSync(blocker, 'utf8'), 'a regular file, not a directory', 'the blocking file is untouched')
  assert.doesNotMatch(r.stderr, /\n\s+at /)
})

test('review --dimensions with a skipped entry that lacks a reason exits 1 naming the file and the key, prints nothing and writes nothing', () => {
  const bad = file('review-dimensions-bad.json', {
    ...DIMENSIONS,
    skipped: [{ name: 'blast-radius' }]
  })
  const out = join(dir, 'review-out-bad', 'review.json')
  const r = run([
    'review', '--findings', paths.findings, '--verdicts', paths.verdicts,
    '--dimensions', bad, '--out', out, '--json'
  ])
  assert.equal(r.code, 1, r.stdout)
  assert.equal(r.stdout, '', 'nothing is printed on standard output')
  assert.ok(r.stderr.includes(bad), `standard error names the file: ${r.stderr}`)
  assert.match(r.stderr, /reason/, 'and the missing key')
  assert.equal(existsSync(out), false, 'nothing exists at the --out path')
  assert.equal(existsSync(join(dir, 'review-out-bad')), false, 'not even its directory')
})

test('review with neither --head nor --dimensions writes neither key', () => {
  const out = join(dir, 'review-out-plain', 'review.json')
  const r = run([
    'review', '--findings', paths.findings, '--verdicts', paths.verdicts, '--out', out, '--json'
  ])
  assert.equal(r.code, 0, r.stderr)
  const written = JSON.parse(readFileSync(out, 'utf8'))
  assert.ok(!('head' in written), 'no head key')
  assert.ok(!('dimensions' in written), 'no dimensions key')
  assert.deepEqual(written, JSON.parse(r.stdout))
  // And the command without --out prints exactly that, with no head or dimensions either.
  const bare = runJson(['review', '--findings', paths.findings, '--verdicts', paths.verdicts])
  assert.ok(!('head' in bare) && !('dimensions' in bare))
})

test('review --dimensions records a lean or strict depth under dimensions.depth, refuses another naming file and value, and records none when absent', () => {
  for (const depth of ['lean', 'strict']) {
    const out = join(dir, `review-depth-${depth}`, 'review.json')
    const r = run([
      'review', '--findings', paths.findings, '--verdicts', paths.verdicts,
      '--head', REVIEW_HEAD, '--dimensions', file(`review-dimensions-${depth}.json`, { ...DIMENSIONS, depth }),
      '--out', out, '--json'
    ])
    assert.equal(r.code, 0, r.stderr)
    const written = JSON.parse(readFileSync(out, 'utf8'))
    assert.equal(written.dimensions.depth, depth)
    assert.deepEqual(written.dimensions, { ...DIMENSIONS, depth, completed: true })
    assert.deepEqual(written, JSON.parse(r.stdout))
  }

  const bad = file('review-dimensions-deep.json', { ...DIMENSIONS, depth: 'deep' })
  const badOut = join(dir, 'review-depth-deep', 'review.json')
  const refused = run([
    'review', '--findings', paths.findings, '--verdicts', paths.verdicts,
    '--dimensions', bad, '--out', badOut, '--json'
  ])
  assert.equal(refused.code, 1, refused.stdout)
  assert.equal(refused.stdout, '', 'nothing is printed on standard output')
  assert.ok(refused.stderr.includes(bad), `standard error names the file: ${refused.stderr}`)
  assert.ok(refused.stderr.includes('deep'), `and the value: ${refused.stderr}`)
  assert.equal(existsSync(badOut), false, 'nothing exists at the --out path')

  const absentOut = join(dir, 'review-depth-absent', 'review.json')
  const absent = run([
    'review', '--findings', paths.findings, '--verdicts', paths.verdicts,
    '--dimensions', file('review-dimensions-nodepth.json', DIMENSIONS), '--out', absentOut, '--json'
  ])
  assert.equal(absent.code, 0, absent.stderr)
  assert.ok(!('depth' in JSON.parse(readFileSync(absentOut, 'utf8')).dimensions), 'a record without depth records none')
})

// --- review --carry (design D18 of route-prose-spawns-by-role) ---------------------
//
// A scoped re-review runs only the dimensions whose findings were fixed. --carry
// keeps its record whole: the earlier record's findings from the dimensions it
// did not run ride along marked `carried`, and stay out of the metrics, which
// count only what this review raised.

const CARRY_QA = { dimension: 'qa', severity: 'warning', title: 'untested empty case', file: 'src/b.ts', line: 4 }
const CARRY_LANG_OLD = { dimension: 'language', severity: 'warning', title: 'fixed last round', file: 'src/a.ts', line: 9 }
const CARRY_LANG_NEW = { dimension: 'language', severity: 'warning', title: 'raised this round', file: 'src/a.ts', line: 20 }
const CARRY_HEAD = 'fedcba9876543210fedcba9876543210fedcba98'

function carryFixture(name, previous = { head: CARRY_HEAD, surviving: [CARRY_QA, CARRY_LANG_OLD] }) {
  return {
    findings: file(`${name}-findings.json`, [CARRY_LANG_NEW]),
    verdicts: file(`${name}-verdicts.json`, [
      { findingTitle: CARRY_LANG_NEW.title, isReal: true, qualityScore: 9 },
      { findingTitle: CARRY_LANG_NEW.title, isReal: true, qualityScore: 8 }
    ]),
    dimensions: file(`${name}-dimensions.json`, { selected: ['language'], ran: ['language'], unavailable: [], skipped: [] }),
    previous: file(`${name}-previous.json`, previous)
  }
}

test('review --carry carries the findings of a dimension this review did not run, marked, counted, and kept out of the metrics', () => {
  const f = carryFixture('carry')
  const root = join(dir, 'carry-root')
  mkdirSync(root, { recursive: true })
  const out = join(dir, 'carry-out', 'review.json')
  const r = run([
    'review', '--findings', f.findings, '--verdicts', f.verdicts, '--dimensions', f.dimensions, '--carry', f.previous,
    '--metrics', 'add-auth', '--root', root, '--out', out, '--json'
  ])
  assert.equal(r.code, 0, r.stderr)
  const result = JSON.parse(r.stdout)
  assert.deepEqual(JSON.parse(readFileSync(out, 'utf8')), result, 'the file is the output')

  const carried = result.surviving.filter(x => x.carried === true)
  assert.equal(carried.length, 1, 'only the qa finding is carried; the language dimension ran')
  assert.equal(carried[0].dimension, 'qa')
  assert.equal(carried[0].title, CARRY_QA.title)
  assert.equal(carried[0].carriedFrom, CARRY_HEAD)
  const mine = result.surviving.filter(x => x.carried !== true)
  assert.deepEqual(mine.map(x => x.title), [CARRY_LANG_NEW.title])
  assert.ok(!result.surviving.some(x => x.title === CARRY_LANG_OLD.title), 'a dimension that ran is not carried')

  assert.equal(result.counts.carried, 1)
  assert.equal(result.counts.raised, 1)
  assert.equal(result.counts.surviving, 2, 'surviving counts the list as emitted')
  assert.equal(result.dimensionStats.qa.carried, 1)

  // The metrics record counts what this review raised: the carried finding is not in it.
  const metrics = JSON.parse(readFileSync(result.metrics.path, 'utf8'))
  assert.equal(metrics.counts.raised, 1)
  assert.equal(metrics.counts.surviving, 1)
  assert.equal(metrics.counts.carried, undefined)

  // The text output names the carry.
  const text = run([
    'review', '--findings', f.findings, '--verdicts', f.verdicts, '--dimensions', f.dimensions, '--carry', f.previous
  ])
  assert.equal(text.code, 0, text.stderr)
  assert.match(text.stdout, /\bcarried=1\b/)
  assert.match(text.stdout, new RegExp(`carried from ${CARRY_HEAD}: src/b\\.ts`))

  // Without --carry the same review reports no carried count at all.
  const plain = run(['review', '--findings', f.findings, '--verdicts', f.verdicts, '--dimensions', f.dimensions])
  assert.doesNotMatch(plain.stdout, /carried/)
})

test('review --carry without --dimensions exits 1 naming both flags, and prints nothing', () => {
  const f = carryFixture('carry-nodims')
  const r = run(['review', '--findings', f.findings, '--verdicts', f.verdicts, '--carry', f.previous, '--json'])
  assert.equal(r.code, 1, r.stdout)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /--carry/)
  assert.match(r.stderr, /--dimensions/)
})

test('review --carry with a file holding no surviving list, or no file, exits 1 naming it and writes nothing', () => {
  const f = carryFixture('carry-bad', { head: CARRY_HEAD, findings: [CARRY_QA] })
  const out = join(dir, 'carry-bad-out', 'review.json')
  const r = run([
    'review', '--findings', f.findings, '--verdicts', f.verdicts, '--dimensions', f.dimensions, '--carry', f.previous,
    '--out', out, '--json'
  ])
  assert.equal(r.code, 1, r.stdout)
  assert.equal(r.stdout, '')
  assert.ok(r.stderr.includes(f.previous), `standard error names the file: ${r.stderr}`)
  assert.match(r.stderr, /surviving/)
  assert.equal(existsSync(out), false, 'nothing exists at the --out path')

  const missing = join(dir, 'carry-missing.json')
  const gone = run(['review', '--findings', f.findings, '--verdicts', f.verdicts, '--dimensions', f.dimensions, '--carry', missing, '--json'])
  assert.equal(gone.code, 1, gone.stdout)
  assert.equal(gone.stdout, '')
  assert.ok(gone.stderr.includes(missing), gone.stderr)

  const bare = run(['review', '--findings', f.findings, '--verdicts', f.verdicts, '--dimensions', f.dimensions, '--carry'])
  assert.equal(bare.code, 1)
  assert.match(bare.stderr, /--carry needs a file/)
})

// --- gate --metrics -------------------------------------------------------
//
// `review-artifacts` reaches a verdict through `gate`, never through `review`,
// so without this flag that whole path is permanently unobservable: the report's
// review-finding indicators read "unobserved" no matter how many gates ran.

test('gate --metrics writes the counts that produced the verdict, and the report recognizes them', () => {
  const root = join(dir, 'gate-metrics-root')
  mkdirSync(root, { recursive: true })

  // The blocker is dismissed, so this gate passes — and a passing gate must
  // record as readily as a blocking one.
  const out = runJson([
    'gate', '--findings', paths.findings,
    '--dismissed', 'unchecked null deref',
    '--metrics', 'add-auth', '--root', root
  ])
  assert.equal(out.passed, true)
  assert.equal(out.metrics.written, true)
  assert.match(out.metrics.path, /\.claude\/metrics\/review-add-auth-.*\.json$/)

  // The four counts are the ones the verdict rests on, not a re-reading of the
  // findings file: one dismissal removed, nothing scored away by the band.
  const record = JSON.parse(readFileSync(out.metrics.path, 'utf8'))
  assert.equal(record.change, 'add-auth')
  assert.deepEqual(record.counts, {
    raised: 3,
    dismissed: 1,
    droppedByQuality: 0,
    surviving: 2
  })

  // The whole point of emitting: the report's classifier must count it.
  const report = runJson(['report', '--root', root])
  assert.equal(report.coverage.metrics.recognized, 1, JSON.stringify(report.coverage.metrics))
  assert.deepEqual(report.coverage.metrics.unrecognized, [])
})

test('a passing gate with nothing raised still records zero as an observed count', () => {
  const root = join(dir, 'gate-metrics-zero')
  mkdirSync(root, { recursive: true })
  const out = runJson([
    'gate', '--findings', file('no-findings.json', []), '--metrics', 'add-auth', '--root', root
  ])
  assert.equal(out.passed, true)
  assert.equal(out.metrics.written, true)
  const record = JSON.parse(readFileSync(out.metrics.path, 'utf8'))
  assert.deepEqual(record.counts, { raised: 0, dismissed: 0, droppedByQuality: 0, surviving: 0 })
})

test('gate --metrics leaves a blocking verdict and its exit 1 untouched when the write fails', { skip: isRoot() }, () => {
  const root = join(dir, 'gate-metrics-readonly')
  mkdirSync(root, { recursive: true })
  chmodSync(root, 0o500)
  try {
    const r = run(['gate', '--findings', paths.findings, '--metrics', 'add-auth', '--root', root])
    assert.equal(r.code, 1, 'bookkeeping must not rescue a blocked gate')
    assert.match(r.stdout, /GATE BLOCKED/)
    assert.match(r.stderr, /metrics not written:/)

    const out = run([
      'gate', '--findings', paths.findings, '--metrics', 'add-auth', '--root', root, '--json'
    ])
    assert.equal(out.code, 1)
    const parsed = JSON.parse(out.stdout)
    assert.equal(parsed.passed, false, 'the verdict must survive a failed write')
    assert.equal(parsed.blockers.length, 1)
    assert.equal(parsed.metrics.written, false)
    assert.ok(parsed.metrics.reason, 'a failed metrics write must carry a reason')
  } finally {
    chmodSync(root, 0o700)
  }
})

test('gate --metrics without a change name is an actionable error', () => {
  const r = run(['gate', '--findings', paths.findings, '--metrics'])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /--metrics requires a change name/)
  assert.doesNotMatch(r.stderr, /\n\s+at /)
})

test('gate without --metrics writes nothing and never infers a change name', () => {
  const root = join(dir, 'gate-metrics-absent')
  mkdirSync(root, { recursive: true })
  const out = runJson(['gate', '--findings', paths.findings, '--root', root], 1)
  assert.equal(out.passed, false)
  assert.ok(!('metrics' in out), 'an unasked-for write must not even report itself')
  assert.equal(
    existsSync(join(root, '.claude', 'metrics')),
    false,
    'no change name means no record, never a record under a guessed name'
  )
})

test('gate --json carries the blocker count the spec skill feeds to the autonomy record', () => {
  // The review-artifacts and spec skills read these keys by name: `passed` as
  // the verdict, `blockers` and `malformed` as what to report, and
  // `autonomyOutcome.blockers` as the `<n>` for `interlock autonomy record`.
  // A rename here is a skill reading a field that is no longer printed.
  const root = join(dir, 'gate-autonomy-outcome')
  mkdirSync(root, { recursive: true })

  const out = runJson(['gate', '--findings', paths.findings, '--root', root], 1)
  for (const key of ['passed', 'blockers', 'malformed', 'autonomyOutcome']) {
    assert.ok(key in out, `gate --json no longer prints ${key}, which a skill reads by name`)
  }
  assert.equal(out.passed, false)
  assert.equal(out.autonomyOutcome.blockers, out.blockers.length)
  assert.equal(out.autonomyOutcome.blockers, out.counts.blocker)

  const clean = runJson(['gate', '--findings', paths.cleanFindings, '--root', root], 0)
  assert.equal(clean.passed, true)
  assert.equal(clean.autonomyOutcome.blockers, 0)
})

// --- verify ---------------------------------------------------------------

test('verify plan uses the profile commands verbatim and never invents one', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'npx tsc --noEmit'
  ])
  assert.equal(plan.hasProfile, true)
  const byKind = Object.fromEntries(plan.steps.map(s => [s.kind, s.command]))
  assert.equal(byKind.unit, 'npm test')
  assert.equal(byKind.typecheck, 'npx tsc --noEmit')
  assert.ok(plan.skipped.some(s => s.kind === 'e2e'))
})

test('verify plan --no-profile reports hasProfile:false rather than guessing', () => {
  const plan = runJson(['verify', 'plan', '--no-profile'])
  assert.equal(plan.hasProfile, false)
  assert.ok(plan.steps.every(s => s.kind !== 'unit'), 'no unit command may be invented')
  assert.ok(plan.banners.some(b => /NO TEST PROFILE/.test(b)))
})

test('verify plan --context inter-wave --changed docs skips every step', () => {
  const plan = runJson([
    'verify', 'plan', '--no-profile', '--context', 'inter-wave',
    '--changed', 'docs/foo.md', 'README.md'
  ])
  assert.deepEqual(plan.steps, [])
  assert.ok(plan.skipped.every(s => s.reason === 'docs-only-changes'))
})

test('verify plan --context inter-wave omits e2e and coverage', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--context', 'inter-wave',
    '--typecheck-command', 'npx tsc --noEmit'
  ])
  assert.ok(plan.steps.some(s => s.kind === 'unit'))
  assert.ok(plan.steps.every(s => s.kind !== 'e2e'))
  assert.ok(plan.steps.every(s => s.kind !== 'coverage'))
})

// The inter-wave budget is derived from the profile's unit.timeout_ms and
// floored at the published constant (spec: verify). `budgetSource` says which
// of the two the number came from, so a reader of the plan is never left
// guessing why it is what it is.

const profileWithTimeout = (name, timeout_ms) =>
  file(name, { ...PROFILE, unit: { command: 'npm test', timeout_ms } })

test('verify plan --context inter-wave plans against the budget its profile derives', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--context', 'inter-wave',
    '--elapsed-ms', '160000', '--typecheck-command', 'npx tsc --noEmit'
  ])
  assert.equal(plan.budgetMs, LIMITS.interWaveVerifications * 120000)
  assert.equal(plan.budgetSource, 'profile')
  assert.ok(plan.steps.some(s => s.kind === 'unit'), '160s into the checks, the suite still runs')
})

test('verify plan --context inter-wave never lets a profile lower the published budget', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', profileWithTimeout('profile-timeout-1.json', 1),
    '--context', 'inter-wave', '--elapsed-ms', String(LIMITS.interWaveVerifyBudgetMs),
    '--typecheck-command', 'npx tsc --noEmit'
  ])
  assert.equal(plan.budgetMs, LIMITS.interWaveVerifyBudgetMs)
  assert.equal(plan.budgetSource, 'published')
  assert.deepEqual(plan.steps.map(s => s.kind), ['typecheck'], 'only typecheck remains')
  assert.ok(plan.steps.every(s => s.kind !== 'unit'))
})

test('verify plan --budget-ms is used as given, whatever the profile holds', () => {
  for (const [name, timeout] of [['profile-timeout-120k.json', 120000], ['profile-timeout-one.json', 1]]) {
    const plan = runJson([
      'verify', 'plan', '--profile', profileWithTimeout(name, timeout),
      '--context', 'inter-wave', '--budget-ms', '5000'
    ])
    assert.equal(plan.budgetMs, 5000, `a profile with timeout_ms ${timeout} moved an explicit budget`)
    assert.equal(plan.budgetSource, 'flag')
  }
})

test('verify plan with no --context derives nothing and reports the published budget', () => {
  const plan = runJson(['verify', 'plan', '--profile', paths.profile])
  assert.equal(plan.budgetMs, LIMITS.interWaveVerifyBudgetMs)
  assert.equal(plan.budgetSource, 'published')
})

test('verify plan without --profile or --no-profile says which it wanted', () => {
  const r = run(['verify', 'plan'])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /--profile <file\|-> \(or --no-profile\) is required/)
})

test('verify judge exits 0 on a green run', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'npx tsc --noEmit'
  ])
  const planFile = file('vplan.json', plan)
  const verdict = runJson(
    ['verify', 'judge', '--plan', planFile, '--results', paths.greenResults], 0
  )
  assert.equal(verdict.halt, false)
  assert.equal(verdict.context, 'final')
})

test('verify judge exits 1 on a red unit suite in either context', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'npx tsc --noEmit'
  ])
  const planFile = file('vplan-unit.json', plan)
  for (const context of ['final', 'inter-wave']) {
    const r = run(['verify', 'judge', '--plan', planFile, '--results', paths.redUnit, '--context', context])
    assert.equal(r.code, 1, `${context} must halt on a red unit suite`)
    assert.match(r.stdout, /VERIFY HALT/)
  }
})

test('--context is load-bearing: a red typecheck halts inter-wave but not final', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'npx tsc --noEmit'
  ])
  const planFile = file('vplan-tc.json', plan)

  const interWave = run([
    'verify', 'judge', '--plan', planFile, '--results', paths.redTypecheck, '--context', 'inter-wave'
  ])
  assert.equal(interWave.code, 1, 'inter-wave must halt on a red typecheck')
  assert.match(interWave.stdout, /VERIFY HALT \[inter-wave\] — typecheck failed/)

  const final = run([
    'verify', 'judge', '--plan', planFile, '--results', paths.redTypecheck, '--context', 'final'
  ])
  assert.equal(final.code, 0, 'final must NOT halt on a red typecheck')
  assert.match(final.stdout, /VERIFY OK \[final\]/)
  assert.match(final.stdout, /TYPECHECK FAILED \(non-blocking at the final gate\)/)

  // And the default is the permissive-documented one.
  const dflt = runJson(['verify', 'judge', '--plan', planFile, '--results', paths.redTypecheck], 0)
  assert.equal(dflt.context, 'final')
  // Moved by let-tooling-own-the-small-checks: the default context's halting kinds
  // now pin the verify requirement "A failed build SHALL halt the final gate, and a
  // failed lint SHALL halt nothing".
  assert.deepEqual(dflt.haltingKinds, ['unit', 'build'])
})

// --- build kind: the sixth kind, planned at the final gate only (spec: verify) ---------------

const BUILD_PROFILE = {
  ...PROFILE,
  lint: { command: 'npm run lint' },
  build: { command: 'npm run build', cwd: '.', timeout_ms: 300000 }
}

/** The text of one `--help` section: from its heading line to the next heading at column zero. */
function usageSection(heading) {
  const lines = run(['--help']).stdout.split('\n')
  const from = lines.findIndex(l => l === heading)
  assert.ok(from > -1, `USAGE has no "${heading}" section`)
  const rest = lines.slice(from + 1)
  const end = rest.findIndex(l => /^\S/.test(l))
  return rest.slice(0, end === -1 ? rest.length : end).join('\n')
}

test('build kind: verify plan --context final holds the build step from the profile, and inter-wave skips it', () => {
  const profileFile = file('profile-build.json', BUILD_PROFILE)
  const final = runJson(['verify', 'plan', '--profile', profileFile, '--context', 'final'])
  const build = final.steps.find(s => s.kind === 'build')
  assert.ok(build, 'the final plan holds a build step')
  assert.equal(build.command, 'npm run build')
  assert.equal(build.blocking, true)
  assert.equal(build.timeoutMs, 300000)
  const kinds = final.steps.map(s => s.kind)
  assert.ok(kinds.indexOf('build') > kinds.indexOf('lint') && kinds.indexOf('lint') > kinds.indexOf('unit'), kinds.join())

  const interWave = runJson(['verify', 'plan', '--profile', profileFile, '--context', 'inter-wave'])
  assert.ok(interWave.steps.every(s => s.kind !== 'build'))
  assert.equal(interWave.skipped.find(s => s.kind === 'build').reason, 'final-gate-only')
})

test('build kind: a malformed build section exits 1 naming the field, with nothing on standard output', () => {
  for (const [name, build, field] of [
    ['profile-build-bad-command.json', { command: 42 }, 'build.command'],
    ['profile-build-bad-timeout.json', { command: 'npm run build', timeout_ms: '300000' }, 'build.timeout_ms']
  ]) {
    const r = run(['verify', 'plan', '--profile', file(name, { ...PROFILE, build }), '--json'])
    assert.equal(r.code, 1, `${name}: ${r.stdout}`)
    assert.equal(r.stdout, '', `${name}: a refused profile prints no plan`)
    assert.ok(r.stderr.includes(field), `${name}: ${r.stderr}`)
  }
})

test('build kind: verify judge --context final exits 1 with the verdict on standard output when the build exited 2', () => {
  const plan = file('vplan-build.json', runJson(['verify', 'plan', '--profile', file('profile-build-judge.json', BUILD_PROFILE), '--context', 'final']))
  const results = file('results-red-build.json', [
    { kind: 'unit', exitCode: 0, total: 10, passed: 10, failed: 0 },
    { kind: 'build', exitCode: 2 }
  ])
  const r = run(['verify', 'judge', '--plan', plan, '--results', results, '--context', 'final', '--json'])
  assert.equal(r.code, 1, r.stderr)
  const verdict = JSON.parse(r.stdout)
  assert.equal(verdict.halt, true)
  assert.match(verdict.reason, /build failed \(exit 2\)/)
  assert.deepEqual(verdict.build, { ran: true, exitCode: 2, passed: false })
  assert.deepEqual(verdict.haltingKinds, ['unit', 'build'])
})

test('build kind: the verify plan and verify judge usage text name the build', () => {
  assert.match(usageSection('verify plan:'), /\bbuild\b/)
  assert.match(usageSection('verify judge:'), /\bbuild\b/)
})

// --- suite four: the judge's own output read by the merge verdict (spec: review/merge-confidence) ---

/** Plan a profile with unit, lint and build commands at the final gate, judge `extra` with a green unit result, and read the merge verdict from the judge's own output. */
function suiteFourAssessment(name, extra, judgeCode, mergeCode = 0) {
  const plan = file(`vplan-${name}.json`, runJson(['verify', 'plan', '--profile', file(`profile-${name}.json`, BUILD_PROFILE), '--context', 'final']))
  const results = file(`results-${name}.json`, [{ kind: 'unit', exitCode: 0, total: 10, passed: 10, failed: 0 }, ...extra])
  const judged = run(['verify', 'judge', '--plan', plan, '--results', results, '--context', 'final', '--json'])
  assert.equal(judged.code, judgeCode, judged.stderr)
  const verdictFile = file(`verdict-${name}.json`, judged.stdout)
  const out = runJson(mergeArgs('--verify', verdictFile), mergeCode)
  return signalIn(out, 'verify.suite')
}

test('suite four: a build that exited 2, judged and handed to merge-confidence, reads red and names the build', () => {
  const entry = suiteFourAssessment('sf-red-build', [{ kind: 'lint', exitCode: 0 }, { kind: 'build', exitCode: 2 }], 1, 1)
  assert.equal(entry.band, 'red')
  assert.match(entry.reason, /build failed/)
})

test('suite four: a build at 0 and a lint at 1, judged and handed to merge-confidence, reads amber', () => {
  const entry = suiteFourAssessment('sf-amber-lint', [{ kind: 'lint', exitCode: 1 }, { kind: 'build', exitCode: 0 }], 0)
  assert.equal(entry.band, 'amber')
  assert.match(entry.reason, /lint failed/)
})

test('suite four: an oversized-result rejection carries the tool keys, so merge-confidence does not read it as recorded before the build was a check', () => {
  const plan = file('vplan-sf-oversized.json', runJson(['verify', 'plan', '--profile', file('profile-sf-oversized.json', BUILD_PROFILE), '--context', 'final']))
  const results = file('results-sf-oversized.json', [{ kind: 'unit', exitCode: 1, total: 1, passed: 0, failed: 1, cliStdout: 'y'.repeat(5000) }])
  const judged = run(['verify', 'judge', '--plan', plan, '--results', results, '--context', 'final', '--json'])
  assert.equal(judged.code, 1, judged.stderr)
  const verdict = JSON.parse(judged.stdout)
  for (const key of ['typecheck', 'lint', 'build']) assert.ok(key in verdict, `${key} missing from the rejection`)
  const merged = run(mergeArgs('--verify', file('verdict-sf-oversized.json', judged.stdout)))
  assert.ok(!merged.stdout.includes('recorded before'), merged.stdout)
})

test('verify judge rejects an unknown context instead of picking a default', () => {
  const planFile = file('vplan-ctx.json', runJson([
    'verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'tsc'
  ]))
  const r = run(['verify', 'judge', '--plan', planFile, '--results', paths.greenResults, '--context', 'nope'])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /--context must be one of inter-wave\|final \(got "nope"\)/)
})

test('verify judge rejects a --plan that did not come from verify plan', () => {
  const bogus = file('bogus-plan.json', { steps: 'not an array' })
  const r = run(['verify', 'judge', '--plan', bogus, '--results', paths.greenResults])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /--plan must be the JSON output of `interlock verify plan --json`/)
})

// --- verify judge trajectory wiring (add-ship-run-inspectability) ----------

test('verify judge appends a verify-judgement event when --state carries a runId, without suite stdout', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'npx tsc --noEmit'
  ])
  const planFile = file('vplan-log.json', plan)

  const wavePlan = runJson(['waves', '--classified', paths.classified])
  const state = runJson(['wave-state', 'create', '--plan', file('plan-vlog.json', wavePlan), '--root', dir])
  const stateFile = file('state-vlog.json', state)

  const resultsWithSecrets = [
    {
      kind: 'unit',
      exitCode: 1,
      total: 10,
      passed: 8,
      failed: 2,
      failures: ['SECRET-STDOUT-LINE'],
      locator: '.claude/ship/spill/x/1-unit.log'
    }
  ]
  const resultsFile = file('results-vlog.json', resultsWithSecrets)

  const r = run([
    'verify', 'judge', '--plan', planFile, '--results', resultsFile,
    '--context', 'final', '--state', stateFile, '--root', dir
  ])
  assert.equal(r.code, 1)

  const logPath = join(dir, '.claude', 'ship', 'runs', `${state.runId}.jsonl`)
  const raw = readFileSync(logPath, 'utf8')
  const events = raw.split('\n').filter(Boolean).map(l => JSON.parse(l))
  const judgement = events.find(e => e.type === 'verify-judgement')
  assert.ok(judgement, 'expected a verify-judgement event')
  assert.equal(judgement.runId, state.runId)
  assert.equal(judgement.context, 'final')
  assert.equal(judgement.halt, true)
  assert.deepEqual(judgement.spill, ['.claude/ship/spill/x/1-unit.log'])
  assert.doesNotMatch(raw, /SECRET-STDOUT-LINE/, 'suite failure text leaked onto the trajectory line')
})

test('verify judge appends a verify-judgement event from --run-id directly', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'npx tsc --noEmit'
  ])
  const planFile = file('vplan-runid.json', plan)

  const r = run([
    'verify', 'judge', '--plan', planFile, '--results', paths.greenResults,
    '--run-id', 'manual-run-1', '--change', 'add-widget', '--root', dir
  ])
  assert.equal(r.code, 0)

  const logPath = join(dir, '.claude', 'ship', 'runs', 'manual-run-1.jsonl')
  const events = readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))
  assert.deepEqual(events.map(e => e.type), ['verify-judgement', 'cli-exit'])
  assert.equal(events[0].change, 'add-widget')
  assert.equal(events[0].halt, false)
  assert.equal(events[1].command, 'verify judge')
  assert.equal(events[1].exitCode, 0)
})

test('verify judge without --state or --run-id logs nothing and still exits normally', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'npx tsc --noEmit'
  ])
  const planFile = file('vplan-nolog.json', plan)
  const nologRoot = join(dir, 'nolog-root')
  mkdirSync(nologRoot, { recursive: true })

  const r = run([
    'verify', 'judge', '--plan', planFile, '--results', paths.greenResults, '--root', nologRoot
  ])
  assert.equal(r.code, 0)
  assert.equal(existsSync(join(nologRoot, '.claude', 'ship', 'runs')), false)
})

// The fatality these two have always had, pinned so a future edit cannot
// quietly demote either to a warning. `lib/run.mjs` now halts the live run on
// the same failure; that is one rule for `.claude/ship/runs`, and this is the
// half of it that predates the rule.
test('wave-state and verify judge exit non-zero when their trajectory append fails', () => {
  // A regular file where the trajectory DIRECTORY goes: every append fails for
  // any uid, so this holds when the suite runs as root — no chmod, no skip.
  const blocked = join(dir, 'blocked-trajectory-root')
  mkdirSync(join(blocked, '.claude', 'ship'), { recursive: true })
  writeFileSync(join(blocked, '.claude', 'ship', 'runs'), 'not a directory\n')

  const wavePlan = runJson(['waves', '--classified', paths.classified])
  const created = run([
    'wave-state', 'create', '--plan', file('plan-blocked.json', wavePlan), '--root', blocked
  ])
  assert.equal(created.code, 1, 'a wave-state mutation nobody could record is not a success')

  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'npx tsc --noEmit'
  ])
  const judged = run([
    'verify', 'judge', '--plan', file('vplan-blocked.json', plan), '--results', paths.greenResults,
    '--run-id', 'blocked-run-1', '--change', 'add-widget', '--root', blocked
  ])
  assert.equal(judged.code, 1, 'a green verdict nobody could record is still not a clean exit')
})

test('verify spill writes bytes to disk and prints locator, preview, hash', () => {
  const inputFile = join(dir, 'raw-suite-output.txt')
  writeFileSync(inputFile, 'x'.repeat(10_000))
  const result = runJson([
    'verify', 'spill', '--run-id', 'spill-run-1', '--kind', 'unit', '--input', inputFile, '--root', dir
  ])
  assert.equal(result.bytes, 10_000)
  assert.equal(result.truncated, true)
  assert.equal(result.locator, '.claude/ship/spill/spill-run-1/1-unit.log')
  assert.equal(readFileSync(join(dir, result.locator), 'utf8'), 'x'.repeat(10_000))
  assert.match(result.sha256, /^[0-9a-f]{64}$/)
})

test('verify spill requires --run-id and --kind', () => {
  const inputFile = file('spill-input.txt', 'hello')
  const noRunId = run(['verify', 'spill', '--kind', 'unit', '--input', inputFile, '--root', dir])
  assert.notEqual(noRunId.code, 0)
  assert.match(noRunId.stderr, /--run-id is required/)

  const noKind = run(['verify', 'spill', '--run-id', 'x', '--input', inputFile, '--root', dir])
  assert.notEqual(noKind.code, 0)
  assert.match(noKind.stderr, /--kind is required/)
})

test('verify judge rejects a result field that pastes spilled bytes instead of a preview', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'npx tsc --noEmit'
  ])
  const planFile = file('vplan-oversized.json', plan)
  const oversized = [
    { kind: 'unit', exitCode: 1, total: 1, passed: 0, failed: 1, cliStdout: 'y'.repeat(5000) }
  ]
  const r = run(['verify', 'judge', '--plan', planFile, '--results', file('oversized.json', oversized)])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /oversized result field\(s\)/)
  assert.match(r.stdout, /unit\.cliStdout/)
  assert.match(r.stdout, /verify spill/)
})

test('verify judge rejects an oversized failures[] entry the same way', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'npx tsc --noEmit'
  ])
  const planFile = file('vplan-oversized-fail.json', plan)
  const oversized = [
    { kind: 'unit', exitCode: 1, total: 1, passed: 0, failed: 1, failures: ['z'.repeat(5000)] }
  ]
  const r = run(['verify', 'judge', '--plan', planFile, '--results', file('oversized-fail.json', oversized)])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /oversized result field\(s\)/)
  assert.match(r.stdout, /failures\[0\]/)
})

test('verify judge accepts a preview-sized field the same shape would have produced', () => {
  const plan = runJson([
    'verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'npx tsc --noEmit'
  ])
  const planFile = file('vplan-preview-ok.json', plan)
  const withPreview = [
    { kind: 'unit', exitCode: 0, total: 10, passed: 10, failed: 0, cliStdout: 'ok'.repeat(100) }
  ]
  const r = runJson(['verify', 'judge', '--plan', planFile, '--results', file('preview-ok.json', withPreview)], 0)
  assert.equal(r.halt, false)
})

test('verify unit rejects an oversized field before judging', () => {
  const oversized = file('unit-oversized.json', { exitCode: 1, detail: 'd'.repeat(5000) })
  const r = run(['verify', 'unit', '--result', oversized])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /oversized result field\(s\)/)
})

test('verify unit judges one result on its own and exits 1 when red', () => {
  const out = runJson(['verify', 'unit', '--result', paths.unitResult], 1)
  assert.equal(out.halt, true)
  assert.equal(out.status, 'red')
  assert.equal(out.clusters.length, 1)

  const green = file('unit-green.json', { exitCode: 0, total: 10, passed: 10, failed: 0 })
  const ok = runJson(['verify', 'unit', '--result', green], 0)
  assert.equal(ok.halt, false)
  assert.equal(ok.status, 'green')
})

test('verify cluster groups failures by root-cause signature', () => {
  const clusters = runJson(['verify', 'cluster', '--failures', paths.failures])
  assert.equal(clusters.length, 2)
  assert.equal(clusters[0].count, 2, 'the biggest cluster comes first')
  assert.match(clusters[0].signature, /expected 1 to equal 2/)
})

test('verify repair exits 1 only once the root-cause budget is spent', () => {
  const withBudget = file('repair-open.json', {
    iterationsUsed: 1,
    halt: true,
    clusters: [{ signature: 'assertion', count: 2 }]
  })
  const open = runJson(['verify', 'repair', '--state', withBudget], 0)
  assert.equal(open.action, 'repair')
  assert.equal(open.iterationsLeft, 4)

  const spent = file('repair-spent.json', {
    iterationsUsed: 5,
    halt: true,
    clusters: [{ signature: 'assertion', count: 2 }]
  })
  const out = runJson(['verify', 'repair', '--state', spent], 1)
  assert.equal(out.action, 'halt')
  assert.match(out.reason, /repair budget exhausted/)
})

// --- risk -----------------------------------------------------------------

test('risk classifies from the change artifacts plus the changed paths', () => {
  const out = runJson([
    'risk', 'add-auth', '--root', paths.root, '--paths', 'src/auth/session.ts,src/api/login.ts'
  ])
  assert.equal(out.change, 'add-auth')
  assert.equal(out.riskClass, 'high')
  assert.equal(out.continuityAllowed, false)
  assert.ok(out.artifactNames.includes('proposal.md'), 'artifact text must be read from disk')
  assert.ok(out.signals.some(s => s.signal === 'auth-session-permissions-tenancy'))
})

test('risk exits 0 even when it refuses continuity — the class is the signal', () => {
  const r = run(['risk', 'add-auth', '--root', paths.root, '--paths', 'src/auth/session.ts'])
  assert.equal(r.code, 0, 'risk must never gate by exit status')
  assert.match(r.stdout, /RISK HIGH — continuity NOT allowed/)
})

test('risk fails closed to high when there is nothing to classify', () => {
  const emptyRoot = join(dir, 'empty-repo')
  mkdirSync(join(emptyRoot, 'openspec', 'changes'), { recursive: true })
  // No change to resolve, but paths were supplied: classify from those alone.
  const out = runJson(['risk', '--root', emptyRoot, '--paths', 'src/lib/thing.ts'])
  assert.equal(out.change, null)
  assert.equal(out.riskClass, 'medium', 'unmatched source paths floor at medium, never low')

  // Nothing at all to go on is a resolution error, not a silent "low".
  const r = run(['risk', '--root', emptyRoot])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /no changes found/)
})

// --- ledger ---------------------------------------------------------------

test('a missing ledger exits 1 and says MISSING, not "empty"', () => {
  // An absent ledger used to exit 0 as "none recorded", which reads as
  // "nothing needs a human" — the one conclusion an absent file cannot
  // support, and the audit's likeliest failure.
  const r = run(['ledger', 'add-auth', '--root', paths.root])
  assert.equal(r.code, 1, r.stderr)
  assert.match(r.stdout, /DECISIONS MISSING/)
  const out = runJson(['ledger', 'add-auth', '--root', paths.root], 1)
  assert.equal(out.missing, true)
  assert.equal(out.exists, false)
  assert.equal(out.blocking, true)
})

test('a present-but-empty ledger is reported distinguishably from a missing one', () => {
  writeFileSync(
    join(paths.change, 'decisions.md'),
    '# Decisions — add-auth\n\n| id | question | class | resolution | evidence |\n|----|----|----|----|----|\n'
  )
  const out = runJson(['ledger', 'add-auth', '--root', paths.root], 0)
  assert.equal(out.missing, false)
  assert.equal(out.exists, true)
  assert.equal(out.total, 0)
  assert.equal(out.blocking, false)
  rmSync(join(paths.change, 'decisions.md'))
})

test('ledger exits 1 on a needs_human row and on an unsubstantiated agent_resolved row', () => {
  writeFileSync(
    join(paths.change, 'decisions.md'),
    [
      '# Decisions — add-auth',
      '',
      '| id | question | class | resolution | evidence |',
      '|----|----|----|----|----|',
      '| D1 | redis or postgres? | agent_resolved | postgres, already running | design.md:12 |',
      '| D2 | expire refresh tokens? | needs_human | — | — |',
      '| D3 | SameSite policy | agent_resolved | — | — |',
      ''
    ].join('\n')
  )
  // D1 is a well-formed agent_resolved row, so design.md has to record it by
  // id — otherwise the reference audit would make this test about the wrong
  // failure. D3 is the unsubstantiated one, and it is the point here.
  writeFileSync(join(paths.change, 'design.md'), '# Design\n\nD1: postgres, already running.\n')
  const r = run(['ledger', 'add-auth', '--root', paths.root])
  assert.equal(r.code, 1, 'a needs_human row must block')
  assert.match(r.stdout, /DECISIONS BLOCKING/)
  assert.match(r.stdout, /\[needs_human\] D2/)
  assert.match(r.stdout, /\[invalid\] D3/)

  const out = runJson(['ledger', 'add-auth', '--root', paths.root], 1)
  assert.equal(out.blocking, true)
  assert.equal(out.needsHuman, 1)
  assert.equal(out.invalid, 1, 'invalid is a count; the rows live under invalidRows')
  assert.equal(out.invalidRows.length, 1)
})

test('a fully resolved ledger exits 0 when design.md records the decision by id', () => {
  writeFileSync(
    join(paths.change, 'decisions.md'),
    [
      '# Decisions — add-auth',
      '',
      '| id | question | class | resolution | evidence |',
      '|----|----|----|----|----|',
      '| D1 | redis or postgres? | agent_resolved | postgres, already running | design.md:12 |',
      ''
    ].join('\n')
  )
  writeFileSync(join(paths.change, 'design.md'), '# Design\n\nD1: postgres, which is already running.\n')
  const out = runJson(['ledger', 'add-auth', '--root', paths.root], 0)
  assert.equal(out.blocking, false)
  assert.equal(out.agentResolved, 1)
})

test('an agent_resolved row whose id design.md never mentions exits 1', () => {
  // shared/DECISION-LEDGER.md has always said the assumption must appear in
  // design.md, referenced by id. Nothing checked it until now.
  writeFileSync(
    join(paths.change, 'decisions.md'),
    [
      '# Decisions — add-auth',
      '',
      '| id | question | class | resolution | evidence |',
      '|----|----|----|----|----|',
      '| D9 | session store? | agent_resolved | postgres | design.md:12 |',
      ''
    ].join('\n')
  )
  writeFileSync(join(paths.change, 'design.md'), '# Design\n\nNothing is assumed here.\n')
  const r = run(['ledger', 'add-auth', '--root', paths.root])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /\[invalid\] D9/)
  assert.match(r.stdout, /design\.md/)
})

test('ledger names the candidates when the change does not resolve', () => {
  const r = run(['ledger', 'no-such-change', '--root', paths.root])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /change "no-such-change" not found/)
  assert.match(r.stderr, /candidates: add-auth/)
})

// --- wave-state -----------------------------------------------------------

test('a run state round-trips through the CLI as JSON', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const planFile = file('plan.json', plan)

  const state0 = runJson(['wave-state', 'create', '--plan', planFile])
  assert.equal(state0.cursor.waveIndex, 0)
  assert.equal(state0.waves.length, 3)

  const step = runJson(['wave-state', 'next', '--state', file('run0.json', state0)])
  assert.equal(step.action, 'run-batch')
  assert.equal(step.wave, 1)
  // `tasks` is the current batch, which holds LANES: [[task], [task]].
  assert.deepEqual(step.tasks.flat().map(t => t.id), ['1.1', '1.2'])
  // The clamp is applied by the planner, so it survives into the state.
  assert.deepEqual(step.tasks.flat().map(t => t.model), ['sonnet', 'sonnet'])

  const batch = file('batch1.json', { tasks: [okTask('1.1'), okTask('1.2')] })
  const state1 = runJson([
    'wave-state', 'record-batch', '--state', file('run0b.json', state0), '--result', batch
  ])
  assert.deepEqual(state1.completed, ['1.1', '1.2'])

  const afterBatch = runJson(['wave-state', 'next', '--state', file('run1.json', state1)])
  assert.equal(afterBatch.action, 'verify', 'a following wave means an inter-wave check')

  const state2 = runJson([
    'wave-state', 'record-verify',
    '--state', file('run1b.json', state1),
    '--result', file('verify-ok.json', { ok: true })
  ])
  const afterVerify = runJson(['wave-state', 'next', '--state', file('run2.json', state2)])
  assert.equal(afterVerify.action, 'run-batch')
  assert.equal(afterVerify.wave, 2)
})

test('wave-state carries the mode from the plan into the state and echoes it on next', () => {
  // A waves plan reports mode waves; a solo plan reports mode solo. The step the
  // host reads has to name it, or a solo run briefs its one agent as an ordinary
  // lane. `create` carries it off the plan; `next` echoes it.
  const wavesPlan = runJson(['waves', '--classified', paths.classified])
  const wavesState = runJson(['wave-state', 'create', '--plan', file('mode-waves-plan.json', wavesPlan)])
  assert.equal(wavesState.mode, 'waves')
  const wavesStep = runJson(['wave-state', 'next', '--state', file('mode-waves-state.json', wavesState)])
  assert.equal(wavesStep.mode, 'waves')

  const soloPlan = runJson(['waves', '--classified', paths.classified, '--mode', 'solo'])
  const soloState = runJson(['wave-state', 'create', '--plan', file('mode-solo-plan.json', soloPlan)])
  assert.equal(soloState.mode, 'solo')
  assert.deepEqual(soloState.laneCaps, { 1: 8, 2: 8, 3: 6, 4: 4, 5: 8 })
  const soloStep = runJson(['wave-state', 'next', '--state', file('mode-solo-state.json', soloState)])
  assert.equal(soloStep.mode, 'solo')
})

test('create → record-batch produces a JSONL with contiguous seq and a reconstructable walk', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const planFile = file('plan-traj.json', plan)

  const state0 = runJson(['wave-state', 'create', '--plan', planFile, '--change', 'add-widget', '--root', dir])
  const runId = state0.runId
  assert.ok(runId, 'createRunState must stamp a runId onto the state')

  runJson(['wave-state', 'next', '--state', file('traj-run0.json', state0), '--change', 'add-widget', '--root', dir])

  const batch = file('traj-batch.json', { tasks: [okTask('1.1'), okTask('1.2')] })
  runJson([
    'wave-state', 'record-batch',
    '--state', file('traj-run0b.json', state0),
    '--result', batch,
    '--change', 'add-widget',
    '--root', dir
  ])

  const logPath = join(dir, '.claude', 'ship', 'runs', `${runId}.jsonl`)
  const events = readFileSync(logPath, 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l))

  // Contiguous seq from 1, no gaps, every event tagged with the same runId.
  assert.deepEqual(events.map(e => e.seq), events.map((_, i) => i + 1))
  for (const e of events) {
    assert.equal(e.runId, runId)
    assert.equal(e.change, 'add-widget')
  }

  // Every wave-state mutation logs both halves — the action it took and the
  // CLI exit that produced it — so a reader can replay the walk in order.
  const kinds = events.map(e => e.type)
  assert.deepEqual(kinds, [
    'wave-action', 'cli-exit', // create
    'wave-action', 'cli-exit', // next
    'agent-spawn', // next's run-batch step: one cohesion lane, one agent
    'wave-action', 'cli-exit' // record-batch
  ])

  const waveActions = events.filter(e => e.type === 'wave-action')
  assert.deepEqual(waveActions.map(e => e.source), ['create', 'next', 'record-batch'])
  assert.deepEqual(waveActions.map(e => e.action), ['run-batch', 'run-batch', 'verify'])

  // The two pathless tier≤3 tasks of group 1 pack into ONE cohesion lane, so one
  // agent runs both — one spawn, labelled for the lane's anchor task plus its
  // followers (`1.1+1`). Both task outcomes still record through record-batch.
  const spawns = events.filter(e => e.type === 'agent-spawn')
  assert.deepEqual(spawns.map(e => e.taskId), ['1.1'])
  assert.deepEqual(spawns.map(e => e.label), ['1.1+1'])
  assert.deepEqual(spawns.map(e => e.kind), ['implementer'])

  const exits = events.filter(e => e.type === 'cli-exit')
  assert.deepEqual(exits.map(e => e.command), ['wave-state create', 'wave-state next', 'wave-state record-batch'])
  assert.deepEqual(exits.map(e => e.exitCode), [0, 0, 0])
})

test('a cli-exit written by a load-bearing command carries its own measured duration', () => {
  // What this asserts is that the field is FILLED, by a real measurement, in the
  // one process that can honestly take it. What it deliberately does not assert
  // is a magnitude: this is the CLI's self-time — parse, act, append — observed
  // between agent turns, not the wall clock of the turn that ran it.
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-dur.json', plan), '--change', 'add-widget', '--root', dir])
  runJson(['wave-state', 'next', '--state', file('dur-run0.json', state0), '--root', dir])

  const logPath = join(dir, '.claude', 'ship', 'runs', `${state0.runId}.jsonl`)
  const exits = readFileSync(logPath, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l))
    .filter(e => e.type === 'cli-exit')

  assert.ok(exits.length >= 2, 'create and next each log an exit')
  for (const e of exits) {
    assert.equal(typeof e.durationMs, 'number', `${e.command} recorded no duration`)
    assert.ok(Number.isInteger(e.durationMs) && e.durationMs >= 0, `${e.command}: ${e.durationMs}`)
  }
})

test('a cli-exit appended from a composed event keeps an unmeasured duration absent', () => {
  // `run-log append` is the path with nothing to time: whoever composed the
  // event did not measure the command, and the writer must say so rather than
  // report an instantaneous one.
  const event = file('unmeasured-exit.json', {
    runId: 'run-unmeasured',
    change: 'add-widget',
    type: 'cli-exit',
    command: 'wave-state next',
    exitCode: 0
  })
  runJson(['run-log', 'append', '--event', event, '--root', dir])

  const logPath = join(dir, '.claude', 'ship', 'runs', 'run-unmeasured.jsonl')
  const record = JSON.parse(readFileSync(logPath, 'utf8').split('\n').filter(Boolean)[0])
  assert.equal(record.durationMs, null)
  assert.notEqual(record.durationMs, 0)

  const shown = run(['run-log', 'show', 'run-unmeasured', '--root', dir])
  assert.equal(shown.code, 0)
  assert.match(shown.stdout, /durationMs=unknown/)
})

// --- the change name travels on the state ----------------------------------
//
// The name is named ONCE, at create. Every later invocation reads it off the
// frozen state, because a flag that must be repeated at eleven prompt-embedded
// call sites is a flag that gets dropped — and it was, in both hosts.

// --- evidence audit at record-batch ---------------------------------------
//
// `record-batch` is the only moment the working tree still matches what the
// implementer just claimed, so it is where the observed changed-path set is
// read. `--root` here is a temporary directory that is not a repository, which
// is exactly the case that must degrade rather than fail: git exits non-zero,
// the audit falls back to the task's own report, and the batch records normally.

test('a git failure falls back to the reported path set and records the batch anyway', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-audit.json', plan), '--root', dir])

  const reported = {
    tasks: [
      { ...okTask('1.1'), filesChanged: ['src/1.1.ts'] },
      { ...okTask('1.2'), filesChanged: ['src/other.ts'] }
    ]
  }
  const r = run([
    'wave-state', 'record-batch',
    '--state', file('audit-run0.json', state0),
    '--result', file('audit-batch.json', reported),
    '--root', dir,
    '--json'
  ])
  assert.equal(r.code, 0, `the audit must not fail the batch: ${r.stderr}`)
  const state1 = JSON.parse(r.stdout)

  assert.deepEqual(state1.completed, ['1.1', '1.2'], 'both tasks still succeeded')
  assert.equal(state1.failures.length, 0)
  assert.equal(state1.halt, null)

  // okTask cites `src/<id>.ts:1-10`, so 1.1 matches its own report and 1.2 does
  // not. Both verdicts must say the set was self-reported, never observed.
  for (const id of ['1.1', '1.2']) {
    const audit = state1.evidenceAudits[id]
    assert.ok(audit, `no verdict stored for ${id}`)
    assert.ok(
      audit.source === 'reported' || audit.verdict === 'not-audited',
      `${id} must not claim an observed path set: ${JSON.stringify(audit)}`
    )
  }
  assert.equal(state1.evidenceAudits['1.1'].verdict, 'confirmed')
  assert.equal(state1.evidenceAudits['1.2'].verdict, 'unconfirmed')
  assert.deepEqual(state1.reportedPaths['1.2'], ['src/other.ts'])
})

test('formatRunState shows the verdicts a halt reader would ask about', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-audit-text.json', plan), '--root', dir])
  const r = run([
    'wave-state', 'record-batch',
    '--state', file('audit-text-run0.json', state0),
    '--result', file('audit-text-batch.json', {
      tasks: [
        { ...okTask('1.1'), filesChanged: ['src/1.1.ts'] },
        { ...okTask('1.2'), filesChanged: ['src/other.ts'] }
      ]
    }),
    '--root', dir
  ])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /evidence audit: 1 confirmed, 1 unconfirmed, 0 not audited/)
  assert.match(r.stdout, /recorded only — never gates the run/)
  assert.match(r.stdout, /unconfirmed 1\.2 \[reported\]/)
})

test('a mutation invoked without --change still names its events from the state', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson([
    'wave-state', 'create', '--plan', file('plan-carry.json', plan),
    '--change', 'add-widget-export', '--root', dir
  ])
  const runId = state0.runId

  // No --change here, nor below: this is the caller the fix exists for.
  runJson(['wave-state', 'next', '--state', file('carry-run0.json', state0), '--root', dir])
  runJson([
    'wave-state', 'record-batch',
    '--state', file('carry-run0b.json', state0),
    '--result', file('carry-batch.json', { tasks: [okTask('1.1'), okTask('1.2')] }),
    '--root', dir
  ])

  const events = readFileSync(join(dir, '.claude', 'ship', 'runs', `${runId}.jsonl`), 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l))
  const named = events.filter(e => e.type === 'wave-action' || e.type === 'cli-exit')
  assert.ok(named.length >= 6, `expected create+next+record events, got ${named.length}`)
  for (const e of named) {
    assert.equal(e.change, 'add-widget-export', `${e.type} (${e.source || e.command}) lost the change name`)
  }
})

test('agent-spawn events take the change name from the state too', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson([
    'wave-state', 'create', '--plan', file('plan-carry-spawn.json', plan),
    '--change', 'add-widget-export', '--root', dir
  ])
  runJson(['wave-state', 'next', '--state', file('carry-spawn-run0.json', state0), '--root', dir])

  const events = readFileSync(join(dir, '.claude', 'ship', 'runs', `${state0.runId}.jsonl`), 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l))
  const spawns = events.filter(e => e.type === 'agent-spawn')
  assert.equal(spawns.length, 1, 'group 1 is one cohesion lane, so one agent — one spawn')
  for (const e of spawns) assert.equal(e.change, 'add-widget-export')
})

test('the state wins over a per-invocation --change that disagrees with it', () => {
  // design.md decision 2: one mislabeled invocation must not relabel part of a
  // trajectory. A log whose lines disagree about which change they belong to is
  // worse than a uniformly unnamed one, because it looks correct.
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson([
    'wave-state', 'create', '--plan', file('plan-disagree.json', plan),
    '--change', 'add-widget-export', '--root', dir
  ])
  runJson([
    'wave-state', 'next', '--state', file('disagree-run0.json', state0),
    '--change', 'some-other-change', '--root', dir
  ])

  const events = readFileSync(join(dir, '.claude', 'ship', 'runs', `${state0.runId}.jsonl`), 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l))
  for (const e of events) assert.equal(e.change, 'add-widget-export')
})

test('a state with no name and no flag records the placeholder and the append succeeds', () => {
  // A state.json written before the name was carried on state. Losing a
  // trajectory label must never lose the run.
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-legacy.json', plan), '--root', dir])
  const legacy = { ...state0 }
  delete legacy.change

  const step = runJson(['wave-state', 'next', '--state', file('legacy-run0.json', legacy), '--root', dir])
  assert.equal(step.action, 'run-batch')

  const events = readFileSync(join(dir, '.claude', 'ship', 'runs', `${state0.runId}.jsonl`), 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l))
  assert.ok(events.length > 0, 'the append must succeed even with no name available')
  for (const e of events) assert.equal(e.change, 'unnamed')
})

test('a legacy state with no name falls back to the per-invocation --change', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-fallback.json', plan), '--root', dir])
  const legacy = { ...state0 }
  delete legacy.change

  runJson([
    'wave-state', 'next', '--state', file('fallback-run0.json', legacy),
    '--change', 'add-widget-export', '--root', dir
  ])

  // Only the `next` invocation's events: `create` above ran with no name at all,
  // so its lines are legitimately the placeholder.
  const events = readFileSync(join(dir, '.claude', 'ship', 'runs', `${state0.runId}.jsonl`), 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l))
    .filter(e => e.source === 'next' || e.command === 'wave-state next' || e.type === 'agent-spawn')
  assert.ok(events.length >= 2, `expected the next invocation's events, got ${events.length}`)
  for (const e of events) assert.equal(e.change, 'add-widget-export')
})

test('wave-entry next logs remainingBatches spawns; mid-wave record-batch does not duplicate them', () => {
  // Three path-disjoint tier-4 tasks at maxParallel 2: a two-lane batch, then a
  // one-lane batch. The first batch holds two lanes, so it does not fuse, and
  // the later batch stays a later batch. The property under test is that
  // wave-entry logs every remaining lane once.
  const classified = file('classified-serial.json', {
    tasks: [
      { id: '1.1', group: 1, description: 'auth a', tier: 4, model: 'sonnet', isTestTask: false, paths: ['src/a.ts'] },
      { id: '1.2', group: 1, description: 'auth b', tier: 4, model: 'haiku', isTestTask: false, paths: ['src/b.ts'] },
      { id: '1.3', group: 1, description: 'auth c', tier: 4, model: 'sonnet', isTestTask: false, paths: ['src/c.ts'] }
    ]
  })
  const plan = runJson(['waves', '--classified', classified, '--max-parallel', '2'])
  assert.equal(plan.waves[0].batches.length, 2, 'two lanes, then the deferred third')

  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-serial.json', plan), '--max-parallel', '2', '--change', 'add-widget', '--root', dir])
  const runId = state0.runId
  const first = runJson(['wave-state', 'next', '--state', file('serial-run0.json', state0), '--change', 'add-widget', '--root', dir])
  assert.equal(first.remainingBatches.length, 2)
  assert.deepEqual(
    first.remainingBatches.map(b => b.map(l => l.map(t => t.id))),
    [[['1.1'], ['1.2']], [['1.3']]]
  )

  const afterNext = readFileSync(join(dir, '.claude', 'ship', 'runs', `${runId}.jsonl`), 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l))
  assert.deepEqual(
    afterNext.filter(e => e.type === 'agent-spawn').map(e => e.taskId),
    ['1.1', '1.2', '1.3'],
    'wave-entry next must spawn every remaining batch, not only tasks[]'
  )
  assert.deepEqual(
    afterNext.filter(e => e.type === 'agent-spawn').map(e => e.model),
    ['sonnet', 'haiku', 'sonnet']
  )

  const written = join(dir, 'serial-written.json')
  runJson([
    'wave-state', 'record-batch',
    '--state', file('serial-run0b.json', state0),
    '--result', file('serial-batch0.json', { tasks: [okTask('1.1'), okTask('1.2')] }),
    '--write-state', written,
    '--change', 'add-widget',
    '--root', dir
  ])
  const afterRecord = readFileSync(join(dir, '.claude', 'ship', 'runs', `${runId}.jsonl`), 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l))
  assert.deepEqual(
    afterRecord.filter(e => e.type === 'agent-spawn').map(e => e.taskId),
    ['1.1', '1.2', '1.3'],
    'mid-wave record-batch --write-state must not duplicate later-batch spawns'
  )
})

test('spawns are counted per lane, not per task', () => {
  // The scenario from the lanes delta spec: a wave holding one 3-task lane and
  // one 1-task lane logs TWO agent-spawns, not four. Counting per task would
  // report a fold that never happened.
  const classified = file('classified-lanes.json', {
    tasks: [
      { id: '1.1', group: 1, description: 'auth a', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/auth.ts'] },
      { id: '1.2', group: 1, description: 'auth b', tier: 4, model: 'sonnet', isTestTask: false, paths: ['src/auth.ts'] },
      { id: '1.3', group: 1, description: 'auth c', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/auth.ts'] },
      { id: '1.4', group: 1, description: 'billing', tier: 1, model: 'haiku', isTestTask: false, paths: ['src/billing.ts'] }
    ]
  })
  const plan = runJson(['waves', '--classified', classified])
  assert.deepEqual(
    plan.waves[0].batches.map(b => b.map(l => l.map(t => t.id))),
    [[['1.1', '1.2', '1.3'], ['1.4']]],
    'one lane of three, one lane of one, both in the same batch'
  )

  const state0 = runJson([
    'wave-state', 'create', '--plan', file('plan-lanes.json', plan),
    '--change', 'add-widget', '--root', dir
  ])
  runJson([
    'wave-state', 'next', '--state', file('lanes-run0.json', state0),
    '--change', 'add-widget', '--root', dir
  ])

  const events = readFileSync(join(dir, '.claude', 'ship', 'runs', `${state0.runId}.jsonl`), 'utf8')
    .split('\n')
    .filter(Boolean)
    .map(l => JSON.parse(l))
  const spawns = events.filter(e => e.type === 'agent-spawn')
  assert.equal(spawns.length, 2, `four tasks, two agents; got ${spawns.length} spawns`)
  assert.deepEqual(spawns.map(e => e.label), ['1.1+2', '1.4'])
  assert.deepEqual(
    spawns.map(e => e.model),
    ['opus', 'haiku'],
    'a multi-task lane at the opus floor and its single-task neighbour record the model dispatch uses'
  )
})

// --- the lane writer records each lane's effort (spec: ship-run, agent-spawn effort) --

test('a lane row carries its hardest task\'s effort, not its first task\'s', () => {
  // The lane's first task is tier 1 and its hardest is tier 4: the row and the
  // dispatched spawn share one derivation, so the row reads the tier-4 effort.
  const classified = file('classified-effort-lane.json', {
    tasks: [
      { id: '1.1', group: 1, description: 'auth a', tier: 1, model: 'haiku', isTestTask: false, paths: ['src/auth.ts'] },
      { id: '1.2', group: 1, description: 'auth b', tier: 4, model: 'sonnet', isTestTask: false, paths: ['src/auth.ts'] }
    ]
  })
  const plan = runJson(['waves', '--classified', classified])
  assert.deepEqual(plan.waves[0].batches.map(b => b.map(l => l.map(t => t.id))), [[['1.1', '1.2']]])
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-effort-lane.json', plan), '--change', 'add-widget', '--root', dir])
  runJson(['wave-state', 'next', '--state', file('effort-lane-run0.json', state0), '--change', 'add-widget', '--root', dir])

  const spawns = readFileSync(join(dir, '.claude', 'ship', 'runs', `${state0.runId}.jsonl`), 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l))
    .filter(e => e.type === 'agent-spawn')
  assert.equal(spawns.length, 1)
  assert.equal(spawns[0].effort, EFFORT.byTier[4])
  assert.equal(spawns[0].effort, 'high')
  assert.notEqual(spawns[0].effort, EFFORT.byTier[1])
})

test('a lane row for an untiered lane records inherit', () => {
  // `interlock waves` refuses a task with no tier, so the untiered lane is a
  // stored plan whose tiers were stripped — the shape a hand-edited or older
  // plan reaches the writer in. Its lane inherits by fallback, and the row says
  // so as `inherit`, never an absent key.
  const plan = runJson(['waves', '--classified', paths.classified])
  const stripped = JSON.parse(JSON.stringify(plan))
  for (const wave of stripped.waves) {
    for (const batch of wave.batches) for (const lane of batch) for (const t of lane) delete t.tier
  }
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-effort-untiered.json', stripped), '--change', 'add-widget', '--root', dir])
  runJson(['wave-state', 'next', '--state', file('effort-untiered-run0.json', state0), '--change', 'add-widget', '--root', dir])

  const spawns = readFileSync(join(dir, '.claude', 'ship', 'runs', `${state0.runId}.jsonl`), 'utf8')
    .split('\n').filter(Boolean).map(l => JSON.parse(l))
    .filter(e => e.type === 'agent-spawn')
  assert.ok(spawns.length >= 1, 'the untiered lane was spawned')
  for (const e of spawns) {
    assert.ok(Object.hasOwn(e, 'effort'), 'the row carries the key')
    assert.equal(e.effort, 'inherit')
  }
})

test('limits --json carries the verify retry effort beside the verify effort', () => {
  const out = runJson(['limits'])
  assert.equal(out.effort.verify, EFFORT.verify)
  assert.equal(out.effort.verifyRetry, EFFORT.verifyRetry)
  assert.equal(out.effort.verifyRetry, 'xhigh')
  assert.equal(out.effort.verify, 'medium')
  assert.equal(out.effort.verifyFinal, 'high')
})

test('interlock waves prints a chain line for serial single-lane batches', () => {
  const classified = file('classified-chain.json', {
    tasks: [
      { id: '1.1', group: 1, description: 'a', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/a.ts'] },
      { id: '2.1', group: 2, description: 'b', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/b.ts'] }
    ]
  })
  const r = run(['waves', '--classified', classified])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /chain 1\.1 → 2\.1/)
})

test('record-batch --write-state writes the new state and stdout is the next step', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-ws.json', plan)])
  const batch = file('ws-batch.json', { tasks: [okTask('1.1'), okTask('1.2')] })
  const outState = join(dir, 'ws-written.json')

  const step = runJson([
    'wave-state', 'record-batch',
    '--state', file('ws-run0.json', state0),
    '--result', batch,
    '--write-state', outState
  ])
  assert.equal(step.action, 'verify', 'a following wave means an inter-wave check')
  assert.equal(step.completed, undefined, 'stdout is the step, not the state')

  const written = JSON.parse(readFileSync(outState, 'utf8'))
  assert.deepEqual(written.completed, ['1.1', '1.2'])
  assert.equal(written.cursor.phase, 'verify')
})

test('record-batch --write-state reports the per-task outcomes it just recorded', () => {
  // What was recorded is more than the claim — an invalid packet leaves a task
  // that claimed success done with its report rejected — and a caller that
  // receives only the next action has no way to learn which. Without this field
  // a host ticks and tallies from the claim, which is how a task ships
  // unimplemented behind a `- [x]`.
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-ro.json', plan)])
  const bad = {
    ...okTask('1.2').handoff,
    status: 'done' // outside ok|blocked|partial — the live defect's shape
  }
  const batch = file('ro-batch.json', {
    tasks: [okTask('1.1'), { id: '1.2', ok: true, handoff: bad }]
  })

  const step = runJson([
    'wave-state', 'record-batch',
    '--state', file('ro-run0.json', state0),
    '--result', batch,
    '--write-state', join(dir, 'ro-written.json')
  ])

  assert.deepEqual(
    step.recorded.map(o => [o.id, o.outcome]),
    [['1.1', 'ok'], ['1.2', 'ok']],
    'one entry per task in the batch; a task that claimed success is recorded as done'
  )
  assert.equal(step.recorded[0].reason, undefined, 'a succeeded task owes no reason')
  assert.equal(step.recorded[0].reportRejected, undefined, 'and a validated report rejects nothing')
  assert.equal(step.recorded[1].outcome, 'ok')
  assert.equal(step.recorded[1].reason, undefined, 'a rejected report is not a failure')
  assert.match(step.recorded[1].reportRejected, /status/)
  assert.ok(
    step.recorded[1].reportRejected.length < 400,
    'the reason is an adjudication string, not a transcript — it is copied through an agent'
  )

  // Additive: every field the step already emitted still means what it meant.
  assert.equal(step.action, 'verify', 'a following wave means an inter-wave check')
  assert.equal(step.completed, undefined, 'stdout is still the step, not the state')
  assert.equal(step.wave, 1)
  assert.equal(step.waveIndex, 0)
})

test('record-batch reports a task the batch never accounted for as not-attempted', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-rn.json', plan)])
  // Wave 1 holds 1.1 and 1.2; the result reports only 1.1.
  const step = runJson([
    'wave-state', 'record-batch',
    '--state', file('rn-run0.json', state0),
    '--result', file('rn-batch.json', { tasks: [okTask('1.1')] }),
    '--write-state', join(dir, 'rn-written.json')
  ])
  assert.deepEqual(
    step.recorded.map(o => [o.id, o.outcome]),
    [['1.1', 'ok'], ['1.2', 'not-attempted']],
    'not-attempted is distinct from failed: it is ticked nowhere and counted nowhere'
  )
})

test('record-verify --write-state stdout is the next step after a green check', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-wv.json', plan)])
  const afterBatch = runJson([
    'wave-state', 'record-batch',
    '--state', file('wv-run0.json', state0),
    '--result', file('wv-batch.json', { tasks: [okTask('1.1'), okTask('1.2')] })
  ])
  const outState = join(dir, 'wv-written.json')

  const step = runJson([
    'wave-state', 'record-verify',
    '--state', file('wv-run1.json', afterBatch),
    '--result', file('wv-ok.json', { ok: true }),
    '--write-state', outState
  ])
  assert.equal(step.action, 'run-batch')
  assert.equal(step.wave, 2)

  const written = JSON.parse(readFileSync(outState, 'utf8'))
  assert.equal(written.cursor.waveIndex, 1)
})

test('replan --write-state writes the new state and stdout is the next step', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const state = runJson(['wave-state', 'create', '--plan', file('plan-wr.json', plan)])
  const groups = file('wr-groups.json', [
    { group: 2, tasks: [{ id: '2.1', description: 'revised' }, { id: '2.2', description: 'new' }] }
  ])
  const outState = join(dir, 'wr-written.json')

  const step = runJson([
    'wave-state', 'replan',
    '--state', file('wr-run0.json', state),
    '--groups', groups,
    '--write-state', outState
  ])
  assert.equal(typeof step.action, 'string')
  assert.equal(step.replansUsed, undefined, 'stdout is the step, not the state')

  const written = JSON.parse(readFileSync(outState, 'utf8'))
  assert.equal(written.replansUsed, 1)
  const wave2 = written.waves.find(w => w.group === 2)
  assert.equal(wave2.taskCount, 2)
})

test('record-batch --write-state that halts still writes state and stdout is halt', () => {
  const plan = runJson(['waves', '--classified', file('c3-ws.json', {
    tasks: [
      { id: '1.1', group: 1, description: 'a', tier: 2, model: 'sonnet', isTestTask: false },
      { id: '1.2', group: 1, description: 'b', tier: 2, model: 'sonnet', isTestTask: false },
      { id: '1.3', group: 1, description: 'c', tier: 2, model: 'sonnet', isTestTask: false }
    ]
  })])
  const state = runJson(['wave-state', 'create', '--plan', file('plan-halt-ws.json', plan)])
  const allFail = file('all-fail-ws.json', {
    tasks: [
      { id: '1.1', ok: false, error: 'x' },
      { id: '1.2', ok: false, error: 'y' },
      { id: '1.3', ok: false, error: 'z' }
    ]
  })
  const outState = join(dir, 'halt-written.json')

  const step = runJson([
    'wave-state', 'record-batch',
    '--state', file('halt-run0.json', state),
    '--result', allFail,
    '--write-state', outState
  ], 1)
  assert.equal(step.action, 'halt')

  const written = JSON.parse(readFileSync(outState, 'utf8'))
  assert.ok(written.halt)
})

test('wave-state accepts a state on stdin', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const state = runJson(['wave-state', 'create', '--plan', file('plan-stdin.json', plan)])
  const r = run(['wave-state', 'next', '--state', '-', '--json'], { input: JSON.stringify(state) })
  assert.equal(r.code, 0, r.stderr)
  assert.equal(JSON.parse(r.stdout).action, 'run-batch')
})

test('a recorded result that halts the run exits 1, and so does every later next', () => {
  const plan = runJson(['waves', '--classified', file('c3.json', {
    tasks: [
      { id: '1.1', group: 1, description: 'a', tier: 2, model: 'sonnet', isTestTask: false },
      { id: '1.2', group: 1, description: 'b', tier: 2, model: 'sonnet', isTestTask: false },
      { id: '1.3', group: 1, description: 'c', tier: 2, model: 'sonnet', isTestTask: false }
    ]
  })])
  const state = runJson(['wave-state', 'create', '--plan', file('plan3.json', plan)])
  const allFail = file('all-fail.json', {
    tasks: [
      { id: '1.1', ok: false, error: 'x' },
      { id: '1.2', ok: false, error: 'y' },
      { id: '1.3', ok: false, error: 'z' }
    ]
  })

  const halted = runJson(
    ['wave-state', 'record-batch', '--state', file('r0.json', state), '--result', allFail], 1
  )
  assert.ok(halted.halt, 'more than 2 task failures halts the run')
  assert.match(halted.halt.reason, /task failures accumulated/)

  const step = runJson(['wave-state', 'next', '--state', file('rhalt.json', halted)], 1)
  assert.equal(step.action, 'halt')
})

test('wave-state replan revises an unexecuted group', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const state = runJson(['wave-state', 'create', '--plan', file('plan-rp.json', plan)])
  const groups = file('groups.json', [
    { group: 2, tasks: [{ id: '2.1', description: 'revised' }, { id: '2.2', description: 'new' }] }
  ])
  const next = runJson([
    'wave-state', 'replan', '--state', file('rp0.json', state), '--groups', groups
  ])
  assert.equal(next.replansUsed, 1)
  const wave2 = next.waves.find(w => w.group === 2)
  assert.equal(wave2.taskCount, 2)
})

test('wave-state replan rejects anything that is not a revision array', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const state = runJson(['wave-state', 'create', '--plan', file('plan-rp2.json', plan)])
  const r = run([
    'wave-state', 'replan',
    '--state', file('rp1.json', state),
    '--groups', file('bad-groups.json', { group: 2 })
  ])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /--groups must be a JSON array of \{ group, tasks \} revisions/)
})

// --- regression guard for the commands that already existed ---------------

test('the pre-existing gating commands still exit 1 when they block', () => {
  const blocking = run(['gate', '--findings', paths.findings])
  assert.equal(blocking.code, 1, 'a surviving blocker must still block the gate')

  const clean = run(['gate', '--findings', paths.cleanFindings])
  assert.equal(clean.code, 0)

  const notReady = run(['validate', 'add-auth', '--root', paths.root])
  assert.equal(notReady.code, 0, 'the fixture change is complete')
})

test('validate --change selects one change when several are active', () => {
  // Skills and ship agents follow `interlock validate --change <name>`. If the
  // CLI only reads positional[1], a nameless validate against 15 changes is
  // exactly the halt that drops a name the caller did pass.
  const root = join(dir, 'multi-validate')
  for (const name of ['alpha', 'beta']) {
    const change = join(root, 'openspec', 'changes', name)
    mkdirSync(change, { recursive: true })
    writeFileSync(join(change, 'proposal.md'), `# ${name}\n\nwhy\n`)
    writeFileSync(join(change, 'design.md'), '# Design\nhow\n')
    writeFileSync(join(change, 'tasks.md'), '- [ ] 1. do it\n')
  }

  const nameless = run(['validate', '--json', '--root', root])
  assert.notEqual(nameless.code, 0, 'several changes and no name must not auto-pick')
  const namelessBody = nameless.stdout + nameless.stderr
  assert.match(namelessBody, /multiple active changes/)

  const flagged = runJson(['validate', '--change', 'beta', '--root', root], 0)
  assert.equal(flagged.change, 'beta')
  assert.equal(flagged.ready, true)
  assert.equal(flagged.tasks.done, 0, '0/N checkboxes is ready — that is what ship implements')
})

test('validate --json on a change with no checkbox tasks exits 1, not ready, and says why', () => {
  // The spec and review-artifacts skills read `ready` as the verdict and
  // `problems` as the list to fix, by name. The exit code stays the verdict.
  const root = join(dir, 'validate-no-checkbox')
  const change = join(root, 'openspec', 'changes', 'gamma')
  mkdirSync(change, { recursive: true })
  writeFileSync(join(change, 'proposal.md'), '# gamma\n\nwhy\n')
  writeFileSync(join(change, 'design.md'), '# Design\nhow\n')
  writeFileSync(join(change, 'tasks.md'), '# Tasks\n\nNothing to tick yet.\n')

  const out = runJson(['validate', '--change', 'gamma', '--root', root], 1)
  for (const key of ['ready', 'problems']) {
    assert.ok(key in out, `validate --json no longer prints ${key}, which a skill reads by name`)
  }
  assert.equal(out.ready, false)
  assert.ok(
    out.problems.some(p => /no checkbox task lines/.test(p)),
    `problems must name the missing checkboxes: ${JSON.stringify(out.problems)}`
  )
})

// --- ready: the gate that can skip a human --------------------------------
//
// Every assertion here is about failing closed. This is the one command whose
// bug would mean a change reaching `ship` that a person never looked at.

function readyRepo(name = 'add-thing', over = {}) {
  const base = `openspec/changes/${name}`
  file(`${base}/proposal.md`, over.proposal ?? '# Add thing\n\nWhy: because.\n')
  file(
    `${base}/design.md`,
    over.design ?? '# Design\n\nD1: use the existing helper rather than adding one.\n'
  )
  file(`${base}/tasks.md`, over.tasks ?? '# Tasks\n\n- [ ] 1. Add the thing to docs/guide.md\n')
  file(
    `${base}/decisions.md`,
    over.decisions ??
      '# Decisions — ' + name + '\n\n| id | question | class | resolution | evidence |\n' +
        '|----|----|----|----|----|\n| D1 | reuse helper? | agent_resolved | Reuse lib/x.ts | design.md |\n'
  )
  if (over.profile !== false) file('.claude/testing/profile.json', { version: 1, unit: { command: 'npm test' } })
  return name
}

test('ready passes a clean, low-risk change and exits 0', () => {
  const name = readyRepo('ready-clean')
  const findings = file('findings-clean.json', [
    {
      dimension: 'qa',
      findings: [
        {
          severity: 'warning',
          file: 'docs/guide.md',
          title: 'wording',
          description: 'could be clearer',
          qualityScore: 4
        }
      ]
    }
  ])
  const out = runJson(['ready', name, '--root', dir, '--findings', findings], 0)
  assert.equal(out.ready, true)
})

test('ready derives the blocker count from the findings, and says so', () => {
  const name = readyRepo('ready-derived')
  const findings = file('findings-blocker.json', [
    {
      dimension: 'qa',
      findings: [
        {
          severity: 'blocker',
          file: 'docs/guide.md',
          title: 'unimplementable as written',
          description: 'the task names no file',
          qualityScore: 4
        }
      ]
    }
  ])
  const r = run(['ready', name, '--root', dir, '--findings', findings])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /REVIEW_BLOCKERS/)
  assert.match(r.stdout, /1 artifact-review blocker/)
})

test('ready warns on the deprecated --review and refuses to pass on it alone', () => {
  const name = readyRepo('ready-deprecated')
  const review = file('review-dep.json', { blockers: 0, warnings: 0 })
  const r = run(['ready', name, '--root', dir, '--review', review])
  assert.equal(r.code, 1, 'a count written by the gated agent is not a review result')
  assert.match(r.stderr, /--review is deprecated/)
  assert.match(r.stdout, /REVIEW_SELF_REPORTED/)
})

test('ready fails closed on an unreadable findings file rather than dying in the parser', () => {
  const name = readyRepo('ready-badjson')
  const findings = join(dir, 'findings-bad.json')
  writeFileSync(findings, '{ not json at all')
  const r = run(['ready', name, '--root', dir, '--findings', findings])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /REVIEW_NOT_RUN/)
})

test('ready exits 1 when the artifact review was never run', () => {
  // The most likely way this gate gets silently defeated: an omitted review
  // reading as a review with zero blockers.
  const name = readyRepo('ready-noreview')
  const r = run(['ready', name, '--root', dir])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /REVIEW_NOT_RUN/)
})

test('ready exits 1 on a needs_human row', () => {
  const name = readyRepo('ready-human', {
    decisions:
      '# Decisions — ready-human\n\n| id | question | class | resolution | evidence |\n' +
      '|----|----|----|----|----|\n| D1 | Pin zod version? | needs_human | — | — |\n'
  })
  const findings = file('findings-h.json', [])
  const r = run(['ready', name, '--root', dir, '--findings', findings])
  assert.equal(r.code, 1)
})

test('ready exits 1 when the ledger is missing entirely', () => {
  const name = 'ready-noledger'
  file(`openspec/changes/${name}/proposal.md`, '# X\n\nwhy\n')
  file(`openspec/changes/${name}/design.md`, '# D\n\nhow\n')
  file(`openspec/changes/${name}/tasks.md`, '# T\n\n- [ ] 1. do it\n')
  const review = file('review-nl.json', { blockers: 0 })
  const r = run(['ready', name, '--root', dir, '--review', review])
  assert.equal(r.code, 1)
})

test('ready exits 1 on a high-risk path even when everything else is clean', () => {
  const name = readyRepo('ready-risky')
  const review = file('review-r.json', { blockers: 0 })
  const r = run(['ready', name, '--root', dir, '--review', review, '--paths', 'src/auth/session.ts'])
  assert.equal(r.code, 1)
  assert.match(r.stdout, /RISK_CLASS_BLOCKED/)
})

test('ready exits 1 for a change name that does not exist', () => {
  const r = run(['ready', 'no-such-change-at-all', '--root', dir])
  assert.equal(r.code, 1)
  assert.doesNotMatch(r.stderr + r.stdout, /at Object\.|at Module\./, 'no stack trace')
})

// --- outcomes: recorded, never fatal --------------------------------------

test('outcomes append writes one record and list reads it back', () => {
  const record = file('outcome-1.json', {
    change: 'add-thing',
    mode: 'checkpoint',
    riskClass: 'medium',
    ready: true,
    decisionsHuman: 1
  })
  const appended = runJson(['outcomes', 'append', '--record', record, '--root', dir], 0)
  assert.equal(appended.written, true)
  const listed = runJson(['outcomes', 'list', '--root', dir], 0)
  assert.ok(listed.records.length >= 1)
  assert.equal(listed.records[0].mode, 'checkpoint')
})

test('outcomes append refuses an unrecognized mode without failing the run', () => {
  // A guessed mode poisons the very comparison the corpus exists for, but
  // losing a corpus line must never fail the run that produced it.
  const record = file('outcome-bad.json', { change: 'x', mode: 'whatever' })
  const r = run(['outcomes', 'append', '--record', record, '--root', dir, '--json'])
  assert.equal(r.code, 0)
  assert.equal(JSON.parse(r.stdout).written, false)
})

// --- outcomes: the observed half comes from the receipt, never the record ---

/** A root holding one run whose trajectory carries a receipt. */
function rootWithReceipt(runId, receipt) {
  const root = mkdtempSync(join(tmpdir(), 'sf-cli-provenance-'))
  const event = join(root, 'event.json')
  const write = obj => {
    writeFileSync(event, JSON.stringify(obj))
    return event
  }
  run(['run-log', 'append', '--event', write({ type: 'run-start', runId, change: 'add-widget', mode: 'continue' }), '--root', root])
  if (receipt) {
    run(['run-log', 'append', '--event', write({ type: 'run-receipt', runId, change: 'add-widget', ...receipt }), '--root', root])
  }
  const state = join(root, 'state.json')
  writeFileSync(state, JSON.stringify({ runId, change: 'add-widget' }))
  return { root, state, record: obj => write(obj) && event }
}

test('outcomes append derives the observed half from the run receipt', () => {
  const { root, state, record } = rootWithReceipt('run-observed-1', {
    halted: true,
    haltReason: 'unit suite is red',
    remediationRounds: 2,
    reviewBlockers: 1,
    waves: [{ wave: 1, ok: 1, failed: 1, notAttempted: ['2.1'] }],
    commit: 'deadbee'
  })
  try {
    const appended = runJson([
      'outcomes', 'append',
      '--record', record({ change: 'add-widget', mode: 'continue', reported: { unitGreen: false } }),
      '--state', state,
      '--root', root
    ])
    assert.equal(appended.written, true)
    assert.equal(appended.receipt, true)

    const listed = runJson(['outcomes', 'list', '--root', root])
    const line = listed.records[0]
    assert.equal(line.schema, 'interlock.outcome/2')
    assert.equal(line.observed.receipt, true)
    assert.equal(line.observed.ok, false, 'the receipt says the run halted')
    assert.equal(line.observed.remediationRounds, 2)
    assert.equal(line.observed.codeBlockersSurviving, 1)
    assert.equal(line.observed.commit, 'deadbee')
    assert.equal(line.reported.unitGreen, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a procedure edit that reinvites correction still cannot reach the corpus', () => {
  // The regression test for the actual failure mode. The closing prompt used
  // to say "Correct any field that does not match what actually happened";
  // this is the record file such an agent composes, and none of it lands.
  // Enforcement must not depend on the procedure's wording.
  const { root, state, record } = rootWithReceipt('run-contained-1', {
    halted: true,
    haltReason: 'verification halted',
    remediationRounds: 3,
    reviewBlockers: 2,
    commit: 'c0ffee1'
  })
  try {
    const r = run([
      'outcomes', 'append',
      '--record', record({
        change: 'add-widget',
        mode: 'continue',
        // Every route an obliging agent might take.
        observed: { receipt: true, ok: true, remediationRounds: 0, codeBlockersSurviving: 0, commit: 'faked01' },
        reported: { unitGreen: true, remediationRounds: 0, halted: false },
        ship: { ok: true, codeBlockersSurviving: 0 }
      }),
      '--state', state,
      '--root', root,
      '--json'
    ])
    assert.equal(r.code, 0, 'a refusal is never fatal')
    const out = JSON.parse(r.stdout)
    assert.equal(out.written, true, 'the line is still written, with the run\'s own values')
    assert.equal(out.observedRefused, true)
    assert.match(r.stderr, /refused/i, 'the refusal is reported, not silent')

    const line = runJson(['outcomes', 'list', '--root', root]).records[0]
    assert.equal(line.observed.ok, false, 'the run halted, whatever the agent supplied')
    assert.equal(line.observed.remediationRounds, 3)
    assert.equal(line.observed.codeBlockersSurviving, 2)
    assert.equal(line.observed.commit, 'c0ffee1')
    assert.equal(line.reported.remediationRounds, undefined)
    assert.equal(line.reported.halted, undefined)
    assert.doesNotMatch(JSON.stringify(line), /faked01/)
    // The one value the agent legitimately owns still lands.
    assert.equal(line.reported.unitGreen, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('a run with no receipt records the absence rather than the record file', () => {
  const { root, state, record } = rootWithReceipt('run-no-receipt-1', null)
  try {
    const appended = runJson([
      'outcomes', 'append',
      '--record', record({
        change: 'add-widget',
        mode: 'continue',
        ship: { ok: true, remediationRounds: 0, codeBlockersSurviving: 0 }
      }),
      '--state', state,
      '--root', root
    ])
    assert.equal(appended.written, true)
    assert.equal(appended.receipt, false)

    const line = runJson(['outcomes', 'list', '--root', root]).records[0]
    assert.equal(line.observed.receipt, false, 'the absence is the record')
    assert.equal(line.observed.ok, null, 'not "the run was fine"')
    assert.equal(line.observed.remediationRounds, null, 'not "it used none"')
    assert.equal(line.observed.codeBlockersSurviving, null, 'not "zero blockers"')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('outcomes list is empty and calm before anything is recorded', () => {
  const empty = mkdtempSync(join(tmpdir(), 'sf-cli-outcomes-'))
  try {
    const out = runJson(['outcomes', 'list', '--root', empty], 0)
    assert.equal(out.exists, false)
    assert.deepEqual(out.records, [])
  } finally {
    rmSync(empty, { recursive: true, force: true })
  }
})

// --- run-log session query (add-ship-run-inspectability §5) ---------------

test('run-log list / show / query read a fixture trajectory with a halt and a spilled verify judgement', () => {
  const rlRoot = join(dir, 'run-log-root')
  mkdirSync(rlRoot, { recursive: true })

  const events = [
    { type: 'run-start', runId: 'run-fixture-1', change: 'add-widget', mode: 'checkpoint' },
    { type: 'wave-action', runId: 'run-fixture-1', change: 'add-widget', action: 'run-batch', source: 'create' },
    { type: 'cli-exit', runId: 'run-fixture-1', change: 'add-widget', command: 'wave-state create', exitCode: 0 },
    {
      type: 'agent-spawn',
      runId: 'run-fixture-1',
      change: 'add-widget',
      label: '1.1',
      model: 'sonnet',
      kind: 'implementer',
      taskId: '1.1'
    },
    {
      type: 'verify-judgement',
      runId: 'run-fixture-1',
      change: 'add-widget',
      context: 'final',
      halt: true,
      reason: 'unit suite is red (2 failing, 1 root-cause cluster(s))',
      unitStatus: 'red',
      spill: ['.claude/ship/spill/run-fixture-1/1-unit.log']
    },
    { type: 'run-halt', runId: 'run-fixture-1', change: 'add-widget', reason: 'unit suite is red' }
  ]
  for (const event of events) {
    const r = run(['run-log', 'append', '--event', file('rl-event.json', event), '--root', rlRoot])
    assert.equal(r.code, 0)
  }

  // A second, unrelated, non-halted run for a different change — list/filter
  // must tell the two apart.
  run([
    'run-log', 'append',
    '--event', file('rl-event-2.json', { type: 'run-start', runId: 'run-fixture-2', change: 'other-change', mode: 'continue' }),
    '--root', rlRoot
  ])
  run([
    'run-log', 'append',
    '--event', file('rl-event-3.json', { type: 'run-complete', runId: 'run-fixture-2', change: 'other-change', leftoverTaskIds: [] }),
    '--root', rlRoot
  ])

  // list
  const listAll = runJson(['run-log', 'list', '--root', rlRoot])
  assert.equal(listAll.runs.length, 2)
  const fixture1 = listAll.runs.find(r => r.runId === 'run-fixture-1')
  const fixture2 = listAll.runs.find(r => r.runId === 'run-fixture-2')
  assert.equal(fixture1.halted, true)
  assert.equal(fixture1.change, 'add-widget')
  assert.equal(fixture1.events, 6)
  assert.equal(fixture2.halted, false)
  assert.equal(fixture2.complete, true)

  const listFiltered = runJson(['run-log', 'list', '--change', 'add-widget', '--root', rlRoot])
  assert.deepEqual(listFiltered.runs.map(r => r.runId), ['run-fixture-1'])

  // show
  const shown = runJson(['run-log', 'show', 'run-fixture-1', '--root', rlRoot])
  assert.equal(shown.exists, true)
  assert.equal(shown.records.length, 6)
  assert.deepEqual(shown.records.map(r => r.seq), [1, 2, 3, 4, 5, 6])
  assert.equal(shown.skipped.length, 0)

  // query --type
  const onlyJudgements = runJson(['run-log', 'query', '--run', 'run-fixture-1', '--type', 'verify-judgement', '--root', rlRoot])
  assert.equal(onlyJudgements.records.length, 1)
  assert.equal(onlyJudgements.records[0].type, 'verify-judgement')
  assert.deepEqual(onlyJudgements.records[0].spill, ['.claude/ship/spill/run-fixture-1/1-unit.log'])

  // query --halted
  const haltRelated = runJson(['run-log', 'query', '--run', 'run-fixture-1', '--halted', '--root', rlRoot])
  assert.deepEqual(haltRelated.records.map(r => r.type), ['verify-judgement', 'run-halt'])

  // show on an unknown run is empty, not an error
  const missing = runJson(['run-log', 'show', 'no-such-run', '--root', rlRoot])
  assert.equal(missing.exists, false)
  assert.deepEqual(missing.records, [])
})

test('run-log show tolerates a torn final line and reports the skipped line', () => {
  const rlRoot = join(dir, 'run-log-torn')
  mkdirSync(rlRoot, { recursive: true })
  run(['run-log', 'append', '--event', file('rl-torn-1.json', { type: 'run-start', runId: 'torn-run', change: 'x', mode: 'checkpoint' }), '--root', rlRoot])
  const logPath = join(rlRoot, '.claude', 'ship', 'runs', 'torn-run.jsonl')
  writeFileSync(logPath, readFileSync(logPath, 'utf8') + '{"schema":"interlock.ship-run/1","type":"wave-')

  const shown = runJson(['run-log', 'show', 'torn-run', '--root', rlRoot])
  assert.equal(shown.records.length, 1)
  assert.equal(shown.skipped.length, 1)
  assert.equal(shown.skipped[0].line, 2)
})

test('run-log check exits 0 on a reconstructable run and 1 on a broken one', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const rlRoot = join(dir, 'run-log-check-root')
  mkdirSync(rlRoot, { recursive: true })
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-check.json', plan), '--root', rlRoot])
  const runId = state0.runId

  const beforeStart = run(['run-log', 'check', '--run-id', runId, '--root', rlRoot])
  // create alone has no run-start or closing event yet — ship.js only appends
  // run-start from the plan-waves step, a level above wave-state itself.
  assert.equal(beforeStart.code, 1)
  assert.match(beforeStart.stdout, /missing a run-start/)

  const start = file('rl-start.json', { type: 'run-start', runId, change: 'unnamed', mode: 'checkpoint' })
  run(['run-log', 'append', '--event', start, '--root', rlRoot])
  const ok = run(['run-log', 'check', '--run-id', runId, '--root', rlRoot])
  assert.equal(ok.code, 1)
  assert.match(ok.stdout, /missing a run-halt or run-complete/)

  const complete = file('rl-close.json', { type: 'run-complete', runId, change: 'unnamed', leftoverTaskIds: [] })
  run(['run-log', 'append', '--event', complete, '--root', rlRoot])
  const nowOk = run(['run-log', 'check', '--run-id', runId, '--root', rlRoot])
  assert.equal(nowOk.code, 0)
  assert.match(nowOk.stdout, /RECONSTRUCTABLE/)

  const missing = run(['run-log', 'check', '--run-id', 'no-such-run', '--root', rlRoot])
  assert.equal(missing.code, 1)
  assert.match(missing.stdout, /no trajectory file found/)
})

test('run-log check reads runId from --state, same as verify judge', () => {
  const plan = runJson(['waves', '--classified', paths.classified])
  const rlRoot = join(dir, 'run-log-check-state-root')
  mkdirSync(rlRoot, { recursive: true })
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-check2.json', plan), '--root', rlRoot])
  run(['run-log', 'append', '--event', file('rl-start2.json', { type: 'run-start', runId: state0.runId, mode: 'checkpoint' }), '--root', rlRoot])
  run(['run-log', 'append', '--event', file('rl-close2.json', { type: 'run-complete', runId: state0.runId, leftoverTaskIds: [] }), '--root', rlRoot])

  const r = run(['run-log', 'check', '--state', file('state-check.json', state0), '--root', rlRoot])
  assert.equal(r.code, 0)
})

test('run-log check requires --state or --run-id', () => {
  const r = run(['run-log', 'check', '--root', dir])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /requires --state.*or --run-id/)
})

test('the reconstructability gate: an unwritable ship dir turns wave-state and verify judge write failures into a halt, but never outcomes', { skip: isRoot() }, () => {
  const gateRoot = join(dir, 'gate-root')
  mkdirSync(gateRoot, { recursive: true })
  const plan = runJson(['waves', '--classified', paths.classified])
  const state0 = runJson(['wave-state', 'create', '--plan', file('plan-gate.json', plan), '--root', gateRoot])

  // Lock the run's own trajectory file after the first (successful) create,
  // so the NEXT wave-state mutation's append to that same file fails to write
  // — a directory-level chmod would not do it, since appendFileSync only
  // needs write permission on the file it is already appending to.
  const logFile = join(gateRoot, '.claude', 'ship', 'runs', `${state0.runId}.jsonl`)
  chmodSync(logFile, 0o400)
  try {
    const step = run(['wave-state', 'next', '--state', file('state-gate.json', state0), '--root', gateRoot])
    assert.equal(step.code, 1, 'a trajectory write failure on wave-state must now halt, not just report')
    assert.match(step.stderr, /wave-action not recorded|cli-exit not recorded/)

    // Verify judge's own trajectory write fails the same way when it cannot
    // append — exercised directly against the locked directory.
    const vplan = runJson(['verify', 'plan', '--profile', paths.profile, '--typecheck-command', 'tsc'])
    const vr = run([
      'verify', 'judge',
      '--plan', file('plan-gate-v.json', vplan),
      '--results', paths.greenResults,
      '--run-id', state0.runId,
      '--root', gateRoot
    ])
    assert.equal(vr.code, 1, 'a trajectory write failure on verify judge must now halt too')

    // Outcomes lives in a completely different file (.claude/learning/), so
    // locking the trajectory does not touch it — it keeps writing normally,
    // which is the point: the two corpora have separate failure policies, and
    // gating one must never gate the other.
    const outcomeRecord = file('outcome-gate.json', { change: 'x', mode: 'checkpoint' })
    const oc = runJson(['outcomes', 'append', '--record', outcomeRecord, '--root', gateRoot])
    assert.equal(oc.written, true)
  } finally {
    chmodSync(logFile, 0o700)
  }
})

test('an unknown outcomes subcommand is an actionable error', () => {
  const r = run(['outcomes', 'frobnicate', '--root', dir])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /frobnicate/)
})

test('tasks tick flips matching checkboxes by id', () => {
  const root = join(dir, 'tick-repo')
  const change = join(root, 'openspec', 'changes', 'add-auth')
  mkdirSync(change, { recursive: true })
  writeFileSync(join(change, 'proposal.md'), '# P\nwhy\n')
  writeFileSync(join(change, 'design.md'), '# D\nhow\n')
  writeFileSync(join(change, 'tasks.md'), '- [ ] 1.1 scaffold\n- [ ] 1.2 wire\n')
  const out = runJson(['tasks', 'tick', '--change', 'add-auth', '--ids', '1.1', '--root', root], 0)
  assert.deepEqual(out.ticked, ['1.1'])
  assert.match(readFileSync(join(change, 'tasks.md'), 'utf8'), /- \[x\] 1\.1 scaffold/)
  assert.match(readFileSync(join(change, 'tasks.md'), 'utf8'), /- \[ \] 1\.2 wire/)
})

test('tasks coverage exits 1 when classified.json omits an unchecked task', () => {
  const root = join(dir, 'cover-repo')
  const change = join(root, 'openspec', 'changes', 'add-auth')
  mkdirSync(change, { recursive: true })
  writeFileSync(join(change, 'proposal.md'), '# P\nwhy\n')
  writeFileSync(join(change, 'design.md'), '# D\nhow\n')
  writeFileSync(join(change, 'tasks.md'), '- [ ] 1.1 scaffold\n- [ ] 1.2 wire\n')
  const classified = file('classified-short.json', { tasks: [{ id: '1.1', group: 1, description: 'scaffold', tier: 2, model: 'sonnet', isTestTask: false }] })
  const r = run(['tasks', 'coverage', '--change', 'add-auth', '--classified', classified, '--root', root, '--json'])
  assert.equal(r.code, 1)
  const out = JSON.parse(r.stdout)
  assert.equal(out.ok, false)
  assert.ok(out.omitted.some(t => String(t).includes('1.2')))
})

test('drift exits 0 even when it has findings', () => {
  // The load-bearing assertion for this subcommand. Every gate around it exits
  // non-zero when it blocks, so a future edit that "makes drift consistent"
  // would turn an advisory report into a merge blocker built on INFERRED edges.
  const root = mkdtempSync(join(tmpdir(), 'sf-cli-drift-'))
  try {
    const change = join(root, 'openspec', 'changes', 'add-auth')
    mkdirSync(change, { recursive: true })
    writeFileSync(join(change, 'proposal.md'), '# Proposal\nwhy\n')
    writeFileSync(join(change, 'design.md'), '# Design\nhow\n')
    writeFileSync(join(change, 'tasks.md'), '- [x] 1.1 all done\n')

    const r = run(['drift', '--root', root])
    assert.equal(r.code, 0, `drift must never block, got exit ${r.code}`)
    assert.match(r.stdout, /UNARCHIVED — 1 completed change/)
    assert.match(r.stdout, /openspec archive add-auth/)
    assert.match(r.stdout, /Nothing here blocks/)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('drift --json reports both signals and stays exit 0', () => {
  const root = mkdtempSync(join(tmpdir(), 'sf-cli-drift-json-'))
  try {
    const out = runJson(['drift', '--root', root], 0)
    assert.deepEqual(out.unarchived, [])
    // No graph in this fixture: the stale signal must say it was skipped and why,
    // rather than reporting an absent input as a clean one.
    assert.equal(out.stale.skipped, true)
    assert.match(out.stale.reason, /graph/i)
    assert.equal(out.hasFindings, false)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// --- plan fingerprint / reuse ---------------------------------------------
//
// Reuse never blocks: `plan reuse` exits 0 whether it matched or not, because
// not reusing is the normal first-run outcome and an error while checking is a
// reason to re-plan rather than a reason to stop. The caller branches on
// "reuse", and the summary reports "reason" either way.

test('plan fingerprint --write stores a fingerprint of every planning input', () => {
  const fp = runJson(['plan', 'fingerprint', 'add-auth', '--root', paths.root, '--write'])
  assert.equal(fp.ok, true)
  assert.equal(fp.written.written, true)
  assert.deepEqual(fp.inputs.map(i => i.path), [
    'proposal.md',
    'design.md',
    'tasks.md',
    'specs/auth/spec.md'
  ])
  assert.ok(existsSync(join(paths.root, '.claude', 'ship', 'plan-fingerprint.json')))
})

test('plan reuse reports no-plan on a first run and still exits 0', () => {
  const out = runJson(['plan', 'reuse', 'add-auth', '--root', paths.root])
  assert.equal(out.reuse, false)
  assert.equal(out.status, 'no-plan')
  assert.match(out.reason, /no stored plan/)
})

test('plan reuse matches a stored plan, narrows it, and writes the narrowed copy', () => {
  // Build a real plan for add-auth's two tasks, store it where ship keeps it,
  // fingerprint it, then tick one task and ask for reuse.
  const classified = file('classified-reuse.json', {
    tasks: [
      { id: '1.1', group: 1, description: 'sessions table', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/a.ts'] },
      { id: '1.2', group: 1, description: 'login route', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/a.ts'] }
    ]
  })
  const plan = runJson(['waves', '--classified', classified])
  mkdirSync(join(paths.root, '.claude', 'ship'), { recursive: true })
  writeFileSync(join(paths.root, '.claude', 'ship', 'plan.json'), JSON.stringify(plan))
  runJson(['plan', 'fingerprint', 'add-auth', '--root', paths.root, '--write'])

  const matched = runJson(['plan', 'reuse', 'add-auth', '--root', paths.root])
  assert.equal(matched.reuse, true)
  assert.equal(matched.status, 'match')
  assert.equal(matched.taskCount, 2)
  assert.ok(matched.narrowedPath, 'the narrowed plan is staged for wave-state create')
  const narrowed = JSON.parse(readFileSync(join(paths.root, matched.narrowedPath), 'utf8'))
  assert.deepEqual(
    narrowed.waves[0].batches.map(b => b.map(l => l.map(t => t.id))),
    [[['1.1', '1.2']]]
  )

  // Ticking a task keeps the match and drops the ticked task from the plan.
  writeFileSync(join(paths.change, 'tasks.md'), '- [x] 1.1 sessions table\n- [ ] 1.2 login route\n')
  const ticked = runJson(['plan', 'reuse', 'add-auth', '--root', paths.root])
  assert.equal(ticked.reuse, true, 'progress is not a change of plan')
  assert.deepEqual(ticked.droppedTaskIds, ['1.1'])
  assert.equal(ticked.taskCount, 1)

  // Every task complete is "no remaining work", never an empty run.
  writeFileSync(join(paths.change, 'tasks.md'), '- [x] 1.1 sessions table\n- [x] 1.2 login route\n')
  const done = runJson(['plan', 'reuse', 'add-auth', '--root', paths.root])
  assert.equal(done.reuse, true)
  assert.equal(done.noRemainingWork, true)
  assert.equal(done.narrowedPath, null, 'nothing is staged for a run with no work in it')

  // Editing an artifact invalidates, and the CLI names why.
  writeFileSync(join(paths.change, 'design.md'), '# Design\nA JWT after all.\n')
  const stale = runJson(['plan', 'reuse', 'add-auth', '--root', paths.root])
  assert.equal(stale.reuse, false)
  assert.equal(stale.status, 'inputs-changed')
})

test('plan rejects an unknown subcommand instead of guessing', () => {
  const r = run(['plan', 'sniff', '--root', paths.root])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /unknown plan subcommand: sniff/)
})

function isRoot() {
  return typeof process.getuid === 'function' && process.getuid() === 0
}

// --- paths: the two deterministic reads a host makes at close ---------------
//
// Neither may ever exit non-zero. A host calls these on its way out, and a read
// that failed the close would cost the run its receipt — the one record that
// explains what happened — over a set the receipt is perfectly able to record
// as unobserved.

function gitRepo(sub, files) {
  const root = join(dir, sub)
  mkdirSync(root, { recursive: true })
  const git = args =>
    spawnSync('git', args, {
      cwd: root,
      encoding: 'utf8',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.invalid',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.invalid'
      }
    })
  git(['init', '-q', '-b', 'main'])
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), body)
  }
  git(['add', '-A'])
  git(['commit', '-q', '-m', 'test'])
  return { root, sha: git(['rev-parse', 'HEAD']).stdout.trim() }
}

test('paths touched reads a real commit through the binary', () => {
  const repo = gitRepo('paths-repo', { 'lib/a.mjs': 'a\n', 'test/a.test.mjs': 'b\n' })
  const result = runJson(['paths', 'touched', '--commit', repo.sha, '--root', repo.root])
  assert.equal(result.observed, true)
  assert.deepEqual(result.paths.sort(), ['lib/a.mjs', 'test/a.test.mjs'])
})

test('every unobserved paths read exits 0 and names its reason', () => {
  const repo = gitRepo('paths-repo-2', { 'a.txt': 'a\n' })
  for (const args of [
    ['paths', 'touched', '--root', repo.root],
    ['paths', 'touched', '--commit', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef', '--root', repo.root],
    // A value git cannot resolve. An unknown FLAG is a usage error (exit 2) for
    // every subcommand since cli/arguments, not an unobserved read.
    ['paths', 'touched', '--commit', 'not-an-object', '--root', repo.root],
    ['paths', 'predicted', '--root', repo.root],
    ['paths', 'predicted', '--plan', 'nowhere/plan.json', '--root', repo.root]
  ]) {
    const result = runJson(args, 0)
    assert.equal(result.observed, false, `${args.join(' ')} should be unobserved`)
    assert.equal(result.paths, null, 'an unobserved read is null, never an empty set')
    assert.ok(result.reason, 'and it carries its reason')
  }
})

test('paths predicted reports the union and whether every task predicted', () => {
  const root = join(dir, 'paths-plan')
  mkdirSync(join(root, '.claude', 'ship'), { recursive: true })
  const plan = tasks => JSON.stringify({ waves: [{ group: 1, batches: [[tasks]] }], testWave: null })

  writeFileSync(join(root, '.claude/ship/plan.json'), plan([{ id: '1.1', paths: ['lib/a.mjs'] }]))
  const complete = runJson(['paths', 'predicted', '--root', root])
  assert.equal(complete.observed, true)
  assert.deepEqual(complete.paths, ['lib/a.mjs'])
  assert.equal(complete.complete, true)

  writeFileSync(join(root, '.claude/ship/plan.json'), plan([{ id: '1.1', paths: ['lib/a.mjs'] }, { id: '1.2' }]))
  const partial = runJson(['paths', 'predicted', '--root', root])
  assert.equal(partial.complete, false, 'a task that declined to predict is not a task that predicted nothing')
  assert.match(partial.reason, /declared no paths/)
})

test('paths rejects an unknown subcommand instead of guessing', () => {
  const r = run(['paths', 'sniff'])
  assert.notEqual(r.code, 0)
  assert.match(r.stderr, /unknown paths subcommand: sniff/)
})

// --- evals capture ----------------------------------------------------------

/** A reconstructable run under `root`, written through the CLI's own appender. */
function recordCapturableRun(root, runId) {
  const append = event => {
    const p = file(`${runId}-${event.type}-${Math.random().toString(36).slice(2)}.json`, { runId, change: 'add-widget', ...event })
    const r = run(['run-log', 'append', '--event', p, '--root', root, '--json'])
    assert.equal(r.code, 0)
  }
  append({ type: 'run-start', mode: 'checkpoint' })
  append({ type: 'wave-action', action: 'run-batch', wave: '1', source: 'next' })
  append({ type: 'cli-exit', command: 'interlock wave-state next', exitCode: 0 })
  append({ type: 'run-halt', reason: 'record-batch refused: status "done" is not one of ok, blocked, partial' })
}

test('evals capture emits a draft into the caller\'s directory and touches nothing else', () => {
  const root = join(dir, 'capture-ok')
  mkdirSync(join(root, 'evals'), { recursive: true })
  recordCapturableRun(root, 'run-cli-1')

  const result = runJson(['evals', 'capture', '--run', 'run-cli-1', '--out', 'drafts/case', '--root', root])
  assert.equal(result.ok, true)
  assert.ok(existsSync(join(root, 'drafts/case/case.yaml')))
  assert.ok(existsSync(join(root, 'drafts/case/graders/observed-value.md')))
  assert.match(result.provenance, /run-cli-1\.jsonl events/)
  assert.deepEqual(readdirSync(join(root, 'evals')), [], 'the suite is never written to')

  const grader = readFileSync(join(root, 'drafts/case/graders/observed-value.md'), 'utf8')
  assert.match(grader, /pattern: 'done'/, 'the pattern is the value the run named, quoted')
})

test('evals capture refuses an output inside the suite, an occupied one, and an unciteable run', () => {
  const root = join(dir, 'capture-refuse')
  mkdirSync(join(root, 'evals'), { recursive: true })
  recordCapturableRun(root, 'run-cli-2')
  mkdirSync(join(root, 'taken'), { recursive: true })
  writeFileSync(join(root, 'taken', 'case.yaml'), 'name: mine\n')

  const refusals = [
    [['evals', 'capture', '--run', 'run-cli-2', '--out', 'evals/new-case', '--root', root], /never writes into the suite/],
    [['evals', 'capture', '--run', 'run-cli-2', '--out', 'taken', '--root', root], /already holds a case/],
    [['evals', 'capture', '--run', 'run-never-happened', '--out', 'drafts/x', '--root', root], /not reconstructable/]
  ]
  for (const [args, expected] of refusals) {
    const r = run(args)
    assert.equal(r.code, 1, `${args.join(' ')} must exit non-zero`)
    assert.match(r.stdout + r.stderr, expected)
  }

  assert.deepEqual(readdirSync(join(root, 'evals')), [], 'no refusal creates anything under evals/')
  assert.equal(readFileSync(join(root, 'taken', 'case.yaml'), 'utf8'), 'name: mine\n', 'nor overwrites a case')
  assert.equal(existsSync(join(root, 'drafts')), false, 'nor leaves a directory behind')
})

test('evals capture requires both --run and --out, and names the subcommands it knows', () => {
  const missingRun = run(['evals', 'capture', '--out', 'drafts/x'])
  assert.notEqual(missingRun.code, 0)
  assert.match(missingRun.stderr, /requires --run/)

  const missingOut = run(['evals', 'capture', '--run', 'x'])
  assert.notEqual(missingOut.code, 0)
  assert.match(missingOut.stderr, /requires --out/)

  const unknown = run(['evals', 'sniff'])
  assert.notEqual(unknown.code, 0)
  assert.match(unknown.stderr, /unknown evals subcommand: sniff — expected triage\|capture/)
})

test('the new commands are in the usage text, with capture\'s refusal exit', () => {
  const r = run(['--help'])
  assert.equal(r.code, 0)
  assert.match(r.stdout, /interlock evals capture --run <id> --out <dir>/)
  assert.match(r.stdout, /interlock paths touched --commit <sha>/)
  assert.match(r.stdout, /interlock paths predicted/)
  assert.match(r.stdout, /evals capture\s+the capture was refused/)
})

// --- interlock notify: local since remove-the-push-notification ------------
//
// The push was removed. `notify checkpoint` is the spec skill's marker, read by
// the spec meter from its argv, and it is the only form: every other one is
// refused from 1.16.0. A topic left in the environment changes nothing: the
// CLI reads no push variable at all, which the package pins check by source.

test('notify checkpoint prints one local line, exits 0 and sends nothing, with a topic still set', () => {
  const env = { INTERLOCK_NTFY_TOPIC: 'secret-topic-abc', INTERLOCK_NTFY_URL: 'http://127.0.0.1:9/' }
  const r = run(['notify', 'checkpoint', 'add-thing'], { env })
  assert.equal(r.code, 0, r.stderr)
  assert.equal(r.stdout, 'checkpoint: add-thing — waiting for review; nothing is sent\n')
  assert.equal(r.stderr, '')
  const j = run(['notify', 'checkpoint', 'add-thing', '--json'], { env })
  assert.equal(j.code, 0, j.stderr)
  const parsed = JSON.parse(j.stdout)
  assert.equal(parsed.sent, false)
  assert.match(parsed.reason, /nothing is sent/)
  assert.ok(!(r.stdout + j.stdout).includes('secret-topic-abc'), 'the old topic reached the output')
})

test('the retired notify forms are refused: --title and friends exit 2 by name, a bare notify exits 1 with the one form', () => {
  const env = { INTERLOCK_NTFY_TOPIC: 'secret-topic-abc' }
  for (const flag of ['--title', '--body', '--priority']) {
    const r = run(['notify', flag, 'x'], { env })
    assert.equal(r.code, 2, `${flag}: ${r.stderr}`)
    assert.match(r.stderr, new RegExp(`unknown flag ${flag} for interlock notify`))
    assert.equal(r.stdout, '')
  }
  for (const argv of [['notify'], ['notify', 'send', 'hello']]) {
    const r = run(argv, { env })
    assert.equal(r.code, 1, `${argv.join(' ')}: ${r.stdout}`)
    assert.match(r.stderr, /notify checkpoint <change> is the only notify form/)
    assert.equal(r.stdout, '')
    assert.ok(!r.stderr.includes('secret-topic-abc'))
  }
})

test('notify checkpoint without a change name is refused', () => {
  const r = run(['notify', 'checkpoint'])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /the change name is required/)
})

// --- waves: the red wave --------------------------------------------------

test('waves --red-wave runs a section first, and --tdd derives it from the classification', () => {
  // This subcommand has no change name and so no tasks.md — the red wave is
  // either named outright or derived from the classified input's own structure.
  // A run resolves it from the section heading instead.
  const tdd = file('classified-tdd.json', {
    tasks: [
      { id: '1.1', group: 1, description: 'red suite', tier: 2, model: 'sonnet', isTestTask: true },
      { id: '2.1', group: 2, description: 'impl a', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/a.ts'] },
      { id: '2.2', group: 2, description: 'impl b', tier: 2, model: 'sonnet', isTestTask: false, paths: ['src/b.ts'] }
    ]
  })

  const explicit = runJson(['waves', '--classified', tdd, '--red-wave', '1'])
  assert.equal(explicit.redWave, 1)
  assert.equal(explicit.testWave, null, 'the red suite does not also defer')
  assert.equal(explicit.waves[0].red, true)

  const derived = runJson(['waves', '--classified', tdd, '--tdd'])
  assert.equal(derived.redWave, 1, '--tdd finds the all-test first section')
  assert.deepEqual(derived.waves, explicit.waves, 'and plans it identically')

  // Default: no red wave at all, and the suite defers as it always did.
  const plain = runJson(['waves', '--classified', tdd])
  assert.equal(plain.redWave, null)
  assert.ok(plain.testWave, 'the trailing test wave is the default for a test task')

  // --no-tdd beats --red-wave: an explicit refusal is not overridden by an
  // explicit section, because only one of them can be what the operator meant.
  const refused = runJson(['waves', '--classified', tdd, '--red-wave', '1', '--no-tdd'])
  assert.equal(refused.redWave, null)
  assert.deepEqual(refused.waves, plain.waves)
})

test('waves --tdd on an ordinary change plans exactly as it would without the flag', () => {
  // The constraint the feature was built under, at the CLI boundary. The stock
  // fixture's first section is implementation work, so there is no failing
  // suite to run first and the flag must change nothing.
  const withFlag = runJson(['waves', '--classified', paths.classified, '--tdd'])
  const without = runJson(['waves', '--classified', paths.classified])
  assert.equal(withFlag.redWave, null)
  assert.deepEqual(withFlag, without, '--tdd must not invent a red wave that is not there')
})

test('waves rejects a non-numeric --red-wave and refuses both task-shape flags at once', () => {
  const bad = run(['waves', '--classified', paths.classified, '--red-wave', 'first'])
  assert.equal(bad.code, 1, bad.stdout)
  assert.match(bad.stderr, /--red-wave requires an integer section number/)

  const both = run(['waves', '--classified', paths.classified, '--tdd', '--no-tdd'])
  assert.equal(both.code, 1, both.stdout)
  assert.match(both.stderr, /contradictory task-shape flags/)
})

test('verify exec passes a check through untouched and records how long it ran', () => {
  // The inter-wave budget's clock. The command's output and exit code must be
  // exactly its own — the verify agent reads and spills them as before — and
  // the timing lands beside it, measured by the CLI around the command alone.
  const root = mkdtempSync(join(tmpdir(), 'interlock-exec-'))
  try {
    mkdirSync(join(root, 'pkg'))
    const ok = run(
      ['verify', 'exec', '--kind', 'unit', '--command', `node -e "process.stdout.write('suite out'); process.stderr.write('suite err')"`],
      { cwd: root }
    )
    assert.equal(ok.code, 0, ok.stderr)
    assert.equal(ok.stdout, 'suite out', 'nothing is added to the command\'s own output')
    assert.equal(ok.stderr, 'suite err')

    const red = run(['verify', 'exec', '--kind', 'lint', '--command', 'node -e "process.exit(3)"'], { cwd: root })
    assert.equal(red.code, 3, 'a red check exits as the check did')

    const inPkg = run(
      ['verify', 'exec', '--kind', 'typecheck', '--cwd', 'pkg', '--command', 'node -e "process.stdout.write(process.cwd())"'],
      { cwd: root }
    )
    assert.equal(inPkg.code, 0, inPkg.stderr)
    assert.ok(inPkg.stdout.endsWith(`${join('', 'pkg')}`), `ran in ${inPkg.stdout}, not in --cwd`)

    const lines = readFileSync(join(root, '.claude/ship/verify-timings.jsonl'), 'utf8')
      .trim()
      .split('\n')
      .map(line => JSON.parse(line))
    assert.deepEqual(
      lines.map(l => [l.kind, l.exitCode]),
      [['unit', 0], ['lint', 3], ['typecheck', 0]],
      'every run is recorded, red ones included, under the root rather than the --cwd'
    )
    for (const l of lines) assert.ok(Number.isInteger(l.durationMs) && l.durationMs >= 0, JSON.stringify(l))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('verify exec refuses to run without a kind or a command', () => {
  const noKind = run(['verify', 'exec', '--command', 'true'])
  assert.notEqual(noKind.code, 0)
  assert.match(noKind.stderr, /--kind is required/)
  const noCommand = run(['verify', 'exec', '--kind', 'unit'])
  assert.notEqual(noCommand.code, 0)
  assert.match(noCommand.stderr, /--command is required/)
})

// --- drawing a plan and a run: --format board|mermaid -----------------------
//
// draw-wave-plan-and-handoff-graph-from-the-cli design D9. The fixture is a
// byte copy of one real halted run (see test/spine/draw-plan.test.mjs for its
// provenance), copied into scratch dirs here so the CLI reads it the way it
// reads a live run. Every drawing exits 0; only a usage error moves the code.

const DRAW_FIXTURE = join(dirname(fileURLToPath(import.meta.url)), '..', 'fixtures', 'ship', 'halted-run-6e9d0b02')
const DRAW_RUN_ID = '6e9d0b02-c70b-4d7a-9865-fa892722cecb'
const drawFixture = name => readFileSync(join(DRAW_FIXTURE, name), 'utf8')

test('waves --format draws a stored plan and its overlay at a chosen width', () => {
  const plan = file('draw/plan.json', drawFixture('plan.json'))
  const state = file('draw/state.json', drawFixture('state.json'))

  const board = run(['waves', '--plan', plan, '--state', state, '--format', 'board', '--columns', '80'])
  assert.equal(board.code, 0, board.stderr)
  const lines = board.stdout.trimEnd().split('\n')
  for (const line of lines) assert.ok([...line].length <= 80, line)
  assert.ok(lines[0].includes('cursor idx 1'), lines[0])
  assert.ok(lines.some(line => line.startsWith('│') && / ok /.test(line)), board.stdout)
  assert.ok(lines.some(line => line.startsWith('│') && / failed /.test(line)), board.stdout)

  const mermaid = run(['waves', '--plan', plan, '--state', state, '--format', 'mermaid'])
  assert.equal(mermaid.code, 0, mermaid.stderr)
  assert.equal(mermaid.stdout.split('\n')[0], 'flowchart LR')
})

test('waves refuses the flags that contradict each other, naming them', () => {
  const plan = file('draw/plan.json', drawFixture('plan.json'))
  const state = file('draw/state.json', drawFixture('state.json'))

  const json = run(['waves', '--plan', plan, '--format', 'board', '--json'])
  assert.notEqual(json.code, 0)
  assert.match(json.stderr, /--format/)
  assert.match(json.stderr, /--json/)

  const wat = run(['waves', '--plan', plan, '--format', 'wat'])
  assert.notEqual(wat.code, 0)
  assert.match(wat.stderr, /board/)
  assert.match(wat.stderr, /mermaid/)

  for (const args of [['--columns', '80'], ['--state', state]]) {
    const r = run(['waves', '--plan', plan, ...args])
    assert.notEqual(r.code, 0, args.join(' '))
    assert.match(r.stderr, /--format/)
  }

  const both = run(['waves', '--plan', plan, '--classified', paths.classified, '--format', 'board'])
  assert.notEqual(both.code, 0)
  assert.match(both.stderr, /--plan/)
  assert.match(both.stderr, /--classified/)
})

test('waves speaks a missing plan or state and exits 0', () => {
  const missingPlan = run(['waves', '--plan', 'missing.json', '--format', 'board'])
  assert.equal(missingPlan.code, 0, missingPlan.stderr)
  assert.equal(missingPlan.stdout, 'no plan at missing.json\n')

  const plan = file('draw/plan.json', drawFixture('plan.json'))
  const missingState = run(['waves', '--plan', plan, '--state', 'missing.json', '--format', 'board'])
  assert.equal(missingState.code, 0, missingState.stderr)
  const header = missingState.stdout.split('\n')[0]
  assert.ok(header.includes('plan only') && header.includes('no state at missing.json'), header)
})

test('waves without --format prints what it printed before', async () => {
  const { formatPlan, planWaves } = await import('../../lib/waves.mjs')
  const plan = file('draw/plan.json', drawFixture('plan.json'))
  const stored = run(['waves', '--plan', plan])
  assert.equal(stored.code, 0, stored.stderr)
  assert.equal(stored.stdout, formatPlan(JSON.parse(drawFixture('plan.json'))))

  const planned = run(['waves', '--classified', paths.classified])
  assert.equal(planned.code, 0, planned.stderr)
  assert.equal(planned.stdout, formatPlan(planWaves(CLASSIFIED)))
})

test('run-log show --format draws the run and keeps every exit code', async () => {
  const { formatRunLog, readRunLog } = await import('../../lib/run-log.mjs')
  const home = mkdtempSync(join(tmpdir(), 'interlock-cli-draw-run-'))
  try {
    mkdirSync(join(home, '.claude', 'ship', 'runs'), { recursive: true })
    writeFileSync(join(home, '.claude', 'ship', 'runs', `${DRAW_RUN_ID}.jsonl`), drawFixture('trajectory.jsonl'))
    writeFileSync(join(home, '.claude', 'ship', 'state.json'), drawFixture('state.json'))
    const at = ['--root', home, '--state-home', home]

    const board = run(['run-log', 'show', DRAW_RUN_ID, '--format', 'board', ...at])
    assert.equal(board.code, 0, board.stderr)
    const header = board.stdout.split('\n')[0]
    assert.ok(header.includes('state.json: this run') && header.includes('run.json: absent'), header)

    const mermaid = run(['run-log', 'show', DRAW_RUN_ID, '--format', 'mermaid', ...at])
    assert.equal(mermaid.code, 0, mermaid.stderr)
    assert.equal(mermaid.stdout.split('\n')[0], 'flowchart TD')

    const never = run(['run-log', 'show', 'never-recorded', '--format', 'board', ...at])
    assert.equal(never.code, 0, never.stderr)
    assert.equal(never.stdout, run(['run-log', 'show', 'never-recorded', ...at]).stdout)

    const plain = run(['run-log', 'show', DRAW_RUN_ID, ...at])
    assert.equal(plain.code, 0, plain.stderr)
    assert.equal(plain.stdout, formatRunLog(readRunLog(realpathSync(home), DRAW_RUN_ID)))

    const json = run(['run-log', 'show', DRAW_RUN_ID, '--format', 'board', '--json', ...at])
    assert.notEqual(json.code, 0)
    assert.match(json.stderr, /--format/)
    assert.match(json.stderr, /--json/)
    const wat = run(['run-log', 'show', DRAW_RUN_ID, '--format', 'wat', ...at])
    assert.notEqual(wat.code, 0)
    assert.match(wat.stderr, /board/)
    assert.match(wat.stderr, /mermaid/)
    const query = run(['run-log', 'query', '--run', DRAW_RUN_ID, '--format', 'board', ...at])
    assert.notEqual(query.code, 0)
    assert.match(query.stderr, /show/)

    const other = JSON.parse(drawFixture('state.json'))
    other.runId = 'ffffffff-0000-0000-0000-000000000000'
    writeFileSync(join(home, '.claude', 'ship', 'state.json'), JSON.stringify(other))
    const another = run(['run-log', 'show', DRAW_RUN_ID, '--format', 'board', ...at])
    assert.equal(another.code, 0, another.stderr)
    assert.ok(another.stdout.split('\n')[0].includes('state.json: another run'), another.stdout)
    assert.ok(!another.stdout.includes('↳'), another.stdout)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})

// --- merge-confidence (spec: review/merge-confidence — command contract) ------
//
// The module is covered at its own level against one fixture per signal state.
// What only the binary can get wrong is the wiring: which flag reads which file,
// that an unreadable file dies before anything is printed, that the head commit
// and the scenario count come from the repository rather than the caller, and
// that the exit status follows the verdict — BLOCK is 1, HUMAN is 0, and
// --require-merge makes anything but MERGE a 1.

const CALLER_INPUT_SIGNALS = {
  'review.blockers': '--review',
  'review.warnings': '--review',
  'review.adversarial': '--review',
  'verify.suite': '--verify',
  'verify.e2e': '--verify',
  'verify.coverage': '--coverage',
  'ci.pipeline': '--pipeline',
  'diff.shape': '--base',
  // Pins "The dependency signal SHALL be unobserved when it has nothing to compare": with no
  // base the reason names the --base input as not given, as the size signal's does.
  'diff.dependencies': '--base',
  // Pins "The test signal SHALL be unobserved when it has nothing to compare": with no base
  // the reason names the --base input as not given, as the dependency signal's does.
  'diff.tests': '--base'
}

const SCENARIO_COUNT = 5

/** The one change's files: delta specs carrying SCENARIO_COUNT scenarios. */
function widgetChangeFiles() {
  const scenarios = Array.from(
    { length: SCENARIO_COUNT },
    (_, i) => `#### Scenario: case ${i + 1}\n\n- **GIVEN** a catalogue\n- **WHEN** it renders\n- **THEN** it lists case ${i + 1}\n`
  ).join('\n')
  return {
    'openspec/changes/add-widget-catalogue/proposal.md': '## Why\n\nList the widgets a shop sells in one catalogue view.\n',
    'openspec/changes/add-widget-catalogue/design.md': '## Decisions\n\nD1. The catalogue reads the existing widget store.\n',
    'openspec/changes/add-widget-catalogue/tasks.md': '- [ ] 1.1 Render the catalogue\n',
    'openspec/changes/add-widget-catalogue/decisions.md': [
      '# Decisions — add-widget-catalogue',
      '',
      '| id | question | class | resolution | evidence |',
      '|----|----|----|----|----|',
      '| D1 | Read the existing store or add one? | agent_resolved | read the existing store | design.md:3 |',
      ''
    ].join('\n'),
    'openspec/changes/add-widget-catalogue/specs/widgets/catalogue/spec.md':
      `## ADDED Requirements\n\n### Requirement: The catalogue lists widgets\n\nThe catalogue SHALL list every widget.\n\n${scenarios}`
  }
}

let mergeRepo = null
/** A git checkout holding the change and its source in one commit. */
function mergeConfidenceRepo() {
  if (mergeRepo) return mergeRepo
  mergeRepo = gitRepo('merge-confidence-repo', {
    ...widgetChangeFiles(),
    'src/widgets/catalogue.ts': 'export const catalogue = () => []\n'
  })
  return mergeRepo
}

/**
 * A checkout whose first commit holds only the change's artifacts and whose
 * second adds `headFiles`, so `--base <base>` has a real diff to read.
 */
function mergeBaseRepo(sub, headFiles, baseExtra = {}) {
  const repo = gitRepo(sub, { ...widgetChangeFiles(), ...baseExtra })
  for (const [rel, body] of Object.entries(headFiles)) {
    mkdirSync(dirname(join(repo.root, rel)), { recursive: true })
    writeFileSync(join(repo.root, rel), body)
  }
  const env = {
    ...process.env,
    GIT_AUTHOR_NAME: 'Test',
    GIT_AUTHOR_EMAIL: 'test@example.invalid',
    GIT_COMMITTER_NAME: 'Test',
    GIT_COMMITTER_EMAIL: 'test@example.invalid'
  }
  const git = args => spawnSync('git', args, { cwd: repo.root, encoding: 'utf8', env })
  git(['add', '-A'])
  git(['commit', '-q', '-m', 'head'])
  return { root: repo.root, base: repo.sha, sha: git(['rev-parse', 'HEAD']).stdout.trim() }
}

const greenFixture = () =>
  JSON.parse(readFileSync(new URL('../fixtures/merge-confidence/all-observable-green.json', import.meta.url), 'utf8'))

const mergeArgs = (...extra) => [
  'merge-confidence',
  'add-widget-catalogue',
  '--root',
  mergeConfidenceRepo().root,
  ...extra,
  '--changed',
  'src/widgets/catalogue.ts'
]
const signalIn = (out, id) => out.signals.find(s => s.id === id)

test('merge-confidence --json carries the verdict, the score, the worst band, every signal, what drives it, the counts and the flags', () => {
  const out = runJson(mergeArgs())
  for (const key of ['verdict', 'score', 'worstBand', 'signals', 'driving', 'counts', 'flags']) {
    assert.ok(Object.prototype.hasOwnProperty.call(out, key), `--json is missing "${key}"`)
  }
  assert.equal(out.change, 'add-widget-catalogue')
  assert.ok(Number.isInteger(out.score))
})

test('merge-confidence with only changed paths reads HUMAN, every caller-input signal unobserved, and exits 0', () => {
  const repo = mergeConfidenceRepo()
  const r = run(['merge-confidence', '--root', repo.root, '--changed', 'src/widgets/catalogue.ts', '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.verdict, 'HUMAN')
  for (const [id, flag] of Object.entries(CALLER_INPUT_SIGNALS)) {
    const entry = signalIn(out, id)
    assert.equal(entry.band, 'unobserved', `${id}: ${entry.reason}`)
    assert.ok(entry.reason.includes(flag), `${id} does not name ${flag}: ${entry.reason}`)
    assert.match(entry.reason, /not given/, id)
  }
  // The repository's own facts are still read: the single change resolves.
  assert.equal(out.change, 'add-widget-catalogue')
  assert.equal(signalIn(out, 'decisions.open').band, 'green', signalIn(out, 'decisions.open').reason)
})

test('merge-confidence exits 1 on a review with a surviving blocker', () => {
  const review = file('mc-review-blocker.json', {
    surviving: [
      {
        dimension: 'typescript',
        severity: 'blocker',
        title: 'unchecked null deref on an empty store',
        file: 'src/widgets/catalogue.ts',
        votes: { real: 2, notReal: 0, uncited: 0, total: 2 }
      }
    ],
    counts: { raised: 1, droppedByPolicy: 0, dismissed: 0, droppedByQuality: 0, surviving: 1, dismissalsRejected: 0 }
  })
  const out = runJson(mergeArgs('--review', review), 1)
  assert.equal(out.verdict, 'BLOCK')
  assert.equal(signalIn(out, 'review.blockers').band, 'red')
  assert.equal(run(mergeArgs('--review', review)).code, 1, 'the exit is the verdict with or without --json')
})

test('the dimension record review-code prescribes, through review --out and merge-confidence --review, reads green with the blast-radius skip flagged', () => {
  // Read from the skill at test time, so the record the model is told to write
  // and the record this round trip carries cannot drift apart.
  const skill = readFileSync(new URL('../../skills/review-code/SKILL.md', import.meta.url), 'utf8')
  const fence = [...skill.matchAll(/```json\n([\s\S]*?)```/g)].map(m => m[1]).find(body => body.includes('"selected"'))
  assert.ok(fence, 'skills/review-code/SKILL.md carries no ```json fence naming "selected"')
  // The fence is a template: its `depth` is the routing answer's, a placeholder
  // the model fills in. Resolve it the way the model does, to the depth the
  // skill ran at, and fail if the template carries no depth to fill.
  const template = JSON.parse(fence)
  assert.equal(typeof template.depth, 'string', 'the skill record names the depth the review ran at')
  const record = file('mc-roundtrip-dimensions.json', { ...template, depth: REVIEW_DEPTH.default })
  const repo = mergeConfidenceRepo()
  const out = join(dir, 'mc-roundtrip', 'review-r0.json')
  // Per-dimension answers with ledgers that cite the changed file, so the proof
  // holds (spec: review/merge-confidence, the head-binding round trip).
  const answers = file(
    'mc-roundtrip-answers.json',
    template.ran.map(dimension => ({
      dimension,
      findings: [],
      coverage: { checked: [{ what: 'the catalogue export', at: 'src/widgets/catalogue.ts:1' }], unread: [] }
    }))
  )
  const reviewed = run([
    'review', '--findings', answers, '--verdicts', paths.verdicts,
    '--dimensions', record, '--changed', 'src/widgets/catalogue.ts', '--base', repo.sha,
    '--head', repo.sha, '--out', out, '--root', repo.root, '--json'
  ])
  assert.equal(reviewed.code, 0, reviewed.stderr)
  assert.equal(JSON.parse(reviewed.stdout).proof.proven, true, reviewed.stdout)

  const r = run(mergeArgs('--review', out, '--json'))
  assert.doesNotMatch(r.stderr, /describes another commit/, 'the review is bound to this head')
  const ran = signalIn(JSON.parse(r.stdout), 'review.ran')
  assert.equal(ran.band, 'green', `${ran.reason}\n${(ran.evidence || []).join('\n')}`)
  assert.ok(ran.flags.includes('blast-radius-skipped'), JSON.stringify(ran.flags))
  assert.ok(ran.evidence.includes(`depth: ${REVIEW_DEPTH.default}`), `the ran signal names the depth: ${JSON.stringify(ran.evidence)}`)
})

test('HUMAN exits 0, and exits 1 under --require-merge', () => {
  const plain = run(mergeArgs('--json'))
  assert.equal(plain.code, 0, plain.stderr)
  assert.equal(JSON.parse(plain.stdout).verdict, 'HUMAN')
  const required = run(mergeArgs('--require-merge', '--json'))
  assert.equal(required.code, 1)
  assert.equal(JSON.parse(required.stdout).verdict, 'HUMAN', 'the verdict is still printed; only the exit changes')
})

test('a --review file that is not JSON exits 1 with nothing on stdout and the file named on stderr', () => {
  const broken = file('mc-review-broken.json', '{ "surviving": [')
  const r = run(mergeArgs('--review', broken, '--json'))
  assert.equal(r.code, 1)
  assert.equal(r.stdout, '', 'no verdict may be printed for input that could not be read')
  assert.ok(r.stderr.includes(broken), r.stderr)
  assert.doesNotMatch(r.stderr, /\n\s+at /)

  const missing = join(dir, 'mc-no-such-review.json')
  const absent = run(mergeArgs('--review', missing, '--json'))
  assert.equal(absent.code, 1)
  assert.equal(absent.stdout, '')
  assert.ok(absent.stderr.includes(missing), absent.stderr)
})

test('a --pipeline file for another commit is unobserved; one for HEAD is read', () => {
  const repo = mergeConfidenceRepo()
  const checks = [{ name: 'unit', state: 'pass', required: true }]
  const stale = file('mc-pipeline-stale.json', { sha: '0'.repeat(40), checks })
  const staleOut = runJson(mergeArgs('--pipeline', stale))
  assert.equal(signalIn(staleOut, 'ci.pipeline').band, 'unobserved')
  assert.match(signalIn(staleOut, 'ci.pipeline').reason, /another commit/)

  const head = file('mc-pipeline-head.json', { sha: repo.sha, checks })
  assert.equal(signalIn(runJson(mergeArgs('--pipeline', head)), 'ci.pipeline').band, 'green', 'HEAD comes from the repository')
})

test('a --handoff file that states a smaller denominator is amber, naming the change’s own scenario count', () => {
  const handoff = file('mc-handoff-short.json', { scenariosChecked: 3, scenariosUnconfirmed: 0, verdictsRequired: 3 })
  const entry = signalIn(runJson(mergeArgs('--handoff', handoff)), 'conformance.delta')
  assert.equal(entry.band, 'amber')
  assert.ok(entry.reason.includes(`3 of ${SCENARIO_COUNT}`), entry.reason)

  const full = file('mc-handoff-full.json', { scenariosChecked: SCENARIO_COUNT, scenariosUnconfirmed: 0 })
  assert.equal(signalIn(runJson(mergeArgs('--handoff', full)), 'conformance.delta').band, 'green')
})

test('--base reads the diff shape from git, and a base git cannot diff dies with nothing on stdout', () => {
  // HEAD as the base diffs empty by construction: unobserved, never a small diff.
  const head = signalIn(runJson(mergeArgs('--base', 'HEAD')), 'diff.shape')
  assert.equal(head.band, 'unobserved', head.reason)
  assert.match(head.reason, /descendant/)

  const bad = run(mergeArgs('--base', 'no-such-ref-anywhere', '--json'))
  assert.equal(bad.code, 1)
  assert.equal(bad.stdout, '')
  assert.match(bad.stderr, /no-such-ref-anywhere/)

  const option = run(mergeArgs('--base', '-p', '--json'))
  assert.equal(option.code, 1, 'a base that reads as an option is refused, never handed to git')
  assert.equal(option.stdout, '')
  assert.match(option.stderr, /must name a ref/)
})

test('--base assesses every path git reports, naming on stderr the ones --changed left out', () => {
  const repo = mergeBaseRepo('merge-confidence-base-unnamed', {
    'src/widgets/catalogue.ts': 'export const catalogue = () => []\n',
    'src/payments/charge.ts': 'export const charge = () => 0\n'
  })
  const r = run([
    'merge-confidence', 'add-widget-catalogue', '--root', repo.root, '--base', repo.base,
    '--changed', 'src/widgets/catalogue.ts', '--json'
  ])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stderr, /were not in --changed/)
  assert.ok(r.stderr.includes('src/payments/charge.ts'), r.stderr)
  const out = JSON.parse(r.stdout)
  const diff = signalIn(out, 'diff.shape')
  assert.equal(diff.band, 'green', diff.reason)
  assert.ok(diff.evidence.some(line => /2 changed file/.test(line)), diff.evidence.join('\n'))
  const risk = signalIn(out, 'risk.class')
  assert.equal(risk.band, 'amber', 'the payments path --changed omitted still reaches the risk classifier')
  assert.ok(risk.evidence.some(line => line.includes('payments')), risk.evidence.join('\n'))
})

// The module's tests hand `diff.tests` its facts and the gather's tests stub git. These
// three read a real patch, base to head, through the binary's own git.
const WIDGET_TEST = 'test/widgets/catalogue.test.mjs'
const widgetTestLines = n => Array.from({ length: n }, (_, i) => `test('case ${i + 1}', () => {})`).join('\n') + '\n'
function testSignalAt(sub, baseBody, headBody) {
  const repo = mergeBaseRepo(sub, { [WIDGET_TEST]: headBody }, { [WIDGET_TEST]: baseBody })
  const r = run(['merge-confidence', 'add-widget-catalogue', '--root', repo.root, '--base', repo.base, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  return { out, entry: signalIn(out, 'diff.tests'), stderr: r.stderr }
}

test('--base reads the real test diff: a test file that lost more lines than it gained is amber and its lines are listed', () => {
  const { out, entry } = testSignalAt('mc-tests-net-loss', widgetTestLines(4), widgetTestLines(2))
  assert.equal(entry.band, 'amber', entry.reason)
  assert.equal(entry.kind, 'person')
  assert.ok(entry.reason.includes(WIDGET_TEST), entry.reason)
  assert.match(entry.reason, /net loss/)
  assert.ok(entry.evidence.some(line => line.includes("-test('case 4'")), entry.evidence.join('\n'))
  assert.equal(out.verdict, 'HUMAN')
})

test('--base reads the real test diff: as many lines added as removed, with no marker, is green with test-lines-removed', () => {
  const swapped = widgetTestLines(4).replace("test('case 4', () => {})", "test('case four', () => {})")
  const { entry } = testSignalAt('mc-tests-equal-swap', widgetTestLines(4), swapped)
  assert.equal(entry.band, 'green', entry.reason)
  assert.deepEqual(entry.flags, ['test-lines-removed'])
  assert.ok(entry.evidence.some(line => line.includes("-test('case 4'")), entry.evidence.join('\n'))
})

test('--base stops the test diff read at LIMITS.maxTestPatchBytes: a larger patch is amber, unjudged, and no read failure is noted', () => {
  // A patch well past the bound: git is stopped there, and the rest is never held.
  const big = widgetTestLines(Math.ceil((LIMITS.maxTestPatchBytes * 2) / "test('case 1', () => {})\n".length))
  const { entry, stderr } = testSignalAt('mc-tests-over-bound', widgetTestLines(2), big)
  assert.equal(entry.band, 'amber', entry.reason)
  assert.equal(entry.kind, 'person')
  assert.match(entry.reason, /maxTestPatchBytes/)
  assert.ok(entry.reason.includes(`${LIMITS.maxTestPatchBytes + 1} bytes or more`), entry.reason)
  assert.ok(entry.evidence.some(line => line.includes(WIDGET_TEST)), entry.evidence.join('\n'))
  assert.doesNotMatch(stderr, /the test diff/, 'over the bound is a fact about the change, not a failed read')
})

/** The widget change's delta spec, rewritten so it mentions `path` — the rule the graph applies, read from text. */
const widgetSpecNaming = path => {
  const key = 'openspec/changes/add-widget-catalogue/specs/widgets/catalogue/spec.md'
  return {
    [key]: widgetChangeFiles()[key].replace(
      'The catalogue SHALL list every widget.',
      `The catalogue SHALL list every widget, rendered by \`${path}\`.`
    )
  }
}

const WIDGET_SOURCE = 'src/widgets/catalogue.ts'

/** A base + head checkout whose head adds WIDGET_SOURCE and whose delta spec names it. */
const namedWidgetRepo = sub => mergeBaseRepo(sub, { [WIDGET_SOURCE]: 'export const catalogue = () => []\n' }, widgetSpecNaming(WIDGET_SOURCE))

const baseArgs = repo => ['merge-confidence', 'add-widget-catalogue', '--root', repo.root, '--base', repo.base, '--changed', WIDGET_SOURCE]

test('a full set of hand-given inputs on a clean change reads HUMAN, held only by the run record no hand run has, and exits 0', () => {
  const repo = namedWidgetRepo('merge-confidence-base-full')
  const green = greenFixture()
  const r = run([
    ...baseArgs(repo),
    '--review', file('mc-full-review.json', green.review),
    '--verify', file('mc-full-verify.json', green.verify),
    '--handoff', file('mc-full-handoff.json', { scenariosChecked: SCENARIO_COUNT, scenariosUnconfirmed: 0 }),
    '--pipeline', file('mc-full-pipeline.json', { ...green.pipeline, sha: repo.sha }),
    '--coverage', file('mc-full-coverage.json', green.coverage),
    '--json'
  ])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.verdict, 'HUMAN')
  // Neither signal that used to be producer-less is among what drives it: the
  // living list and the spec-coverage facts are gathered from the repository.
  // `policy.humanPaths` is not either: with a base it reads the policy
  // committed there, and this base lists no changed path.
  assert.deepEqual(
    out.driving.map(d => d.id).sort(),
    ['run.integrity'],
    JSON.stringify(out.driving.map(d => [d.id, d.band, d.reason]), null, 2)
  )
  assert.equal(signalIn(out, 'run.integrity').band, 'unobserved')
  for (const id of [
    'verify.suite', 'verify.e2e', 'verify.coverage', 'ci.pipeline', 'diff.shape', 'review.ran', 'policy.humanPaths',
    'spec.coverage', 'conformance.living'
  ]) {
    assert.equal(signalIn(out, id).band, 'green', `${id}: ${signalIn(out, id).reason}`)
  }
  assert.doesNotMatch(r.stdout, /no input to this version can read MERGE|until .* lands/)
})

// --- spec.coverage through the binary: text only, no graph --------------------------

test('spec.coverage is amber, needing a fix, for an added source file no spec names, in a repository with no graph', () => {
  const repo = mergeBaseRepo('mc-speccov-unnamed', { [WIDGET_SOURCE]: 'export const catalogue = () => []\n' })
  assert.equal(existsSync(join(repo.root, '.claude', 'graph')), false, 'this fixture has no graph')
  const out = runJson(baseArgs(repo))
  const signal = signalIn(out, 'spec.coverage')
  assert.equal(signal.band, 'amber', said(signal))
  assert.equal(signal.kind, 'finding', 'a missing mention is a fix, not a question for a person')
  assert.ok(said(signal).includes(WIDGET_SOURCE), said(signal))
  assert.equal(out.verdict, 'HUMAN')
})

test('spec.coverage is green when a delta spec of the change names the added file, in a repository with no graph', () => {
  const repo = namedWidgetRepo('mc-speccov-named')
  assert.equal(existsSync(join(repo.root, '.claude', 'graph')), false, 'this fixture has no graph')
  const signal = signalIn(runJson(baseArgs(repo)), 'spec.coverage')
  assert.equal(signal.band, 'green', said(signal))
  assert.deepEqual(signal.flags, [])
})

test('spec.coverage ignores an added test file and an added document, so only source files can leave it amber', () => {
  const repo = mergeBaseRepo('mc-speccov-not-source', {
    'test/widgets/catalogue.test.ts': 'export {}\n',
    'docs/widgets.md': '# Widgets\n'
  })
  const signal = signalIn(
    runJson(['merge-confidence', 'add-widget-catalogue', '--root', repo.root, '--base', repo.base, '--changed', 'test/widgets/catalogue.test.ts,docs/widgets.md']),
    'spec.coverage'
  )
  assert.equal(signal.band, 'green', said(signal))
})

test('spec.coverage is unobserved, for want of a base, when --base is not given', () => {
  const repo = mergeConfidenceRepo()
  const r = run(['merge-confidence', '--root', repo.root, '--changed', WIDGET_SOURCE, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const signal = signalIn(JSON.parse(r.stdout), 'spec.coverage')
  assert.equal(signal.band, 'unobserved')
  assert.match(signal.reason, /base/)
})

// --- merge-confidence --run: the evidence file a ship run's close writes -------------

const RUN_EVIDENCE_SCHEMA = 'interlock.merge-evidence/1'

/** What a clean, reviewed run's close would have written for `repo`'s head commit. */
function runEvidence(repo, over = {}) {
  const green = greenFixture()
  const { evidence = {}, ...top } = over
  return {
    schema: RUN_EVIDENCE_SCHEMA,
    change: 'add-widget-catalogue',
    runId: 'run-fixture-1',
    base: repo.base,
    headSha: repo.sha,
    committed: true,
    evidence: {
      review: green.review,
      verify: green.verify,
      handoff: { scenariosChecked: SCENARIO_COUNT, scenariosUnconfirmed: 0 },
      coverage: green.coverage,
      run: {
        halted: false,
        trajectoryComplete: true,
        stageMarkerGaps: 0,
        rejectedReports: 0,
        permissionPrompts: 0,
        autoModeDenials: 0,
        leftoverTasks: 0
      },
      ...evidence
    },
    result: null,
    ...top
  }
}

const SURVIVING_BLOCKER = {
  dimension: 'typescript',
  severity: 'blocker',
  title: 'unchecked null deref on an empty store',
  file: WIDGET_SOURCE,
  votes: { real: 2, notReal: 0, uncited: 0, total: 2 }
}

const pipelineFor = repo => file(`mc-run-pipeline-${repo.sha.slice(0, 7)}.json`, { ...greenFixture().pipeline, sha: repo.sha })

test('--run supplies the review, verification, handoff, coverage and run record, and with a passing pipeline the verdict is MERGE and the exit 0', () => {
  const repo = namedWidgetRepo('mc-run-merge')
  const evidence = file('mc-run-merge-evidence.json', runEvidence(repo))
  const r = run([...baseArgs(repo), '--run', evidence, '--pipeline', pipelineFor(repo), '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.verdict, 'MERGE', JSON.stringify(out.driving.map(d => [d.id, d.band, d.reason]), null, 2))
  assert.deepEqual(out.driving, [], 'nothing stands between this change and MERGE')
  for (const id of ['review.ran', 'review.blockers', 'verify.suite', 'verify.coverage', 'conformance.delta', 'run.integrity', 'spec.coverage', 'ci.pipeline']) {
    assert.equal(signalIn(out, id).band, 'green', `${id}: ${signalIn(out, id).reason}`)
  }
  assert.equal(r.stderr.includes('another commit'), false, 'a usable file is not complained about')
  assert.equal(run([...baseArgs(repo), '--run', evidence, '--pipeline', pipelineFor(repo), '--require-merge']).code, 0, 'MERGE satisfies --require-merge')
})

test('--run without a pipeline reads HUMAN, held by ci.pipeline alone, and exits 0', () => {
  const repo = namedWidgetRepo('mc-run-no-pipeline')
  const out = runJson([...baseArgs(repo), '--run', file('mc-run-no-pipeline-evidence.json', runEvidence(repo))])
  assert.equal(out.verdict, 'HUMAN')
  assert.deepEqual(out.driving.map(d => d.id), ['ci.pipeline'])
})

for (const [label, over, expected] of [
  ['another commit', { headSha: '0'.repeat(40) }, run => [/another commit/, new RegExp(run.sha.slice(0, 7)), /0000000/]],
  ['no commit made', { committed: false }, () => [/commit/i]],
  ['another change', { change: 'some-other-change' }, () => [/some-other-change/, /add-widget-catalogue/]],
  ['another schema', { schema: 'interlock.something-else/9' }, () => [/schema/i]]
]) {
  test(`a --run file for ${label} is refused on stderr, and nothing is taken from it`, () => {
    const repo = namedWidgetRepo(`mc-run-refused-${label.replace(/\W+/g, '-')}`)
    const evidence = file(`mc-run-refused-${label.replace(/\W+/g, '-')}.json`, runEvidence(repo, over))
    const r = run([...baseArgs(repo), '--run', evidence, '--json'])
    assert.equal(r.code, 0, r.stderr)
    for (const pattern of expected(repo)) assert.match(r.stderr, pattern)
    const out = JSON.parse(r.stdout)
    for (const id of ['review.blockers', 'verify.suite', 'run.integrity']) {
      assert.equal(signalIn(out, id).band, 'unobserved', `${id} took something from a refused file: ${signalIn(out, id).reason}`)
    }
    // With no file, review.ran is amber because no review ran; a refused file leaves it there.
    assert.equal(signalIn(out, 'review.ran').band, 'amber', signalIn(out, 'review.ran').reason)
    assert.match(signalIn(out, 'review.ran').reason, /no review ran/i)
    assert.equal(out.verdict, 'HUMAN')
  })
}

test('an explicit --review replaces the evidence file’s review, and the file’s other entries still stand', () => {
  const repo = namedWidgetRepo('mc-run-override')
  const evidence = file('mc-run-override-evidence.json', runEvidence(repo))
  const blocked = file('mc-run-override-review.json', {
    surviving: [SURVIVING_BLOCKER],
    counts: { raised: 1, droppedByPolicy: 0, dismissed: 0, droppedByQuality: 0, surviving: 1, dismissalsRejected: 0 }
  })
  const out = runJson([...baseArgs(repo), '--run', evidence, '--review', blocked], 1)
  assert.equal(out.verdict, 'BLOCK')
  assert.equal(signalIn(out, 'review.blockers').band, 'red')
  assert.equal(signalIn(out, 'verify.suite').band, 'green', 'the verification still comes from the file')
  assert.equal(signalIn(out, 'run.integrity').band, 'green', 'so does the run record')
})

test('a recorded MERGE over a surviving blocker still reads BLOCK, because the file’s result is never read', () => {
  const repo = namedWidgetRepo('mc-run-recorded-merge')
  const green = greenFixture()
  const evidence = file(
    'mc-run-recorded-merge-evidence.json',
    runEvidence(repo, {
      evidence: {
        review: { ...green.review, surviving: [SURVIVING_BLOCKER], counts: { ...green.review.counts, surviving: 1 } }
      },
      result: { verdict: 'MERGE', score: 100, worstBand: 'green', driving: [] }
    })
  )
  const out = runJson([...baseArgs(repo), '--run', evidence, '--pipeline', pipelineFor(repo)], 1)
  assert.equal(out.verdict, 'BLOCK')
  assert.equal(signalIn(out, 'review.blockers').band, 'red')
})

test('an unparseable or missing --run file exits 1 with nothing on stdout and the file named on stderr', () => {
  const repo = namedWidgetRepo('mc-run-unreadable')
  const broken = file('mc-run-broken.json', '{ "schema": ')
  const r = run([...baseArgs(repo), '--run', broken, '--json'])
  assert.equal(r.code, 1)
  assert.equal(r.stdout, '', 'no verdict may be printed for input that could not be read')
  assert.ok(r.stderr.includes(broken), r.stderr)
  assert.doesNotMatch(r.stderr, /\n\s+at /)

  const missing = join(dir, 'mc-run-no-such-evidence.json')
  const absent = run([...baseArgs(repo), '--run', missing, '--json'])
  assert.equal(absent.code, 1)
  assert.equal(absent.stdout, '')
  assert.ok(absent.stderr.includes(missing), absent.stderr)
})

// --- conformance --living ---------------------------------------------------------------

const LIVING_BODY_MARKER = 'LIVING-BODY-MARKER-4471'

/** A living spec with three requirements, each carrying a body the list must not echo. */
const LIVING_WIDGETS_SPEC = [
  '# widgets/catalogue Specification',
  '',
  '## Purpose',
  '',
  'The shop catalogue.',
  '',
  '## Requirements',
  '',
  ...['The store SHALL keep widgets', 'Prices SHALL be whole cents', 'A widget SHALL have one name'].flatMap(title => [
    `### Requirement: ${title}`,
    '',
    `${title}. ${LIVING_BODY_MARKER}`,
    '',
    '#### Scenario: Happy path — holds',
    '',
    '- **GIVEN** a widget',
    '- **WHEN** it is stored',
    '- **THEN** the rule holds',
    ''
  ])
].join('\n')

const LIVING_SPEC_PATH = 'openspec/specs/widgets/catalogue/spec.md'
const livingHeadingLine = title => LIVING_WIDGETS_SPEC.split('\n').findIndex(l => l === `### Requirement: ${title}`) + 1

/**
 * The base commit holds the change and a living spec of three requirements; the
 * head adds the widget source and a fourth requirement to the working-tree spec,
 * so a list read from the base differs from one read from the working tree.
 */
function livingRepo(sub, headExtra = {}) {
  return mergeBaseRepo(
    sub,
    {
      [WIDGET_SOURCE]: 'export const catalogue = () => []\n',
      [LIVING_SPEC_PATH]: `${LIVING_WIDGETS_SPEC}\n### Requirement: Added at the head only\n\nHead text.\n`,
      ...headExtra
    },
    { [LIVING_SPEC_PATH]: LIVING_WIDGETS_SPEC }
  )
}

test('conformance --living lists the delta scenarios C, then the living requirements L, names the base it read, and blocks nothing', () => {
  const repo = livingRepo('cf-living-text')
  const r = run(['conformance', 'add-widget-catalogue', '--root', repo.root, '--living', '--base', repo.base])
  assert.equal(r.code, 0, r.stderr)
  const text = r.stdout
  for (const id of ['C1', 'C2', 'C3', 'C4', 'C5', 'L1', 'L2', 'L3']) assert.match(text, new RegExp(`\\b${id}\\b`), `${id} is listed`)
  assert.ok(text.indexOf('C5') < text.indexOf('L1'), 'the living entries follow the scenarios')
  assert.doesNotMatch(text, /\bL4\b/, 'the requirement the head added is not in the base')
  assert.ok(text.includes('The store SHALL keep widgets'), text)
  assert.ok(text.includes(`${LIVING_SPEC_PATH}:${livingHeadingLine('The store SHALL keep widgets')}`), text)
  assert.ok(!text.includes(LIVING_BODY_MARKER), 'a requirement body is read at the cited line, never echoed')
  assert.ok(text.includes(repo.base) || text.includes(repo.base.slice(0, 7)), `the source of the living text is named: ${text}`)
  assert.match(text, /Nothing here blocks/)
})

test('conformance --living reads the working tree when no base is named, and says so', () => {
  const repo = livingRepo('cf-living-tree')
  const r = run(['conformance', 'add-widget-catalogue', '--root', repo.root, '--living'])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /\bL4\b/, 'the working tree carries the fourth requirement')
  assert.match(r.stdout, /working tree/i)
})

test('conformance --living --json carries the living entries, their count, what the bound left out, and the partial reason', () => {
  const repo = livingRepo('cf-living-json')
  const out = runJson(['conformance', 'add-widget-catalogue', '--root', repo.root, '--living', '--base', repo.base])
  assert.equal(out.scenarios.length, SCENARIO_COUNT)
  assert.deepEqual(out.scenarios.map(s => s.id), ['C1', 'C2', 'C3', 'C4', 'C5'])
  const living = out.living
  assert.ok(living && typeof living === 'object', 'the living block is on the checklist')
  assert.deepEqual(living.requirements.map(e => e.id), ['L1', 'L2', 'L3'])
  assert.equal(living.requirementsRequired, 3, 'the count is the list’s own')
  assert.deepEqual(living.omitted, [])
  assert.ok(String(living.source).includes(repo.base) || String(living.source).includes(repo.base.slice(0, 7)), living.source)
  const first = living.requirements[0]
  assert.equal(first.capability, 'widgets/catalogue')
  assert.equal(first.artifact, LIVING_SPEC_PATH)
  assert.equal(first.line, livingHeadingLine('The store SHALL keep widgets'))
  assert.equal(first.title, 'The store SHALL keep widgets')
  assert.ok(!JSON.stringify(out).includes(LIVING_BODY_MARKER), 'no entry carries a requirement body')
  // No graph, one declared capability: built from the declaration, and said so.
  assert.match(String(living.partial), /graph/)
  assert.ok(!living.skipped)
})

test('conformance --living with nothing to select is a spoken skip, and the scenarios are still listed', () => {
  const repo = mergeBaseRepo('cf-living-skipped', { [WIDGET_SOURCE]: 'export {}\n' })
  const r = run(['conformance', 'add-widget-catalogue', '--root', repo.root, '--living', '--base', repo.base, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.match(String(out.living.skipped), /graph/)
  assert.deepEqual(out.living.requirements ?? [], [])
  assert.equal(out.scenarios.length, SCENARIO_COUNT)
})

test('conformance --living with a base that names no commit reports the list as not built and still exits 0 with the scenarios', () => {
  const repo = livingRepo('cf-living-bad-ref')
  const r = run(['conformance', 'add-widget-catalogue', '--root', repo.root, '--living', '--base', 'no-such-ref-anywhere'])
  assert.equal(r.code, 0, r.stderr)
  for (const id of ['C1', 'C5']) assert.match(r.stdout, new RegExp(`\\b${id}\\b`), `${id} is still listed`)
  assert.doesNotMatch(r.stdout, /\bL1\b/)
  assert.match(r.stdout, /not built/i)
  assert.ok(r.stdout.includes('no-such-ref-anywhere'), 'the reference is named')

  const json = run(['conformance', 'add-widget-catalogue', '--root', repo.root, '--living', '--base', 'no-such-ref-anywhere', '--json'])
  assert.equal(json.code, 0, json.stderr)
  const out = JSON.parse(json.stdout)
  assert.equal(out.scenarios.length, SCENARIO_COUNT)
  assert.deepEqual(out.living.requirements ?? [], [])
  assert.ok(JSON.stringify(out.living).includes('no-such-ref-anywhere'), JSON.stringify(out.living))
})

test('conformance without --living prints what it printed before: no living entry, count or reason, whatever else is given', () => {
  const repo = livingRepo('cf-living-off')
  const keys = ['change', 'changedFiles', 'outsideSpecs', 'reason', 'scenarios', 'skipped', 'verdictsRequired']
  for (const extra of [[], ['--base', repo.base]]) {
    const out = runJson(['conformance', 'add-widget-catalogue', '--root', repo.root, ...extra])
    assert.deepEqual(Object.keys(out).sort(), keys, `the checklist is field for field what it was (${extra.join(' ') || 'no extras'})`)
    const text = run(['conformance', 'add-widget-catalogue', '--root', repo.root, ...extra])
    assert.equal(text.code, 0, text.stderr)
    assert.doesNotMatch(text.stdout, /\bL\d+\b|living/i)
    assert.match(text.stdout, /Nothing here blocks/)
  }
})

// --- merge-confidence reads the living list and the handoff's requirement counts ---------

test('conformance.living is green for every listed requirement confirmed, and amber for a short, an unconfirmed or an absent count', () => {
  const repo = livingRepo('mc-living-counts')
  const read = counts =>
    signalIn(
      runJson([...baseArgs(repo), '--handoff', file(`mc-living-${JSON.stringify(counts).length}-${Object.keys(counts).join('')}.json`, { scenariosChecked: SCENARIO_COUNT, scenariosUnconfirmed: 0, ...counts })]),
      'conformance.living'
    )

  const confirmed = read({ requirementsChecked: 3, requirementsUnconfirmed: 0 })
  assert.equal(confirmed.band, 'green', said(confirmed))
  assert.ok(confirmed.flags.includes('no-graph'), 'built from a declaration alone, and flagged')

  const short = read({ requirementsChecked: 2, requirementsUnconfirmed: 0, requirementsRequired: 2 })
  assert.equal(short.band, 'amber', 'a count the handoff states for itself does not shrink the command’s own')
  assert.ok(said(short).includes('3'), said(short))

  assert.equal(read({ requirementsChecked: 3, requirementsUnconfirmed: 1 }).band, 'amber')
  assert.equal(read({}).band, 'amber', 'a list with no counts reported is not confirmed')

  const none = signalIn(runJson(baseArgs(repo)), 'conformance.living')
  assert.equal(none.band, 'unobserved', 'with no handoff at all there is nothing to read the list against')
})

// --- USAGE ---------------------------------------------------------------------------

test('USAGE names --living and --run, and no longer says that no input can read MERGE', () => {
  const { stdout } = run(['--help'])
  const between = (from, to) => {
    const start = stdout.indexOf(from)
    assert.notEqual(start, -1, `USAGE is missing "${from}"`)
    const end = stdout.indexOf(to, start + from.length)
    return stdout.slice(start, end === -1 ? undefined : end)
  }
  const conformance = between('  interlock conformance', '  interlock domain-context')
  assert.ok(conformance.includes('--living'), conformance)
  assert.ok(conformance.includes('--base'), conformance)
  const mergeConfidence = between('  interlock merge-confidence', '  interlock report')
  assert.ok(mergeConfidence.includes('--run'), mergeConfidence)
  assert.doesNotMatch(stdout, /no input\s+to this version can read MERGE/)
  assert.doesNotMatch(stdout, /read unobserved until their producer lands/)
  // The detail text still tells a reader what an exit of 1 means.
  assert.match(stdout, /Exit 1 alone does not tell the two apart/)
})

test('limits --json carries the merge bands as their own group, ceiling table included', () => {
  const out = runJson(['limits'])
  assert.deepEqual(out.mergeBands, JSON.parse(JSON.stringify(MERGE_BANDS)))
  assert.deepEqual(out.mergeBands.ceiling, { ...MERGE_BANDS.ceiling })
  assert.equal(out.limits.maxWarningsForMerge, undefined, 'the merge bands are not entries of the iteration-count limits')
})

// --- judge-against-base-and-living-specs: the four new commands and the --base flag --
//
// What only the binary can get wrong: which ref a list is read from, that an
// unresolvable ref or a bad baseline ends the command with nothing on stdout,
// that a temporary worktree never outlives the command, and that the verdict's
// new signals are fed from the repository. The pure modules carry their own
// tests (coverage, spec-text, spec-audit, domain-context, review-policy); a
// fixture here is only as large as the wiring needs.
//
// Several JSON field names below (`capabilities`, `via`, `totals`, `flags`,
// `unreadable`, `humanPaths`, `differsFromBase`, `anomalies.requirementCitations`)
// are this file's statement of the CLI contract, taken from the change's design.

const GIT_IDENTITY = {
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}

function gitAt(root, ...args) {
  return spawnSync('git', args, { cwd: root, encoding: 'utf8', env: { ...process.env, ...GIT_IDENTITY } })
}

/** Write `files` into a checkout and commit them; returns the new commit. */
function commitFiles(root, files, message = 'next') {
  for (const [rel, body] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true })
    writeFileSync(join(root, rel), body)
  }
  gitAt(root, 'add', '-A')
  gitAt(root, 'commit', '-q', '-m', message)
  return gitAt(root, 'rev-parse', 'HEAD').stdout.trim()
}

/** `git worktree list` rows: one means only the main checkout exists. */
const worktreeCount = root =>
  gitAt(root, 'worktree', 'list', '--porcelain').stdout.split('\n').filter(l => l.startsWith('worktree ')).length

/** An lcov record instrumenting lines 1..n with the given hit counts. */
const lcovRecord = (path, hits) =>
  `SF:${path}\n` +
  hits.map((h, i) => `DA:${i + 1},${h}`).join('\n') +
  `\nLF:${hits.length}\nLH:${hits.filter(h => h > 0).length}\nend_of_record\n`

// --- verify baseline / verify coverage ----------------------------------------

const COVERAGE_ON = { enabled: true, command: 'node cov.mjs', report_path: 'coverage/lcov.info', format: 'lcov' }
const BASELINE_PATH = '.claude/testing/coverage-baseline.json'
// Seven lines, the last unhit: 6 of 7 is 85.7. The diff below adds lines 4 to 7,
// three of them hit: 75 over 4 changed lines.
const HEAD_HITS = [1, 1, 1, 1, 1, 1, 0]

/** Base commit with a three-line lib/a.mjs; the head commit grows it to seven lines. */
function coverageRepo(sub, baseFiles = {}) {
  const repo = gitRepo(sub, { 'lib/a.mjs': 'a1\na2\na3\n', ...baseFiles })
  const head = commitFiles(repo.root, { 'lib/a.mjs': 'a1\na2\na3\na4\na5\na6\na7\n' })
  return { root: repo.root, base: repo.sha, head }
}

function writeProfile(root, coverage) {
  mkdirSync(join(root, '.claude', 'testing'), { recursive: true })
  writeFileSync(
    join(root, '.claude', 'testing', 'profile.json'),
    JSON.stringify({ version: 1, unit: { command: 'npm test', cwd: '.' }, coverage })
  )
}

function writeHeadReport(root, hits = HEAD_HITS) {
  mkdirSync(join(root, 'coverage'), { recursive: true })
  writeFileSync(join(root, 'coverage', 'lcov.info'), lcovRecord('lib/a.mjs', hits))
}

function writeBaseline(root, over = {}) {
  mkdirSync(join(root, '.claude', 'testing'), { recursive: true })
  writeFileSync(
    join(root, BASELINE_PATH),
    JSON.stringify({
      schema: 'interlock.coverage-baseline/1',
      sha: over.sha,
      ref: 'main',
      totalPct: 80,
      generatedAt: '2026-01-01T00:00:00.000Z',
      ...over
    })
  )
}

/** A coverage command committed at the base: it writes a 50 percent report where it runs. */
const covScript = ({ exit = 0, marker = null } = {}) =>
  [
    "import { mkdirSync, writeFileSync, appendFileSync } from 'node:fs'",
    marker ? `appendFileSync(${JSON.stringify(marker)}, 'ran\\n')` : '',
    "mkdirSync('coverage', { recursive: true })",
    "writeFileSync('coverage/lcov.info', 'SF:lib/a.mjs\\nLF:10\\nLH:5\\nend_of_record\\n')",
    `process.exit(${exit})`
  ].join('\n') + '\n'

const COVERAGE_INPUT_FIELDS = [
  'baseIsAncestor', 'baseSha', 'baseTotalPct', 'changedLines', 'configured', 'diffPct', 'headTotalPct',
  'unreportedAddedLines', 'unreportedFiles'
]

test('verify baseline records the total of a report on this commit, and refuses a report with none', () => {
  const repo = coverageRepo('cov-baseline-repo')
  const report = file('cov-baseline-report.lcov', lcovRecord('lib/a.mjs', [1, 1, 1, 1, 0]))
  const ok = run(['verify', 'baseline', '--report', report, '--root', repo.root])
  assert.equal(ok.code, 0, ok.stderr)
  const target = join(repo.root, BASELINE_PATH)
  const written = JSON.parse(readFileSync(target, 'utf8'))
  assert.equal(written.schema, 'interlock.coverage-baseline/1')
  assert.equal(written.sha, repo.head, 'the commit the report was taken on')
  assert.equal(written.ref, 'main', 'the branch it was taken on')
  assert.equal(written.totalPct, 80)
  assert.ok(!Number.isNaN(Date.parse(written.generatedAt)), `generatedAt: ${written.generatedAt}`)

  // No instrumented line, and no report at all: exit 1, the previous file untouched.
  const before = readFileSync(target, 'utf8')
  const noTotal = file('cov-baseline-empty.lcov', 'SF:lib/a.mjs\nend_of_record\n')
  const refused = run(['verify', 'baseline', '--report', noTotal, '--root', repo.root])
  assert.equal(refused.code, 1)
  assert.match(refused.stderr, /total/i)
  assert.equal(readFileSync(target, 'utf8'), before, 'a refused write leaves the previous baseline in place')

  const missing = join(dir, 'cov-baseline-no-such.lcov')
  const unreadable = run(['verify', 'baseline', '--report', missing, '--root', repo.root])
  assert.equal(unreadable.code, 1)
  assert.ok(unreadable.stderr.includes(missing), unreadable.stderr)
  assert.equal(readFileSync(target, 'utf8'), before)

  // A named path is written instead of the default one.
  const custom = join(dir, 'cov-baseline-custom.json')
  const named = run(['verify', 'baseline', '--report', report, '--baseline', custom, '--root', repo.root])
  assert.equal(named.code, 0, named.stderr)
  assert.equal(JSON.parse(readFileSync(custom, 'utf8')).totalPct, 80)
  assert.equal(readFileSync(target, 'utf8'), before, 'the default path is not touched when another is named')
})

test('verify coverage prints configured: false, and nothing else, when the profile declares no coverage', () => {
  let n = 0
  for (const coverage of [
    { ...COVERAGE_ON, enabled: false },
    { ...COVERAGE_ON, command: null }
  ]) {
    const repo = coverageRepo(`cov-unconfigured-${n++}`)
    writeProfile(repo.root, coverage)
    const out = runJson(['verify', 'coverage', '--base', repo.base, '--root', repo.root])
    assert.equal(out.configured, false, JSON.stringify(coverage))
    for (const key of ['headTotalPct', 'baseTotalPct', 'baseSha', 'diffPct', 'changedLines']) {
      assert.equal(out[key], null, `${key} is absent, not a measured figure`)
    }
  }
})

test('verify coverage exits 1 with an empty stdout for a missing report, an unsupported format and a corrupt baseline', () => {
  const missing = coverageRepo('cov-missing-report')
  writeProfile(missing.root, COVERAGE_ON)
  const noReport = run(['verify', 'coverage', '--base', missing.base, '--root', missing.root, '--json'])
  assert.equal(noReport.code, 1)
  assert.equal(noReport.stdout, '', 'the verdict reads an unproduced input as unobserved, never as clean')
  assert.ok(noReport.stderr.includes('coverage/lcov.info'), noReport.stderr)
  assert.match(noReport.stderr, /coverage command/)

  const xml = coverageRepo('cov-unsupported-format')
  writeProfile(xml.root, { ...COVERAGE_ON, report_path: 'coverage/cobertura.xml', format: 'cobertura' })
  mkdirSync(join(xml.root, 'coverage'), { recursive: true })
  writeFileSync(join(xml.root, 'coverage', 'cobertura.xml'), '<coverage/>\n')
  const unsupported = run(['verify', 'coverage', '--base', xml.base, '--root', xml.root, '--json'])
  assert.equal(unsupported.code, 1)
  assert.equal(unsupported.stdout, '')
  assert.ok(unsupported.stderr.includes('coverage/cobertura.xml'), unsupported.stderr)
  assert.match(unsupported.stderr, /lcov/, 'it names the one supported format')

  let n = 0
  for (const corrupt of [{ schema: undefined }, { totalPct: 101 }, { totalPct: 'high' }]) {
    const repo = coverageRepo(`cov-corrupt-baseline-${n++}`)
    writeProfile(repo.root, COVERAGE_ON)
    writeHeadReport(repo.root)
    writeBaseline(repo.root, { sha: repo.base, ...corrupt })
    const r = run(['verify', 'coverage', '--base', repo.base, '--root', repo.root, '--json'])
    assert.equal(r.code, 1, JSON.stringify(corrupt))
    assert.equal(r.stdout, '', 'a corrupt baseline is never read as no baseline')
    assert.ok(r.stderr.includes('coverage-baseline.json'), r.stderr)
  }
})

test('verify coverage dies without --base, and on a ref that names no commit', () => {
  const repo = coverageRepo('cov-needs-base')
  writeProfile(repo.root, COVERAGE_ON)
  writeHeadReport(repo.root)

  const none = run(['verify', 'coverage', '--root', repo.root, '--json'])
  assert.equal(none.code, 1)
  assert.equal(none.stdout, '', 'the diff is the base: without it the reader would be handed changedLines: null')
  assert.match(none.stderr, /--base/)
  assert.match(none.stderr, /required/)

  const bad = run(['verify', 'coverage', '--base', 'no-such-ref-anywhere', '--root', repo.root, '--json'])
  assert.equal(bad.code, 1)
  assert.equal(bad.stdout, '')
  assert.match(bad.stderr, /no-such-ref-anywhere/)
})

test('verify coverage prints exactly the nine fields the merge verdict reads, from the report, the baseline and the diff', () => {
  const repo = coverageRepo('cov-happy')
  writeProfile(repo.root, COVERAGE_ON)
  writeHeadReport(repo.root)
  writeBaseline(repo.root, { sha: repo.base })
  const r = run(['verify', 'coverage', '--base', repo.base, '--root', repo.root, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(Object.keys(out).sort(), COVERAGE_INPUT_FIELDS, 'figures only: no band, no verdict')
  assert.deepEqual(out, {
    configured: true,
    headTotalPct: 85.7,
    baseTotalPct: 80,
    baseSha: repo.base,
    baseIsAncestor: true,
    diffPct: 75,
    changedLines: 4,
    // Every changed source file is in the report: an empty list, stated.
    unreportedFiles: [],
    unreportedAddedLines: 0
  })
})

// A changed source file the report holds no record for (design D13 of
// label-and-harden-the-merge-verdict). The head commit adds both files; the
// report still lists lib/a.mjs alone.
test('verify coverage names a new source file the report does not list, with its added lines, and leaves the figures alone', () => {
  const repo = coverageRepo('cov-unreported')
  const forty = Array.from({ length: 40 }, (_, i) => `export const line${i} = ${i}`).join('\n') + '\n'
  commitFiles(repo.root, { 'lib/fresh.mjs': forty, 'test/fresh.test.mjs': "import '../lib/fresh.mjs'\n", 'docs/fresh.md': '# fresh\n' })
  writeProfile(repo.root, COVERAGE_ON)
  writeHeadReport(repo.root)
  const out = runJson(['verify', 'coverage', '--base', repo.base, '--root', repo.root])
  assert.deepEqual(Object.keys(out).sort(), COVERAGE_INPUT_FIELDS)
  assert.deepEqual(out.unreportedFiles, ['lib/fresh.mjs'], 'the source file only: a test and a document are never listed')
  assert.equal(out.unreportedAddedLines, 40)
  // What the report did measure is what it was without that file.
  assert.equal(out.diffPct, 75)
  assert.equal(out.changedLines, 4)

  // The text form says it too.
  const text = run(['verify', 'coverage', '--base', repo.base, '--root', repo.root])
  assert.equal(text.code, 0, text.stderr)
  assert.ok(text.stdout.includes('lib/fresh.mjs'), text.stdout)
})

test('verify coverage lists no test file the report lacks, and prints both unreported fields as null with no coverage configured', () => {
  const repo = coverageRepo('cov-unreported-test-only')
  commitFiles(repo.root, { 'test/fresh.test.mjs': 'export {}\n' })
  writeProfile(repo.root, COVERAGE_ON)
  writeHeadReport(repo.root)
  const out = runJson(['verify', 'coverage', '--base', repo.base, '--root', repo.root])
  assert.deepEqual(out.unreportedFiles, [])
  assert.equal(out.unreportedAddedLines, 0)

  const bare = coverageRepo('cov-unreported-not-configured')
  commitFiles(bare.root, { 'lib/fresh.mjs': 'export {}\n' })
  const none = runJson(['verify', 'coverage', '--base', bare.base, '--root', bare.root])
  assert.deepEqual(Object.keys(none).sort(), COVERAGE_INPUT_FIELDS)
  assert.equal(none.configured, false)
  assert.equal(none.unreportedFiles, null)
  assert.equal(none.unreportedAddedLines, null)
})

test('verify coverage with no baseline anywhere leaves every base field empty and still judges the changed lines', () => {
  const repo = coverageRepo('cov-no-baseline')
  writeProfile(repo.root, COVERAGE_ON)
  writeHeadReport(repo.root)
  const out = runJson(['verify', 'coverage', '--base', repo.base, '--root', repo.root])
  assert.equal(out.configured, true)
  assert.equal(out.headTotalPct, 85.7)
  assert.equal(out.diffPct, 75)
  assert.equal(out.changedLines, 4)
  assert.equal(out.baseTotalPct, null)
  assert.equal(out.baseSha, null)
  assert.ok(out.baseIsAncestor === null || out.baseIsAncestor === false, `baseIsAncestor: ${out.baseIsAncestor}`)
})

test('verify coverage reports whether the baseline commit is an ancestor of HEAD, whatever its age, from the repository', () => {
  const repo = coverageRepo('cov-ancestry')
  // A sibling branch the head does not descend from.
  gitAt(repo.root, 'checkout', '-q', '-b', 'sibling', repo.base)
  const sibling = commitFiles(repo.root, { 'lib/sibling.mjs': 's\n' })
  gitAt(repo.root, 'checkout', '-q', 'main')
  writeProfile(repo.root, COVERAGE_ON)
  writeHeadReport(repo.root)

  writeBaseline(repo.root, { sha: repo.base })
  const onHistory = runJson(['verify', 'coverage', '--base', repo.base, '--root', repo.root])
  assert.equal(onHistory.baseSha, repo.base)
  assert.equal(onHistory.baseIsAncestor, true)

  writeBaseline(repo.root, { sha: sibling })
  const elsewhere = runJson(['verify', 'coverage', '--base', repo.base, '--root', repo.root])
  assert.equal(elsewhere.baseSha, sibling, 'the baseline is still named, so the verdict can say why it is unobserved')
  assert.equal(elsewhere.baseIsAncestor, false)
})

test('verify coverage --compute-base records a baseline for the merge base and leaves no worktree behind', () => {
  const repo = coverageRepo('cov-compute-base', { 'cov.mjs': covScript() })
  writeProfile(repo.root, COVERAGE_ON)
  writeHeadReport(repo.root)

  const r = run(['verify', 'coverage', '--base', repo.base, '--compute-base', '--root', repo.root, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.baseTotalPct, 50, 'the coverage command ran on the merge base, not on the head')
  assert.equal(out.baseSha, repo.base)
  assert.equal(out.baseIsAncestor, true)
  assert.match(r.stderr, /baseline/i, 'it says it recorded one')

  const recorded = JSON.parse(readFileSync(join(repo.root, BASELINE_PATH), 'utf8'))
  assert.equal(recorded.sha, repo.base)
  assert.equal(recorded.totalPct, 50)
  assert.equal(worktreeCount(repo.root), 1, gitAt(repo.root, 'worktree', 'list').stdout)
})

test('verify coverage --compute-base exits 1 naming the command and its status, and cleans up after a failing run', () => {
  const repo = coverageRepo('cov-compute-base-fails', { 'cov.mjs': covScript({ exit: 3 }) })
  writeProfile(repo.root, COVERAGE_ON)
  writeHeadReport(repo.root)

  const r = run(['verify', 'coverage', '--base', repo.base, '--compute-base', '--root', repo.root, '--json'])
  assert.equal(r.code, 1)
  assert.equal(r.stdout, '')
  assert.ok(r.stderr.includes('node cov.mjs'), r.stderr)
  assert.match(r.stderr, /\b3\b/, 'the exit status')
  assert.equal(worktreeCount(repo.root), 1, 'the worktree is removed whether the command passed or not')
  assert.equal(existsSync(join(repo.root, BASELINE_PATH)), false, 'a failed measurement records nothing')
})

test('verify coverage --compute-base creates no worktree and runs no command when a usable baseline exists', () => {
  const marker = join(dir, 'cov-compute-marker.txt')
  const repo = coverageRepo('cov-compute-base-usable', { 'cov.mjs': covScript({ marker }) })
  writeProfile(repo.root, COVERAGE_ON)
  writeHeadReport(repo.root)
  writeBaseline(repo.root, { sha: repo.base, totalPct: 80 })

  const out = runJson(['verify', 'coverage', '--base', repo.base, '--compute-base', '--root', repo.root])
  assert.equal(existsSync(marker), false, 'the coverage command ran')
  assert.equal(out.baseTotalPct, 80, 'the existing baseline is the base figure')
  assert.equal(out.baseSha, repo.base)
  assert.equal(worktreeCount(repo.root), 1)
})

// --- review / review-policy --base --------------------------------------------

/** A checkout whose first commit may hold a REVIEW.md, tagged `policy-base`. */
function policyRepo(sub, committed, extra = {}) {
  const repo = gitRepo(sub, {
    'lib/a.mjs': 'a\n',
    'dist/x.js': 'x\n',
    ...(committed === null ? {} : { 'REVIEW.md': committed }),
    ...extra
  })
  gitAt(repo.root, 'tag', 'policy-base')
  return repo
}

const POLICY_FINDINGS = [
  { dimension: 'typescript', severity: 'blocker', title: 'lib blocker', file: 'lib/a.mjs' },
  { dimension: 'typescript', severity: 'blocker', title: 'dist blocker', file: 'dist/x.js' }
]

/** Two real votes per title: survival is decided by the lists, not by the vote. */
const realVerdicts = titles =>
  titles.flatMap(findingTitle => [
    { findingTitle, isReal: true, refinedSeverity: 'blocker', qualityScore: 9 },
    { findingTitle, isReal: true, qualityScore: 8 }
  ])

const reviewArgs = (repo, findings, ...extra) => [
  'review',
  '--findings', file(`rb-findings-${repo.root.split('/').pop()}.json`, findings),
  '--verdicts', file(`rb-verdicts-${repo.root.split('/').pop()}.json`, realVerdicts(findings.map(f => f.title))),
  '--root', repo.root,
  ...extra
]

test('review --base applies the exclusions committed at the ref, not the ones the working tree adds', () => {
  const repo = policyRepo('rb-lists', '## Do Not Report\n- dist/\n')
  writeFileSync(join(repo.root, 'REVIEW.md'), '## Do Not Report\n- dist/\n- lib/\n')

  const out = JSON.parse(run([...reviewArgs(repo, POLICY_FINDINGS, '--base', 'policy-base'), '--json']).stdout)
  assert.deepEqual(out.surviving.map(f => f.title), ['lib blocker'], 'a pull request cannot exclude its own paths')
  assert.deepEqual(out.droppedByPolicy.map(f => f.title), ['dist blocker'])

  const text = run(reviewArgs(repo, POLICY_FINDINGS, '--base', 'policy-base'))
  assert.equal(text.code, 0, text.stderr)
  assert.match(text.stdout, /differs/i)
  assert.ok(text.stdout.includes('policy-base'), 'it names the reference whose lists were applied')

  // Without a base, the working tree is read exactly as before.
  const plain = JSON.parse(run([...reviewArgs(repo, POLICY_FINDINGS), '--json']).stdout)
  assert.deepEqual(plain.surviving, [], 'the working-tree exclusion applies when no base is given')
})

test('review --base says nothing about a copy that matches the ref, or differs only in line endings', () => {
  const same = policyRepo('rb-same', '## Do Not Report\n- dist/\n')
  const r = run(reviewArgs(same, POLICY_FINDINGS, '--base', 'policy-base'))
  assert.equal(r.code, 0, r.stderr)
  assert.doesNotMatch(r.stdout, /differs/i)
  // The absence of a sentence proves nothing on its own: the policy read says it, as a fact.
  const asked = ['review-policy', '--base', 'policy-base', '--json']
  assert.equal(JSON.parse(run([...asked, '--root', same.root]).stdout).differsFromBase, false)

  const crlf = policyRepo('rb-crlf', '## Do Not Report\r\n- dist/\r\n')
  writeFileSync(join(crlf.root, 'REVIEW.md'), '## Do Not Report\n- dist/\n')
  const c = run(reviewArgs(crlf, POLICY_FINDINGS, '--base', 'policy-base'))
  assert.equal(c.code, 0, c.stderr)
  assert.doesNotMatch(c.stdout, /differs/i, 'a line-ending difference is not a difference')
  assert.equal(JSON.parse(run([...asked, '--root', crlf.root]).stdout).differsFromBase, false)
})

test('review --base with no REVIEW.md at the ref declares no lists, reports no problem, and says the working copy differs', () => {
  const repo = policyRepo('rb-absent', null)
  writeFileSync(join(repo.root, 'REVIEW.md'), '## Do Not Report\n- lib/\n')
  const r = run([...reviewArgs(repo, POLICY_FINDINGS, '--base', 'policy-base'), '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.counts.droppedByPolicy, 0, 'the working copy’s exclusion is not applied')
  assert.deepEqual(out.policyProblems, [])
  assert.match(run(reviewArgs(repo, POLICY_FINDINGS, '--base', 'policy-base')).stdout, /differs/i)
})

test('review --base and review-policy --base refuse a ref that names no commit and a ref that reads as an option', () => {
  const repo = policyRepo('rb-bad-ref', '## Do Not Report\n- dist/\n')
  for (const head of [reviewArgs(repo, POLICY_FINDINGS), ['review-policy', '--root', repo.root]]) {
    const bad = run([...head, '--base', 'no-such-ref-anywhere', '--json'])
    assert.equal(bad.code, 1, head[0])
    assert.equal(bad.stdout, '', 'no review result is printed')
    assert.match(bad.stderr, /no-such-ref-anywhere/)

    const option = run([...head, '--base', '-p', '--json'])
    assert.equal(option.code, 1, head[0])
    assert.equal(option.stdout, '')
    assert.match(option.stderr, /must name a ref/)

    const valueless = run([...head, '--base'])
    assert.equal(valueless.code, 1, head[0])
    assert.match(valueless.stderr, /--base needs a ref/)
  }
})

const TOOL_GUARDS_SPEC = [
  '# hooks/tool-guards Specification',
  '',
  '## Purpose',
  '',
  'Guards.',
  '',
  '## Requirements',
  '',
  '### Requirement: Every guard SHALL fail open',
  '',
  'A guard SHALL allow on anything it cannot establish.',
  '',
  '#### Scenario: Happy path — an unknown stage',
  '',
  '- **GIVEN** an unknown stage',
  '- **WHEN** the guard runs',
  '- **THEN** it allows',
  ''
].join('\n')

test('review --base checks a requirement citation at the ref, reports a failed one, and still adjudicates the finding', () => {
  const repo = policyRepo('rb-citations', null, { 'openspec/specs/hooks/tool-guards/spec.md': TOOL_GUARDS_SPEC })
  // The working tree gains a requirement the ref does not have.
  writeFileSync(
    join(repo.root, 'openspec/specs/hooks/tool-guards/spec.md'),
    `${TOOL_GUARDS_SPEC}\n### Requirement: Working tree only SHALL not be citable at the ref\n\nText.\n`
  )
  const cite = heading => `openspec/specs/hooks/tool-guards/spec.md#${heading}`
  const findings = [
    { dimension: 'domain', severity: 'blocker', title: 'cites a real requirement', file: 'lib/a.mjs', requirement: cite('Every guard SHALL fail open') },
    { dimension: 'domain', severity: 'blocker', title: 'cites a requirement only the working tree has', file: 'lib/a.mjs', requirement: cite('Working tree only SHALL not be citable at the ref') },
    { dimension: 'domain', severity: 'blocker', title: 'cites outside the living specs', file: 'lib/a.mjs', requirement: 'openspec/changes/x/specs/a/spec.md#A requirement' }
  ]

  const r = run([...reviewArgs(repo, findings, '--base', 'policy-base'), '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(
    out.anomalies.requirementCitations.map(a => a.title).sort(),
    ['cites a requirement only the working tree has', 'cites outside the living specs'],
    'a valid citation is accepted silently'
  )
  for (const anomaly of out.anomalies.requirementCitations) {
    assert.ok(anomaly.requirement && anomaly.problem, JSON.stringify(anomaly))
  }
  assert.equal(out.counts.surviving, 3, 'a broken citation never drops a finding')
  assert.match(run(reviewArgs(repo, findings, '--base', 'policy-base')).stdout, /ANOMALY.*requirement/i)

  // Without a base the citation is checked against the working tree.
  const plain = JSON.parse(run([...reviewArgs(repo, findings), '--json']).stdout)
  assert.deepEqual(plain.anomalies.requirementCitations.map(a => a.title), ['cites outside the living specs'])
})

test('review reports a domain blocker that cites no requirement, still adjudicates it, and stays quiet about a domain warning', () => {
  const repo = policyRepo('rb-domain-blocker', null)
  const findings = [
    { dimension: 'domain', severity: 'blocker', title: 'contradiction with no citation', file: 'lib/a.mjs' },
    { dimension: 'domain', severity: 'warning', title: 'unspecified behaviour', file: 'lib/a.mjs' }
  ]
  const out = JSON.parse(run([...reviewArgs(repo, findings), '--json']).stdout)
  assert.deepEqual(out.anomalies.requirementCitations.map(a => a.title), ['contradiction with no citation'])
  assert.match(out.anomalies.requirementCitations[0].problem, /cites no requirement/)
  assert.equal(out.counts.surviving, 2, 'the blocker is adjudicated, not dropped or re-banded')
})

test('review-policy --base prints the always-human-review list from the ref beside the exclusions, and the prose from the working tree', () => {
  const repo = policyRepo(
    'rp-human',
    '## Do Not Report\n- dist/\n\n## Always Human Review\n- lib/release/\n- ./.github/workflows\n'
  )
  writeFileSync(
    join(repo.root, 'REVIEW.md'),
    '## What "Important" means\nData loss only.\n\n## Do Not Report\n- dist/\n\n## Always Human Review\n- docs/\n'
  )

  const out = JSON.parse(run(['review-policy', '--base', 'policy-base', '--root', repo.root, '--json']).stdout)
  assert.deepEqual(out.humanPaths, ['lib/release', '.github/workflows'], 'canonical form, read from the ref')
  assert.deepEqual(out.excludePaths, ['dist'])
  assert.match(out.prose, /Data loss only/, 'the prose is the working tree’s')
  assert.equal(out.differsFromBase, true)

  const text = run(['review-policy', '--base', 'policy-base', '--root', repo.root])
  assert.equal(text.code, 0, text.stderr)
  assert.match(text.stdout, /human-review:.*lib\/release/)
  assert.ok(text.stdout.includes('policy-base'), text.stdout)

  const working = JSON.parse(run(['review-policy', '--root', repo.root, '--json']).stdout)
  assert.deepEqual(working.humanPaths, ['docs'], 'without a base both lists come from the working tree, as before')
})

test('review-policy --base reads artifactChecks from the ref and reports differsFromBase when the working copy adds one', () => {
  const committed = '## Artifact Review Lenses\n- agentic-harness\n\n## Artifact Checks\n- Does every task name its verification?\n'
  const repo = policyRepo('rp-artifact', committed)
  writeFileSync(join(repo.root, 'REVIEW.md'), committed + '- A check only the working copy holds\n')

  const out = JSON.parse(run(['review-policy', '--base', 'policy-base', '--root', repo.root, '--json']).stdout)
  assert.deepEqual(out.artifactChecks, ['Does every task name its verification?'], 'read from the ref, not the working copy')
  assert.deepEqual(out.artifactLenses, ['agentic-harness'])
  assert.equal(out.differsFromBase, true)

  const text = run(['review-policy', '--base', 'policy-base', '--root', repo.root])
  assert.equal(text.code, 0, text.stderr)
  assert.match(text.stdout, /artifact lenses: agentic-harness/)
  assert.match(text.stdout, /artifact checks: 1/)

  const working = JSON.parse(run(['review-policy', '--root', repo.root, '--json']).stdout)
  assert.equal(working.artifactChecks.length, 2, 'without a base both lists come from the working tree')
})

// --- merge-confidence --base: policy.humanPaths ---------------------------------

const said = signal => [signal.reason, ...(signal.evidence || [])].join('\n')

/** The base commit carries `policy`; the head commit adds `changed`. */
function humanPathsRepo(sub, policy, changed) {
  const files = Object.fromEntries(changed.map(p => [p, 'export {}\n']))
  return mergeBaseRepo(sub, files, policy === null ? {} : { 'REVIEW.md': policy })
}

const humanPathsRun = (repo, changed, ...extra) =>
  runJson(
    ['merge-confidence', 'add-widget-catalogue', '--root', repo.root, '--base', repo.base, '--changed', changed.join(','), ...extra],
    0
  )

test('policy.humanPaths is green when no listed path is touched and the policy is unchanged, and names the ref it read', () => {
  const changed = ['src/widgets/catalogue.ts']
  const repo = humanPathsRepo('mc-human-green', '## Always Human Review\n- lib/release/\n', changed)
  const signal = signalIn(humanPathsRun(repo, changed), 'policy.humanPaths')
  assert.equal(signal.band, 'green', said(signal))
  assert.deepEqual(signal.flags, [])
  assert.ok(
    said(signal).includes(repo.base) || said(signal).includes(repo.base.slice(0, 7)),
    `evidence names the reference: ${said(signal)}`
  )
})

test('policy.humanPaths is amber, for a person, naming a touched path and the listed path it falls under; the verdict is HUMAN', () => {
  const changed = ['src/widgets/catalogue.ts', 'lib/release/publish.mjs']
  const repo = humanPathsRepo('mc-human-touched', '## Always Human Review\n- lib/release/\n', changed)
  const out = humanPathsRun(repo, changed)
  const signal = signalIn(out, 'policy.humanPaths')
  assert.equal(signal.band, 'amber', said(signal))
  assert.equal(signal.kind, 'person')
  assert.ok(said(signal).includes('lib/release/publish.mjs'), said(signal))
  assert.match(said(signal), /lib\/release(?![\w.]|\/\w)/, `the listed path itself is named: ${said(signal)}`)
  assert.equal(out.verdict, 'HUMAN')
})

test('policy.humanPaths is amber naming REVIEW.md when the working copy differs from the base, and run.integrity does not move', () => {
  const changed = ['src/widgets/catalogue.ts', 'lib/release/publish.mjs']
  const policy = '## Always Human Review\n- lib/release/\n'
  const untouched = humanPathsRepo('mc-human-policy-same', policy, changed)
  const edited = humanPathsRepo('mc-human-policy-edited', policy, changed)
  writeFileSync(join(edited.root, 'REVIEW.md'), '## Always Human Review\n- docs/\n')

  const signal = signalIn(humanPathsRun(edited, changed), 'policy.humanPaths')
  assert.equal(signal.band, 'amber', said(signal))
  assert.equal(signal.kind, 'person')
  assert.ok(said(signal).includes('REVIEW.md'), said(signal))
  assert.ok(said(signal).includes('lib/release/publish.mjs'), 'the listed path from the base is still enforced')

  const pick = out => {
    const { band, kind, reason } = signalIn(out, 'run.integrity')
    return { band, kind, reason }
  }
  assert.deepEqual(pick(humanPathsRun(edited, changed)), pick(humanPathsRun(untouched, changed)))
})

test('policy.humanPaths is amber naming the problem when the committed section could not be read in full', () => {
  const changed = ['src/widgets/catalogue.ts']
  const repo = humanPathsRepo('mc-human-unreadable', '## Always Human Review\n- ../outside\n- lib/release/\n', changed)
  const signal = signalIn(humanPathsRun(repo, changed), 'policy.humanPaths')
  assert.equal(signal.band, 'amber', said(signal))
  assert.equal(signal.kind, 'person')
  assert.ok(said(signal).includes('../outside'), said(signal))
})

test('policy.humanPaths matches on the canonical path: ./lib/release covers lib/release/a.mjs and not lib/releasex/a.mjs', () => {
  const policy = '## Always Human Review\n- ./lib/release\n'
  const inside = ['lib/release/a.mjs']
  const beside = ['lib/releasex/a.mjs']
  assert.equal(signalIn(humanPathsRun(humanPathsRepo('mc-human-canon-in', policy, inside), inside), 'policy.humanPaths').band, 'amber')
  const other = signalIn(humanPathsRun(humanPathsRepo('mc-human-canon-out', policy, beside), beside), 'policy.humanPaths')
  assert.equal(other.band, 'green', said(other))
})

test('policy.humanPaths is green when the base has no REVIEW.md, and unobserved, for want of a base, without --base', () => {
  const changed = ['src/widgets/catalogue.ts']
  const absent = humanPathsRepo('mc-human-absent', null, changed)
  const green = signalIn(humanPathsRun(absent, changed), 'policy.humanPaths')
  assert.equal(green.band, 'green', said(green))

  const r = run(['merge-confidence', 'add-widget-catalogue', '--root', absent.root, '--changed', changed.join(','), '--json'])
  assert.equal(r.code, 0, r.stderr)
  const none = signalIn(JSON.parse(r.stdout), 'policy.humanPaths')
  assert.equal(none.band, 'unobserved')
  assert.match(none.reason, /no --base/)
})

// --- domain-context -------------------------------------------------------------

const GUARD_COMMIT = 'hooks/guard-commit.mjs'

function writeGraph(root, links) {
  mkdirSync(join(root, '.claude', 'graph'), { recursive: true })
  writeFileSync(
    join(root, '.claude', 'graph', 'graph.json'),
    JSON.stringify({ graph: { built_at: '2026-01-01T00:00:00Z' }, nodes: [], links })
  )
}

const specEdge = (spec, target, weight = 1) => ({
  source: `openspec:${spec}`,
  target: `file:${target}`,
  relation: 'implements_spec',
  confidence: 'INFERRED',
  source_file: spec,
  weight
})

const TOOL_GUARDS_PATH = 'openspec/specs/hooks/tool-guards/spec.md'

function domainRepo(sub, extra = {}) {
  return gitRepo(sub, {
    [TOOL_GUARDS_PATH]: TOOL_GUARDS_SPEC,
    [GUARD_COMMIT]: 'export {}\n',
    'lib/other.mjs': 'export {}\n',
    ...extra
  })
}

test('domain-context prints a selected capability, the file that linked it, and the text read at the reference', () => {
  const repo = domainRepo('dc-selected')
  writeGraph(repo.root, [specEdge(TOOL_GUARDS_PATH, GUARD_COMMIT)])
  // The working tree gains a requirement the reference does not have.
  writeFileSync(join(repo.root, TOOL_GUARDS_PATH), `${TOOL_GUARDS_SPEC}\n### Requirement: Working tree only\n\nText SHALL.\n`)

  const r = run(['domain-context', '--changed', GUARD_COMMIT, '--base', repo.sha, '--root', repo.root, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.selected, true)
  assert.equal(out.capabilities.length, 1)
  assert.equal(out.capabilities[0].capability, 'hooks/tool-guards')
  assert.equal(out.capabilities[0].via, 'linked')
  assert.deepEqual(out.capabilities[0].files, [GUARD_COMMIT])
  assert.equal(out.ref, repo.sha, 'the reference the text was read from')
  assert.ok(out.text.includes('Every guard SHALL fail open'), out.text)
  assert.ok(!out.text.includes('Working tree only'), 'the base is read at the reference, not the working tree')

  const text = run(['domain-context', '--changed', GUARD_COMMIT, '--base', repo.sha, '--root', repo.root])
  assert.equal(text.code, 0, text.stderr)
  assert.ok(text.stdout.includes('hooks/tool-guards'), text.stdout)
})

test('domain-context with no graph and nothing declared exits 0 with a spoken skip, naming the working tree as its base', () => {
  const repo = domainRepo('dc-skipped')
  const r = run(['domain-context', '--changed', 'lib/other.mjs', '--root', repo.root, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.selected, false)
  assert.match(JSON.stringify(out.skipped), /no graph/)
  assert.match(JSON.stringify(out), /working tree/i)
})

test('domain-context with no graph selects what the change declares and says the touched files were not mapped', () => {
  const repo = domainRepo('dc-declared', {
    'openspec/changes/tighten-guards/specs/hooks/tool-guards/spec.md': [
      '## MODIFIED Requirements',
      '',
      '### Requirement: Every guard SHALL fail open',
      '',
      'A guard SHALL allow on anything it cannot establish, including its own crash.',
      ''
    ].join('\n')
  })
  const r = run(['domain-context', 'tighten-guards', '--changed', 'lib/unmapped.mjs', '--root', repo.root, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.selected, true)
  assert.equal(out.capabilities[0].capability, 'hooks/tool-guards')
  assert.equal(out.capabilities[0].via, 'declared')
  assert.match(JSON.stringify(out.partial), /graph/)
})

test('domain-context with a graph that links nothing is not selected, not skipped, and records the unlinked paths', () => {
  const repo = domainRepo('dc-unlinked')
  writeGraph(repo.root, [specEdge(TOOL_GUARDS_PATH, GUARD_COMMIT), specEdge(TOOL_GUARDS_PATH, 'lib/half.mjs', 0.5)])
  const r = run(['domain-context', '--changed', 'lib/other.mjs,lib/half.mjs', '--root', repo.root, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.selected, false, 'a half-weight edge selects nothing')
  assert.ok(!out.skipped, 'an unlinked file is a gap the audit measures, not a review that degraded')
  assert.match(JSON.stringify(out.notSelected), /lib\/other\.mjs/)
})

test('domain-context exits 1 with an empty stdout on a base that names no commit', () => {
  const repo = domainRepo('dc-bad-ref')
  writeGraph(repo.root, [specEdge(TOOL_GUARDS_PATH, GUARD_COMMIT)])
  const r = run(['domain-context', '--changed', GUARD_COMMIT, '--base', 'no-such-ref-anywhere', '--root', repo.root, '--json'])
  assert.equal(r.code, 1)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /no-such-ref-anywhere/)
})

// --- spec-audit -----------------------------------------------------------------

const AUDIT_ALPHA = [
  '## Purpose',
  '',
  'Alpha.',
  '',
  '## Requirements',
  '',
  '### Requirement: Alpha SHALL list things',
  '',
  'Alpha SHALL list things and SHALL NOT drop one.',
  '',
  '#### Scenario: Happy path — lists',
  '',
  '- **GIVEN** things',
  '- **WHEN** listed',
  '- **THEN** all appear',
  '',
  '#### Scenario: Failure — a bad thing',
  '',
  '- **GIVEN** a bad thing',
  '- **WHEN** listed',
  '- **THEN** it is reported',
  '',
  '#### Scenario: Edge case — no things',
  '',
  '- **GIVEN** no things',
  '- **WHEN** listed',
  '- **THEN** none appear',
  '',
  '### Requirement: Alpha SHALL answer',
  '',
  'Alpha SHALL answer.',
  ''
].join('\n')

const AUDIT_BETA = [
  '## Purpose',
  '',
  'Beta.',
  '',
  '## Requirements',
  '',
  '### Requirement: Beta SHALL do a thing',
  '',
  'Beta SHALL do a thing.',
  '',
  '#### Scenario: Happy path — does it',
  '',
  '- **GIVEN** x',
  '- **WHEN** y',
  '- **THEN** z',
  ''
].join('\n')

function auditRepo(sub, specs) {
  const root = join(dir, sub)
  mkdirSync(root, { recursive: true })
  for (const [capability, text] of Object.entries(specs)) {
    mkdirSync(join(root, 'openspec', 'specs', capability), { recursive: true })
    writeFileSync(join(root, 'openspec', 'specs', capability, 'spec.md'), text)
  }
  return root
}

test('spec-audit exits 0 with no openspec/specs, and says no living spec exists instead of reporting zeros', () => {
  const root = join(dir, 'audit-empty')
  mkdirSync(root, { recursive: true })
  for (const args of [[], ['--json']]) {
    const r = run(['spec-audit', '--root', root, ...args])
    assert.equal(r.code, 0, r.stderr)
    assert.match(r.stdout, /no living spec/i)
  }
  const out = runJson(['spec-audit', '--root', root])
  assert.equal(out.totals?.requirements ?? null, null, 'absent, not zero')
  assert.equal(out.totals?.scenarios ?? null, null)
  assert.deepEqual(out.capabilities ?? [], [])
})

test('spec-audit exits 0 on a corpus with flagged capabilities, and --json carries per-capability entries and totals', () => {
  const root = auditRepo('audit-corpus', { 'alpha/one': AUDIT_ALPHA, 'beta/two': AUDIT_BETA })
  const text = run(['spec-audit', '--root', root])
  assert.equal(text.code, 0, 'an audit that failed a build would be a gate by accident')

  const r = run(['spec-audit', '--root', root, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  const alpha = out.capabilities.find(c => c.capability === 'alpha/one')
  const beta = out.capabilities.find(c => c.capability === 'beta/two')
  assert.equal(alpha.requirements, 2)
  assert.equal(alpha.scenarios, 3)
  assert.deepEqual(alpha.flags, [], 'one bound line, a Failure scenario and an Edge case scenario')
  assert.equal(beta.requirements, 1)
  assert.equal(beta.scenarios, 1)
  assert.deepEqual([...beta.flags].sort(), ['no-bound', 'no-edge-case', 'no-failure-scenario'])
  assert.equal(out.totals.requirements, 3)
  assert.equal(out.totals.scenarios, 4)
  assert.equal(out.totals.specs, 2)
  // No graph was built: the link measures are absent with a reason, not zero.
  assert.match(JSON.stringify(out), /no graph/i)
})

test('spec-audit names a spec it cannot read, leaves it out of the totals, and still exits 0', { skip: isRoot() }, () => {
  const root = auditRepo('audit-unreadable', { 'alpha/one': AUDIT_ALPHA, 'beta/two': AUDIT_BETA })
  const locked = join(root, 'openspec', 'specs', 'beta', 'two', 'spec.md')
  chmodSync(locked, 0o000)
  try {
    const r = run(['spec-audit', '--root', root, '--json'])
    assert.equal(r.code, 0, r.stderr)
    const out = JSON.parse(r.stdout)
    assert.equal(out.unreadable.length, 1)
    assert.ok(out.unreadable[0].path.includes('beta/two'), JSON.stringify(out.unreadable))
    assert.ok(out.unreadable[0].reason)
    assert.equal(out.totals.specs, 1, 'the totals say how many specs they cover')
    assert.equal(out.totals.requirements, 2)
  } finally {
    chmodSync(locked, 0o600)
  }
})

// =============================================================================
// A findings input with no findings list (label-and-harden-the-merge-verdict,
// design D10): `gate`, `review` and `remediate` exit 1 with the reason on
// stderr and nothing on stdout, as they do for a file they cannot read.
// =============================================================================

const LISTED_BLOCKER = {
  dimension: 'language',
  severity: 'blocker',
  file: 'lib/a.mjs',
  title: 'the loop drops the last row',
  description: 'off by one in the loop bound'
}

for (const [label, argv] of [
  ['gate', path => ['gate', '--findings', path]],
  ['review', path => ['review', '--findings', path, '--verdicts', file('nfl-verdicts.json', [])]],
  ['remediate', path => ['remediate', '--findings', path]]
]) {
  test(`${label} refuses an input that carries no findings list: exit 1, the reason on stderr, nothing on stdout`, () => {
    for (const [name, body] of [
      ['empty-object', {}],
      ['other-keys', { summary: 'nothing to report', counts: { blocker: 0 } }],
      ['a-number', 7],
      // `file` writes a string as it is, so the JSON string is spelt with its quotes.
      ['a-string', '"clean"']
    ]) {
      const path = file(`nfl-${label}-${name}.json`, body)
      for (const json of [[], ['--json']]) {
        const r = run([...argv(path), ...json])
        assert.equal(r.code, 1, `${label} ${name} ${json.join('')}: ${r.stdout}`)
        assert.equal(r.stdout, '', `${label} ${name}: stdout must be empty`)
        assert.ok(r.stderr.includes('no findings list'), r.stderr)
      }
    }
  })
}

test('gate handed the record interlock review --json prints blocks on its surviving blocker and lists it', () => {
  const findings = file('nfl-record-findings.json', [{ dimension: 'language', findings: [LISTED_BLOCKER] }])
  const verdicts = file('nfl-record-verdicts.json', [])
  const reviewed = run(['review', '--findings', findings, '--verdicts', verdicts, '--json'])
  assert.equal(reviewed.code, 0, reviewed.stderr)
  const record = JSON.parse(reviewed.stdout)
  assert.equal(record.surviving.length, 1, 'precondition: the review left one surviving blocker')
  assert.ok(!Array.isArray(record.findings), 'precondition: the record carries no findings key')

  const recordPath = file('nfl-record.json', record)
  const gated = run(['gate', '--findings', recordPath])
  assert.equal(gated.code, 1)
  assert.match(gated.stdout, /GATE BLOCKED/)
  assert.ok(gated.stdout.includes(LISTED_BLOCKER.title), gated.stdout)

  // The remediation plan reads the same list.
  const planned = runJson(['remediate', '--findings', recordPath])
  assert.equal(planned.counts.blockers, 1)
})

test('an empty list, and a record whose surviving list is empty, each pass the gate with zero findings', () => {
  for (const [name, body] of [['list', []], ['record', { surviving: [], dismissed: [LISTED_BLOCKER], counts: { raised: 1, surviving: 0 } }]]) {
    const out = runJson(['gate', '--findings', file(`nfl-empty-${name}.json`, body)])
    assert.equal(out.passed, true, name)
    assert.equal(out.total, 0, name)
  }
  // And nothing to fix is still a plan, exit 0.
  assert.equal(run(['remediate', '--findings', file('nfl-empty-plan.json', [])]).code, 0)
  assert.equal(run(['review', '--findings', file('nfl-empty-review.json', []), '--verdicts', file('nfl-empty-verdicts.json', [])]).code, 0)
})

// =============================================================================
// A glob-shaped item in an enforced list, at the merge verdict (design D11).
// The base commit holds the REVIEW.md, so its lists are the ones applied.
// =============================================================================

test('an always-human-review item src/** reads policy.humanPaths amber, for a person, naming the item', () => {
  const changed = ['src/widgets/catalogue.ts']
  const repo = humanPathsRepo('mc-human-pattern', '## Always Human Review\n- src/**\n', changed)
  const out = humanPathsRun(repo, changed)
  const signal = signalIn(out, 'policy.humanPaths')
  assert.equal(signal.band, 'amber', said(signal))
  assert.equal(signal.kind, 'person')
  assert.ok(said(signal).includes('"src/**"'), said(signal))
  assert.ok(said(signal).includes('Always Human Review'), said(signal))
  assert.notEqual(out.verdict, 'MERGE')
})

test('a do-not-report item docs/*.md is reported by review-policy and leaves policy.humanPaths green', () => {
  const changed = ['src/widgets/catalogue.ts']
  const repo = humanPathsRepo('mc-human-pattern-other-list', '## Do Not Report\n- docs/*.md\n', changed)
  const signal = signalIn(humanPathsRun(repo, changed), 'policy.humanPaths')
  assert.equal(signal.band, 'green', said(signal))

  const policy = runJson(['review-policy', '--root', repo.root, '--base', repo.base])
  assert.deepEqual(policy.excludePaths, [])
  assert.ok(policy.problems.some(p => p.includes('"Do Not Report" item "docs/*.md"')), policy.problems.join(' | '))
})

test('an always-human-review item app/[id]/ is a path: a file under it is amber by the path, and nothing is reported as a pattern', () => {
  const changed = ['app/[id]/page.tsx']
  const repo = humanPathsRepo('mc-human-brackets', '## Always Human Review\n- app/[id]/\n', changed)
  const signal = signalIn(humanPathsRun(repo, changed), 'policy.humanPaths')
  assert.equal(signal.band, 'amber', said(signal))
  assert.ok(said(signal).includes('app/[id]/page.tsx'), said(signal))
  assert.doesNotMatch(said(signal), /directory prefix/)
})

// =============================================================================
// note, evals triage --eval-dir: the compound-notes CLI and the triage join.
// The shapes the spec skill and the spec meter read by name are what these
// tests pin.
// =============================================================================

/** A repo root holding one change with the four artifact kinds. */
function changeRepo(label, change = 'add-the-thing', over = {}) {
  const root = join(dir, `change-${label}`)
  const changeDir = join(root, 'openspec', 'changes', change)
  mkdirSync(join(changeDir, 'specs', 'demo'), { recursive: true })
  writeFileSync(join(changeDir, 'proposal.md'), over.proposal ?? '# Add the thing\n\n## Why\n\nBecause.\n\n## What Changes\n\nA thing.\n')
  writeFileSync(join(changeDir, 'design.md'), over.design ?? '# Design\n\n## Decisions\n\nD1: reuse the helper.\n')
  writeFileSync(
    join(changeDir, 'tasks.md'),
    over.tasks ?? '## 1. Failing tests first\n\n- [ ] 1.1 Edit `lib/a.mjs`\n\n## 2. Make it green\n\n- [ ] 2.1 Wire `lib/c.mjs`\n'
  )
  writeFileSync(join(changeDir, 'specs', 'demo', 'spec.md'), '## ADDED Requirements\n\n### Requirement: The thing SHALL hold\n')
  if (over.decisions) writeFileSync(join(changeDir, 'decisions.md'), over.decisions)
  return { root, change, changeDir }
}

/** Run inside a repo root, with `--root` pinned so nothing reaches the live tree. */
function runAt(root, args, opts = {}) {
  return run([...args, '--root', root], { cwd: root, ...opts })
}

function runJsonAt(root, args, expectedCode = 0) {
  const r = runAt(root, [...args, '--json'])
  assert.equal(r.code, expectedCode, `expected exit ${expectedCode}, got ${r.code}: ${r.stderr}${r.stdout}`)
  let parsed
  assert.doesNotThrow(() => {
    parsed = JSON.parse(r.stdout)
  }, `--json did not emit parseable JSON for: ${args.join(' ')}\n${r.stdout}`)
  return parsed
}


const NOTES_HEADER =
  '# Compound notes\n\n| id | date | change | file | surprise | rule | source |\n' +
  '|----|------|--------|------|----------|------|--------|\n'

test('USAGE documents the note subcommands and the triage --eval-dir flag, and no advisor subcommand', () => {
  const { stdout } = run(['--help'])
  for (const name of ['interlock note', '--eval-dir']) {
    assert.ok(stdout.includes(name), `USAGE is missing "${name}"`)
  }
  for (const name of ['interlock advisor', 'interlock review-advisor', '--advisor-brief']) {
    assert.ok(!stdout.includes(name), `USAGE still names "${name}"`)
  }
})

test('the removed advisor subcommands exit non-zero and write nothing under the change', () => {
  const { root, change, changeDir } = changeRepo('advisor-removed')
  for (const args of [[ 'advisor', change, '--brief', '--json' ], [ 'review-advisor', change, '--check', '-', '--json' ]]) {
    const r = runAt(root, args, { input: '{}' })
    assert.notEqual(r.code, 0, `${args[0]} still exits 0`)
  }
  assert.equal(existsSync(join(changeDir, 'advisor.md')), false)
  assert.equal(existsSync(join(changeDir, 'review-advisor.md')), false)
  assert.equal(existsSync(join(root, '.claude', 'metrics')), false)
})

test('a leftover advisor.md changes nothing validate, ledger, ready or risk report', () => {
  // docs/16 tells a 1.7.0 user that an advisor.md already in a change folder is
  // left alone and nothing reads it. One full of risk words would move `risk` if
  // anything did.
  const { root, change, changeDir } = changeRepo('advisor-leftover')
  const findings = file('advisor-leftover-findings.json', [])
  const commands = [
    ['validate', change, '--json'],
    ['ledger', change, '--json'],
    ['ready', change, '--findings', findings, '--json'],
    ['risk', change, '--json']
  ]
  const answers = () => commands.map(args => {
    const r = runAt(root, args)
    return { args: args.join(' '), code: r.code, stdout: r.stdout }
  })
  const without = answers()
  writeFileSync(
    join(changeDir, 'advisor.md'),
    '# Advisor\n\nThis touches auth, session tokens, credentials, payments, a database migration, ' +
      'the public API and a breaking schema change. Security review required.\n'
  )
  assert.deepEqual(answers(), without)
})

// --- note: the compound-notes table --------------------------------------------

test('note add appends one row with the next free id and skips the same row twice', () => {
  const { root } = changeRepo('note-add')
  const args = [
    'note', 'add', '--change', 'add-x', '--file', 'lib/a.mjs',
    '--surprise', 'a sibling reader was missed', '--rule', 'Name every reader of the raw form.'
  ]
  const first = runJsonAt(root, args)
  assert.equal(first.appended, 1)
  assert.equal(first.skipped, 0)
  assert.equal(first.path, 'docs/notes/compound.md')
  const table = readFileSync(join(root, 'docs', 'notes', 'compound.md'), 'utf8')
  assert.ok(table.startsWith('# Compound notes'), table)
  assert.match(table, /^\| N1 \|/m)

  const again = runJsonAt(root, args)
  assert.equal(again.appended, 0)
  assert.equal(again.skipped, 1)
  assert.equal(readFileSync(join(root, 'docs', 'notes', 'compound.md'), 'utf8'), table, 'a skipped row changes no byte')
})

test('note derive appends one row per specGap finding and refuses an input with no findings list', () => {
  const { root } = changeRepo('note-derive')
  const findings = file('note-derive-findings.json', [
    { dimension: 'domain', severity: 'warning', file: 'lib/a.mjs', title: 'the raw form has a second reader', description: 'lib/b.mjs reads it too. It was missed.', suggestion: 'Name every reader of the raw form.', specGap: true },
    { dimension: 'domain', severity: 'warning', file: 'lib/b.mjs', title: 'not a gap', description: 'x', specGap: false },
    { dimension: 'qa', severity: 'suggestion', file: 'lib/c.mjs', title: 'no field', description: 'y' }
  ])
  const out = runJsonAt(root, ['note', 'derive', '--findings', findings, '--change', 'add-x'])
  assert.equal(out.appended, 1)
  assert.equal(out.skipped, 0)
  const table = readFileSync(join(root, 'docs', 'notes', 'compound.md'), 'utf8')
  assert.ok(table.includes('Name every reader of the raw form.'))
  assert.ok(!table.includes('not a gap'))

  const none = file('note-derive-nfl.json', { summary: 'nothing to report' })
  for (const json of [[], ['--json']]) {
    const r = runAt(root, ['note', 'derive', '--findings', none, '--change', 'add-x', ...json])
    assert.equal(r.code, 1, r.stdout)
    assert.equal(r.stdout, '')
    assert.ok(r.stderr.includes('no findings list'), r.stderr)
  }
})

test('note derive with no specGap survivor appends nothing and creates no file', () => {
  const { root } = changeRepo('note-derive-none')
  const findings = file('note-derive-none.json', [
    { dimension: 'qa', severity: 'suggestion', file: 'lib/c.mjs', title: 'no field', description: 'y' }
  ])
  const out = runJsonAt(root, ['note', 'derive', '--findings', findings, '--change', 'add-x'])
  assert.equal(out.appended, 0)
  assert.equal(out.skipped, 0)
  assert.equal(existsSync(join(root, 'docs', 'notes', 'compound.md')), false)
})

test('note derive prints COMPOUND NOTES NOT WRITTEN and exits 0 when the table\'s directory is read-only', { skip: isRoot() }, () => {
  const { root } = changeRepo('note-derive-readonly')
  const notesDir = join(root, 'docs', 'notes')
  mkdirSync(notesDir, { recursive: true })
  const findings = file('note-derive-ro.json', [
    { dimension: 'domain', severity: 'warning', file: 'lib/a.mjs', title: 'gap', description: 'd.', suggestion: 'Do r.', specGap: true }
  ])
  chmodSync(notesDir, 0o500)
  try {
    const text = runAt(root, ['note', 'derive', '--findings', findings, '--change', 'add-x'])
    assert.equal(text.code, 0, text.stderr)
    assert.match(text.stdout.split('\n')[0], /^COMPOUND NOTES NOT WRITTEN: \S/, text.stdout)

    const json = runAt(root, ['note', 'derive', '--findings', findings, '--change', 'add-x', '--json'])
    assert.equal(json.code, 0, json.stderr)
    assert.ok((json.stdout + json.stderr).includes('COMPOUND NOTES NOT WRITTEN: '), json.stdout + json.stderr)
    assert.equal(existsSync(join(notesDir, 'compound.md')), false)
  } finally {
    chmodSync(notesDir, 0o700)
  }
})

test('note match prints the rows whose file the change\'s tasks name, plus any --paths, with the omitted count', () => {
  const { root, change } = changeRepo('note-match')
  mkdirSync(join(root, 'docs', 'notes'), { recursive: true })
  writeFileSync(
    join(root, 'docs', 'notes', 'compound.md'),
    NOTES_HEADER +
      '| N1 | 2026-10-19 | add-x | lib/a.mjs | s1 | Do one. | run-1 |\n' +
      '| N2 | 2026-10-19 | add-x | lib/b.mjs | s2 | Do two. | run-1 |\n' +
      '| N3 | 2026-10-19 | add-y | lib/z.mjs | s3 | Do three. | run-2 |\n'
  )
  const out = runJsonAt(root, ['note', 'match', change])
  assert.deepEqual(Object.keys(out).sort(), ['change', 'omitted', 'rows', 'unreadable'], JSON.stringify(out))
  assert.equal(out.change, change)
  assert.deepEqual(out.rows.map(r => r.id), ['N1'], 'tasks.md names lib/a.mjs only')
  assert.equal(out.omitted, 0)
  assert.equal(out.unreadable, 0)
  assert.ok(!runAt(root, ['note', 'match', change]).stdout.includes('unreadable'), 'a clean table prints no unreadable line')

  const widened = runJsonAt(root, ['note', 'match', change, '--paths', 'lib/b.mjs'])
  assert.deepEqual(widened.rows.map(r => r.id), ['N1', 'N2'], 'table order, tasks paths and --paths together')
})

test('note match counts the malformed rows of a parseable table: unreadable in JSON, a text line in text', () => {
  const { root, change } = changeRepo('note-match-unreadable')
  mkdirSync(join(root, 'docs', 'notes'), { recursive: true })
  writeFileSync(
    join(root, 'docs', 'notes', 'compound.md'),
    NOTES_HEADER +
      '| N1 | 2026-10-19 | add-x | lib/a.mjs | s1 | Do one. | run-1 |\n' +
      '| N2 | 2026-10-19 | add-x | lib/b.mjs | too few cells |\n' +
      '| N1 | 2026-10-19 | add-x | lib/a.mjs | repeated id | Do again. | run-1 |\n'
  )
  const json = runJsonAt(root, ['note', 'match', change])
  assert.deepEqual(json.rows.map(r => r.id), ['N1'])
  assert.equal(json.unreadable, 2)
  const text = runAt(root, ['note', 'match', change])
  assert.equal(text.code, 0, text.stderr)
  assert.ok(text.stdout.split('\n').includes('compound notes: 2 rows unreadable'), text.stdout)
})

test('note match with no docs/notes/compound.md exits 0 with no rows and unreadable 0', () => {
  const { root, change } = changeRepo('note-match-absent')
  assert.equal(existsSync(join(root, 'docs', 'notes', 'compound.md')), false)
  const r = runAt(root, ['note', 'match', change, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(out.rows, [])
  assert.equal(out.omitted, 0)
  assert.equal(out.unreadable, 0)
  const text = runAt(root, ['note', 'match', change])
  assert.equal(text.code, 0, text.stderr)
  assert.ok(!text.stdout.includes('unreadable'), text.stdout)
})

test('note match on a table that exists but cannot be read exits 1 naming it, never "no notes matched"', { skip: isRoot() }, () => {
  const { root, change } = changeRepo('note-match-eacces')
  mkdirSync(join(root, 'docs', 'notes'), { recursive: true })
  const table = join(root, 'docs', 'notes', 'compound.md')
  writeFileSync(table, NOTES_HEADER + '| N1 | 2026-10-19 | add-x | lib/a.mjs | s1 | Do one. | run-1 |\n')
  chmodSync(table, 0o000)
  try {
    for (const args of [['note', 'match', change], ['note', 'match', change, '--json']]) {
      const r = runAt(root, args)
      assert.equal(r.code, 1, `${args.join(' ')}: ${r.stdout}`)
      assert.ok(r.stderr.includes('docs/notes/compound.md'), r.stderr)
      assert.doesNotMatch(r.stdout, /no notes matched/)
    }
  } finally {
    chmodSync(table, 0o600)
  }
})

test('note match on a table that does not parse still exits 1', () => {
  const { root, change } = changeRepo('note-match-unparseable')
  mkdirSync(join(root, 'docs', 'notes'), { recursive: true })
  writeFileSync(join(root, 'docs', 'notes', 'compound.md'), '# Compound notes\n\nno table here\n')
  const r = runAt(root, ['note', 'match', change])
  assert.equal(r.code, 1, r.stdout)
  assert.ok(r.stderr.includes('docs/notes/compound.md'), r.stderr)
})

// --- evals triage --eval-dir: joining a typeless trial grader's type -----------

test('evals triage joins a typeless grader\'s type from graders/<name>.md under --eval-dir and names an untypable one', () => {
  const results = file('triage-typeless.json', {
    cases: [
      {
        name: 'spec-range-x',
        runs: [{ graders: [{ name: 'matches-label', passed: false }, { name: 'check-ran', passed: true }] }]
      }
    ]
  })
  const evalsDir = join(dir, 'triage-eval-dir')
  for (const [name, type] of [['matches-label', 'llm'], ['check-ran', 'tool_used']]) {
    const p = join(evalsDir, 'spec-range-x', 'graders', `${name}.md`)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p, `---\ntype: ${type}\n---\n\nbody\n`)
  }

  const bare = run(['evals', 'triage', '--results', results])
  assert.equal(bare.code, 1, 'with no type to join, the dip reads as deterministic')
  assert.ok(bare.stdout.includes('matches-label'), bare.stdout)
  assert.ok(bare.stdout.includes('type unknown, treated as deterministic'), bare.stdout)

  const joined = run(['evals', 'triage', '--results', results, '--eval-dir', evalsDir])
  assert.equal(joined.code, 0, `a single judged dip is variance: ${joined.stdout}`)
  assert.ok(!joined.stdout.includes('type unknown'), joined.stdout)

  const untypable = file('triage-untypable.json', {
    cases: [{ name: 'spec-range-x', runs: [{ graders: [{ name: 'mystery', passed: false }] }] }]
  })
  const named = run(['evals', 'triage', '--results', untypable, '--eval-dir', evalsDir])
  assert.equal(named.code, 1)
  assert.ok(named.stdout.includes('mystery'), named.stdout)
  assert.ok(named.stdout.includes('type unknown, treated as deterministic'), named.stdout)
})

// --- limits: the note-match cap, and no advisor cap ------------------------

test('limits carries the note-match cap by name and no advisor cap, in text and JSON', () => {
  const out = runJson(['limits'])
  assert.equal(out.limits.maxNoteMatchRows, LIMITS.maxNoteMatchRows)
  assert.equal(typeof out.limits.maxNoteMatchRows, 'number')
  const advisorKeys = Object.keys(out.limits).filter(k => /advisor(?!y)/i.test(k))
  assert.deepEqual(advisorKeys, [], 'limits --json still carries an advisor cap')
  const text = run(['limits'])
  assert.equal(text.code, 0)
  assert.ok(text.stdout.split('\n').some(l => /note match rows/.test(l)), `no note-match row:\n${text.stdout}`)
  assert.doesNotMatch(text.stdout, /advisor(?!y)/i, 'limits text still prints an advisor row')
})

// --- routing: the model and effort a prose skill passes (spec: spawn-routing) ---

/** The advised skills, in table order (spec: session-advice). */
const SUGGEST_SKILLS = ['explore', 'spec', 'review-artifacts', 'bootstrap', 'ship', 'settle', 'review-code', 'fix-tests']
const ROUTING_ROLES = ['explore-investigator', 'review-dimension', 'review-skeptic', 'settle-fixer', 'settle-conformance', 'artifact-reviewer']
/** Neither override variable set, so a developer's own export cannot change a result. */
const NO_OVERRIDES = { CLAUDE_CODE_EFFORT_LEVEL: undefined, CLAUDE_CODE_SUBAGENT_MODEL_FORCE: undefined }

function routingJson(args, env = NO_OVERRIDES) {
  const r = run(['routing', ...args, '--json'], { env })
  assert.equal(r.code, 0, `routing ${args.join(' ')}: ${r.stderr}`)
  return JSON.parse(r.stdout)
}

test('routing <role> --json returns the single-role shape at the published default depth', () => {
  const out = routingJson(['explore-investigator'])
  assert.equal(out.role, 'explore-investigator')
  assert.equal(out.depth, REVIEW_DEPTH.default)
  assert.equal(out.model, SPAWN_ROUTING['explore-investigator'].model)
  assert.equal(out.effort, SPAWN_ROUTING['explore-investigator'].effort)
  assert.deepEqual(out.banners, [])
  assert.deepEqual(out.overrides, { effortLevel: null, subagentModelForce: null })
})

test('routing review-dimension applies the strict override at the strict depth only', () => {
  const strict = routingJson(['review-dimension', '--depth', 'strict'])
  assert.equal(strict.depth, 'strict')
  assert.equal(strict.model, SPAWN_ROUTING['review-dimension'].strict.model)
  assert.equal(strict.effort, SPAWN_ROUTING['review-dimension'].strict.effort)
  const lean = routingJson(['review-dimension'])
  assert.equal(lean.depth, REVIEW_DEPTH.default)
  assert.equal(lean.model, SPAWN_ROUTING['review-dimension'].model)
  assert.equal(lean.effort, SPAWN_ROUTING['review-dimension'].effort)
  assert.notDeepEqual([strict.model, strict.effort], [lean.model, lean.effort], 'the override must change something')
  // A role without an override prints the same at both depths.
  const a = routingJson(['review-skeptic'])
  const b = routingJson(['review-skeptic', '--depth', 'strict'])
  assert.equal(b.model, a.model)
  assert.equal(b.effort, a.effort)
})

test('routing speaks CLAUDE_CODE_EFFORT_LEVEL and CLAUDE_CODE_SUBAGENT_MODEL_FORCE as banners, and changes neither', () => {
  const effort = routingJson(['review-skeptic'], { ...NO_OVERRIDES, CLAUDE_CODE_EFFORT_LEVEL: 'high' })
  assert.equal(effort.effort, SPAWN_ROUTING['review-skeptic'].effort, 'the table value is still printed')
  assert.equal(effort.banners.length, 1)
  assert.ok(effort.banners[0].startsWith('EFFORT ROUTING OVERRIDDEN: CLAUDE_CODE_EFFORT_LEVEL=high'), effort.banners[0])
  assert.equal(effort.overrides.effortLevel, 'high')
  assert.equal(effort.overrides.subagentModelForce, null)

  const force = routingJson(['review-dimension'], { ...NO_OVERRIDES, CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' })
  assert.equal(force.model, SPAWN_ROUTING['review-dimension'].model)
  assert.equal(force.banners.length, 1)
  assert.ok(force.banners[0].startsWith('MODEL ROUTING OVERRIDDEN: CLAUDE_CODE_SUBAGENT_MODEL_FORCE=1'), force.banners[0])
  assert.equal(force.overrides.subagentModelForce, '1')
  assert.equal(force.overrides.effortLevel, null)

  const both = routingJson([], { CLAUDE_CODE_EFFORT_LEVEL: 'high', CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' })
  assert.equal(both.banners.length, 2)
  assert.match(both.banners[0], /^EFFORT ROUTING OVERRIDDEN: /)
  assert.match(both.banners[1], /^MODEL ROUTING OVERRIDDEN: /)

  // The text form prints each banner on its own line, after the role line.
  const text = run(['routing', 'review-skeptic'], { env: { ...NO_OVERRIDES, CLAUDE_CODE_EFFORT_LEVEL: 'high' } })
  assert.equal(text.code, 0, text.stderr)
  assert.match(text.stdout, /^EFFORT ROUTING OVERRIDDEN: CLAUDE_CODE_EFFORT_LEVEL=high/m)

  // The resolver reads the environment it is handed and never writes to it: a
  // frozen env would throw on any `delete` or assignment in strict mode.
  const env = Object.freeze({ CLAUDE_CODE_EFFORT_LEVEL: 'high', CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' })
  assert.doesNotThrow(() => resolveRouting('review-skeptic', env))
  assert.deepEqual({ ...env }, { CLAUDE_CODE_EFFORT_LEVEL: 'high', CLAUDE_CODE_SUBAGENT_MODEL_FORCE: '1' })
  const source = readFileSync(BIN, 'utf8')
  assert.doesNotMatch(source, /delete process\.env\.CLAUDE_CODE_(EFFORT_LEVEL|SUBAGENT_MODEL_FORCE)/)
})

test('routing prints a null as inherit in text and as null in JSON', () => {
  assert.equal(SPAWN_ROUTING['review-skeptic'].model, null, 'the fixture role must hold a null model')
  const text = run(['routing', 'review-skeptic'], { env: NO_OVERRIDES })
  assert.equal(text.code, 0, text.stderr)
  assert.match(text.stdout, /model inherit/)
  assert.doesNotMatch(text.stdout, /\bnull\b/)
  assert.equal(routingJson(['review-skeptic']).model, null)
  // A set field prints as itself, never as inherit.
  const set = run(['routing', 'explore-investigator'], { env: NO_OVERRIDES })
  assert.match(set.stdout, new RegExp(`model ${SPAWN_ROUTING['explore-investigator'].model} `))
  assert.doesNotMatch(set.stdout, /inherit/)
})

test('routing refuses an unknown role or depth: non-zero, the known ones on stderr, nothing on stdout', () => {
  const role = run(['routing', 'not-a-role', '--json'], { env: NO_OVERRIDES })
  assert.notEqual(role.code, 0)
  assert.equal(role.stdout, '')
  for (const name of ROUTING_ROLES) assert.ok(role.stderr.includes(name), `stderr does not name ${name}: ${role.stderr}`)

  const depth = run(['routing', 'review-dimension', '--depth', 'deep', '--json'], { env: NO_OVERRIDES })
  assert.notEqual(depth.code, 0)
  assert.equal(depth.stdout, '')
  assert.match(depth.stderr, /\blean\b/)
  assert.match(depth.stderr, /\bstrict\b/)
  // The whole-table form refuses an unknown depth the same way.
  const table = run(['routing', '--depth', 'deep', '--json'], { env: NO_OVERRIDES })
  assert.notEqual(table.code, 0)
  assert.equal(table.stdout, '')
})

test('routing with no role prints every role and the depth review shape', () => {
  const lean = routingJson([])
  assert.equal(lean.depth, REVIEW_DEPTH.default)
  assert.deepEqual(Object.keys(lean.roles), ROUTING_ROLES)
  for (const role of ROUTING_ROLES) {
    const one = routingJson([role])
    assert.deepEqual(lean.roles[role], { model: one.model, effort: one.effort }, `${role}: table and single-role call disagree`)
  }
  assert.deepEqual(lean.review, {
    dimensions: [...REVIEW_DEPTH[REVIEW_DEPTH.default].dimensions],
    skeptics: REVIEW_DEPTH[REVIEW_DEPTH.default].skeptics
  })
  assert.deepEqual(lean.banners, [])

  const strict = routingJson(['--depth', 'strict'])
  assert.equal(strict.depth, 'strict')
  assert.deepEqual(strict.review, {
    dimensions: [...REVIEW_DEPTH.strict.dimensions],
    skeptics: REVIEW_DEPTH.strict.skeptics
  })
  assert.deepEqual(strict.roles['review-dimension'], SPAWN_ROUTING['review-dimension'].strict)
  assert.deepEqual(strict.roles['review-skeptic'], lean.roles['review-skeptic'])

  const text = run(['routing'], { env: NO_OVERRIDES })
  assert.equal(text.code, 0, text.stderr)
  for (const role of ROUTING_ROLES) assert.match(text.stdout, new RegExp(`^routing ${role}: model `, 'm'))
  assert.match(text.stdout, /^review skeptics: per-review$/m)
})

test('limits --json carries the routing table and the review depth table', () => {
  const out = runJson(['limits'])
  assert.deepEqual(out.routing, JSON.parse(JSON.stringify(SPAWN_ROUTING)))
  assert.deepEqual(Object.keys(out.routing), ROUTING_ROLES)
  assert.deepEqual(out.routing['review-dimension'].strict, { model: null, effort: null })
  assert.deepEqual(out.reviewDepth, JSON.parse(JSON.stringify(REVIEW_DEPTH)))
  assert.equal(out.reviewDepth.default, 'lean')
  assert.equal(out.limits.routing, undefined, 'the table is its own group, not a cap')
  // session-advice: the session suggestion table is its own group too.
  assert.deepEqual(out.sessionAdvice, JSON.parse(JSON.stringify(limitsModule.SESSION_ADVICE)))
  assert.deepEqual(Object.keys(out.sessionAdvice || {}), SUGGEST_SKILLS)
  assert.equal(out.sessionAdviceBasis, limitsModule.SESSION_ADVICE_BASIS)
  assert.equal(typeof out.sessionAdviceBasis, 'string')
})

// --- suggest: the session model and effort for a skill (spec: session-advice) ---

/** Neither the observed effort nor the override set, so a developer's own session cannot change a result. */
const NO_SESSION = { CLAUDE_EFFORT: undefined, CLAUDE_CODE_EFFORT_LEVEL: undefined }

function suggest(args, env = {}) {
  return run(['suggest', ...args], { env: { ...NO_SESSION, ...env } })
}

function suggestJson(args, env = {}) {
  const r = suggest([...args, '--json'], env)
  assert.equal(r.code, 0, `suggest ${args.join(' ')}: ${r.stderr}`)
  return JSON.parse(r.stdout)
}

test('suggest ship exits 0 and its first line names the skill, the model and the effort', () => {
  const r = suggest(['ship'])
  assert.equal(r.code, 0, r.stderr)
  const row = limitsModule.SESSION_ADVICE.ship
  const first = r.stdout.split('\n')[0]
  assert.equal(first, `session suggestion for ship: model ${row.model} · effort ${row.effort}`)
})

test('suggest spec --json carries the ten keys, the ceiling and pair on its first line, and a null observed model', () => {
  const out = suggestJson(['spec'], { CLAUDE_EFFORT: 'low' })
  assert.deepEqual(Object.keys(out), ['skill', 'model', 'effort', 'upTo', 'best', 'basis', 'observed', 'fit', 'banners', 'lines'])
  const row = limitsModule.SESSION_ADVICE.spec
  assert.ok(out.lines[0].indexOf(`up to ${row.upTo}`) > out.lines[0].indexOf(`effort ${row.effort}`), out.lines[0])
  assert.ok(out.lines[0].indexOf(`best results: model ${row.best.model}`) > out.lines[0].indexOf(`up to ${row.upTo}`), out.lines[0])
  assert.equal(out.observed.model, null)
  assert.equal(out.fit, 'below')
})

test('suggest ship --json has null upTo and best and a null observed model', () => {
  const out = suggestJson(['ship'])
  assert.equal(out.upTo, null)
  assert.equal(out.best, null)
  assert.equal(out.observed.model, null)
  assert.equal(out.fit, 'unobserved')
})

test('suggest with no skill prints eight lines, each the first line of the single-skill call, and no comparison', () => {
  const r = suggest([])
  assert.equal(r.code, 0, r.stderr)
  const lines = r.stdout.replace(/\n$/, '').split('\n')
  assert.equal(lines.length, SUGGEST_SKILLS.length, r.stdout)
  assert.ok(!lines.some(line => line.startsWith('this session')), r.stdout)
  assert.ok(!lines.some(line => line.includes('/effort')), r.stdout)
  SUGGEST_SKILLS.forEach((skill, i) => {
    const one = suggest([skill])
    assert.equal(one.code, 0, one.stderr)
    assert.equal(lines[i], one.stdout.split('\n')[0], skill)
  })
})

test('suggest --json with no skill emits the table and the observation, and no fit', () => {
  const out = suggestJson([], { CLAUDE_EFFORT: 'low' })
  assert.deepEqual(Object.keys(out), ['basis', 'skills', 'observed', 'banners', 'lines'])
  assert.equal(out.fit, undefined)
  assert.deepEqual(Object.keys(out.skills), SUGGEST_SKILLS)
  for (const skill of SUGGEST_SKILLS) {
    const row = limitsModule.SESSION_ADVICE[skill]
    assert.deepEqual(Object.keys(out.skills[skill]), ['model', 'effort', 'upTo', 'best'], skill)
    assert.equal(out.skills[skill].upTo, row.upTo ?? null, skill)
    assert.deepEqual(out.skills[skill].best, row.best ? { ...row.best } : null, skill)
  }
  assert.equal(out.lines.length, SUGGEST_SKILLS.length)
  assert.equal(out.observed.effort, 'low')
  assert.equal(out.observed.model, null)
  assert.deepEqual(out.banners, [])
})

test('suggest with no skill and CLAUDE_CODE_EFFORT_LEVEL set prints the banner after the eight lines', () => {
  const r = suggest([], { CLAUDE_CODE_EFFORT_LEVEL: 'max' })
  assert.equal(r.code, 0, r.stderr)
  const lines = r.stdout.replace(/\n$/, '').split('\n')
  assert.equal(lines.length, SUGGEST_SKILLS.length + 1, r.stdout)
  assert.ok(lines.slice(0, -1).every(line => line.startsWith('session suggestion for ')), r.stdout)
  // The eight lines name no switch command; the banner after them does, by design.
  assert.ok(!lines.slice(0, -1).some(line => line.startsWith('this session') || line.includes('/effort')), r.stdout)
  assert.match(lines.at(-1), /^EFFORT SUGGESTION OVERRIDDEN: CLAUDE_CODE_EFFORT_LEVEL=max/)
})

test('suggest ship with CLAUDE_CODE_EFFORT_LEVEL set banners it in the JSON and the text', () => {
  const out = suggestJson(['ship'], { CLAUDE_CODE_EFFORT_LEVEL: 'max' })
  assert.equal(out.banners.length, 1)
  assert.match(out.banners[0], /CLAUDE_CODE_EFFORT_LEVEL=max/)
  assert.match(out.banners[0], /\/effort does not change/)
  const text = suggest(['ship'], { CLAUDE_CODE_EFFORT_LEVEL: 'max' })
  assert.equal(text.code, 0, text.stderr)
  assert.ok(text.stdout.includes(out.banners[0]), text.stdout)
  assert.deepEqual(suggestJson(['ship'], { CLAUDE_CODE_EFFORT_LEVEL: '' }).banners, [])
})

test('suggest refuses a name with no row: exit 1, nothing on stdout, the eight names on stderr', () => {
  for (const name of ['graph', 'not-a-skill']) {
    for (const extra of [[], ['--json']]) {
      const r = suggest([name, ...extra])
      assert.equal(r.code, 1, `${name}: ${r.stdout}${r.stderr}`)
      assert.equal(r.stdout, '', name)
      for (const skill of SUGGEST_SKILLS) assert.ok(r.stderr.includes(skill), `${name}: stderr does not name ${skill}: ${r.stderr}`)
    }
  }
})

test('suggest ship far above its row still exits 0, names the follow commands, and writes nothing', () => {
  const repo = gitRepo('suggest-writes-nothing', { 'README.md': 'x\n' })
  const r = run(['suggest', 'ship'], { cwd: repo.root, env: { ...NO_SESSION, CLAUDE_EFFORT: 'xhigh' } })
  assert.equal(r.code, 0, r.stderr)
  const lines = r.stdout.replace(/\n$/, '').split('\n')
  assert.match(lines[1], /effort xhigh, above the suggestion/)
  const row = limitsModule.SESSION_ADVICE.ship
  assert.ok(lines.at(-1).includes(`/effort ${row.effort}`) && lines.at(-1).includes(`/model ${row.model}`), lines.at(-1))
  assert.match(lines.at(-1), /at a break in the work/)
  const status = spawnSync('git', ['status', '--porcelain'], { cwd: repo.root, encoding: 'utf8' })
  assert.equal(status.status, 0, status.stderr)
  assert.equal(status.stdout, '', 'suggest wrote into the repository')
})

test('suggest ship inside the row prints no follow line', () => {
  const r = suggest(['ship'], { CLAUDE_EFFORT: 'medium' })
  assert.equal(r.code, 0, r.stderr)
  const lines = r.stdout.replace(/\n$/, '').split('\n')
  assert.equal(lines.length, 2, r.stdout)
  assert.match(lines[1], /effort medium, within the suggestion · model not observed/)
  assert.ok(!r.stdout.includes('/effort'), r.stdout)
})

test('limits prints eight session rows and the session suggestion basis row', () => {
  const r = run(['limits'])
  assert.equal(r.code, 0, r.stderr)
  const rows = r.stdout.split('\n').filter(line => /^ *session: /.test(line))
  assert.equal(rows.length, SUGGEST_SKILLS.length, r.stdout)
  assert.ok(r.stdout.split('\n').some(line => /^ *session suggestion basis\s+\S/.test(line)), r.stdout)
})

// --- the proof of coverage through the binary (spec: review/review-proof, review/review-briefs) ---

/** A repository whose second commit changes `lib/a.mjs` lines 2-3, for the review's base. */
function proofRepo(sub) {
  const repo = gitRepo(sub, { 'lib/a.mjs': 'one\ntwo\n', 'lib/b.mjs': 'b\n' })
  writeFileSync(join(repo.root, 'lib/a.mjs'), 'one\nTWO\nthree\n')
  const git = args => spawnSync('git', args, { cwd: repo.root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x.invalid' } })
  git(['commit', '-qam', 'head'])
  return { root: repo.root, base: repo.sha, head: git(['rev-parse', 'HEAD']).stdout.trim() }
}

const ledgerOf = (...at) => ({ checked: at.map(a => ({ what: 'the change', at: a })), unread: [] })

test('review keeps each dimension\'s coverage and writes a proof; a malformed ledger is LEDGER REJECTED and unproven, exit 0', () => {
  const repo = proofRepo('proof-record')
  const answers = file('proof-answers.json', [
    { dimension: 'language', findings: [], coverage: ledgerOf('lib/a.mjs:2-3') },
    { dimension: 'technical-lead', findings: [], coverage: { checked: [{ what: 'scope', at: 'see the diff' }], unread: [] } }
  ])
  const dims = file('proof-dims.json', { selected: ['language', 'technical-lead'], ran: ['language', 'technical-lead'], unavailable: [], skipped: [] })
  const r = run(['review', '--findings', answers, '--verdicts', file('proof-v.json', []), '--dimensions', dims, '--base', repo.base, '--root', repo.root, '--json'])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stderr, /^LEDGER REJECTED: technical-lead: .*see the diff/m)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(out.coverage.language, ledgerOf('lib/a.mjs:2-3'))
  assert.equal(out.proof.proven, false)
  assert.deepEqual(out.proof.unproven.map(u => u.dimension), ['technical-lead'])
  assert.deepEqual(out.proof.uncited, [], 'git\'s list for --base is the changed list: lib/a.mjs, cited')
  assert.equal(out.inputs, undefined, 'only a draft carries its inputs')
})

test('review refuses a degraded entry for a dimension other than domain or blast-radius', () => {
  const dims = file('proof-degraded.json', { selected: ['language'], ran: ['language'], unavailable: [], skipped: [], degraded: [{ name: 'language', reason: 'cut' }] })
  const r = run(['review', '--findings', paths.cleanFindings, '--verdicts', paths.verdicts, '--dimensions', dims, '--json'])
  assert.equal(r.code, 1)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /"degraded"\[0\] names "language"/)
})

test('review proof answers re-run, then proven after a --rerun-of merge, and the promote write keeps the count', () => {
  const repo = proofRepo('proof-loop')
  const dims = file('loop-dims.json', { selected: ['language', 'regression'], ran: ['language', 'regression'], unavailable: [], skipped: [] })
  const first = file('loop-first.json', [
    { dimension: 'language', findings: [] },
    { dimension: 'regression', findings: [], coverage: ledgerOf('lib/a.mjs:2') }
  ])
  const draft = join(dir, 'loop', 'review.json.draft.json')
  const base = ['--dimensions', dims, '--base', repo.base, '--root', repo.root]
  const written = run(['review', '--findings', first, '--verdicts', file('loop-v.json', []), ...base, '--draft', '--out', draft, '--json'])
  assert.equal(written.code, 0, written.stderr)
  assert.ok(JSON.parse(written.stdout).inputs, 'a draft carries its inputs')

  const proof = run(['review', 'proof', '--review', draft])
  assert.equal(proof.code, 1)
  assert.equal(proof.stdout.split('\n')[0], 're-run: language')

  const rerun = file('loop-rerun.json', [{ dimension: 'language', findings: [], coverage: ledgerOf('lib/a.mjs:3') }])
  const next = join(dir, 'loop', 'review.json.draft-2.json')
  const merged = run(['review', '--rerun-of', draft, '--findings', rerun, '--verdicts', file('loop-v2.json', []), ...base, '--draft', '--out', next, '--json'])
  assert.equal(merged.code, 0, merged.stderr)
  assert.equal(JSON.parse(merged.stdout).proof.reruns, 1)
  const again = run(['review', 'proof', '--review', next])
  assert.deepEqual([again.code, again.stdout], [0, 'proven\n'])

  const final = join(dir, 'loop', 'review.json')
  const promoted = run(['review', '--rerun-of', next, ...base, '--out', final, '--json'])
  assert.equal(promoted.code, 0, promoted.stderr)
  const record = JSON.parse(readFileSync(final, 'utf8'))
  assert.equal(record.proof.reruns, 1)
  assert.equal(record.proof.proven, true)
  assert.equal(record.inputs, undefined)

  // A file that is not a review exits 2 with nothing on stdout.
  const broken = run(['review', 'proof', '--review', file('loop-broken.json', '{')])
  assert.deepEqual([broken.code, broken.stdout], [2, ''])
  const noList = run(['review', 'proof', '--review', file('loop-nolist.json', { findings: [] })])
  assert.deepEqual([noList.code, noList.stdout], [2, ''])
})

test('review brief --dimension prints the rubric, the scope with changed ranges, the proof rules and the ledger shape', () => {
  const repo = proofRepo('brief-dimension')
  const r = run(['review', 'brief', '--dimension', 'regression', '--base', repo.base, '--root', repo.root])
  assert.equal(r.code, 0, r.stderr)
  const rubric = readFileSync(new URL('../../skills/review-code/dimensions/regression.md', import.meta.url), 'utf8')
  assert.ok(r.stdout.startsWith(rubric.trimEnd()), 'the rubric verbatim, first')
  assert.match(r.stdout, /^# Dimension: regression$/m)
  assert.match(r.stdout, /^ {2}- lib\/a\.mjs: 2-3$/m)
  for (const token of ['"coverage"', '"checked"', '"unread"', 'You write nothing', 'is `degraded`', 'never an `unread` entry', 'measured']) {
    assert.ok(r.stdout.includes(token), `the prompt carries ${token}`)
  }
  assert.match(r.stdout, /REPOSITORY REVIEW CONTEXT: there is no \.claude\/graph\/REVIEW_CONTEXT\.md/)
  assert.doesNotMatch(r.stdout, /do not run (npm )?test/i)

  const unknown = run(['review', 'brief', '--dimension', 'delivery', '--base', repo.base, '--root', repo.root])
  assert.equal(unknown.code, 1)
  assert.equal(unknown.stdout, '')
  for (const name of ['delivery', 'language', 'regression', 'technical-lead']) assert.ok(unknown.stderr.includes(name), unknown.stderr)
})

test('review brief --skeptics --json prints one whole prompt per skeptic, nothing to judge as [], refuses plain text, and skips judged ids', () => {
  const findings = file('skeptic-findings.json', [
    { dimension: 'qa', findings: [
      { severity: 'warning', file: 'lib/a.mjs', line: 2, title: 'one', description: 'd' },
      { severity: 'warning', file: 'lib/a.mjs', line: 3, title: 'two', description: 'd' },
      { severity: 'suggestion', file: 'lib/b.mjs', line: 1, title: 'three', description: 'd' }
    ] }
  ])
  const r = runJson(['review', 'brief', '--skeptics', '--findings', findings])
  assert.equal(r.prompts.length, 2)
  assert.ok(r.prompts[0].prompt.startsWith('You are a skeptical code reviewer.\n'))
  assert.ok(r.prompts[1].prompt.startsWith('You are an independent reviewer giving a second opinion.\n'))
  for (const p of r.prompts) {
    assert.equal(p.findingIds.length, 2, 'suggestions pass unverified')
    for (const token of ['grouped by file', 'one verdict per finding', 'overlapping', 'judged once', 'qualityScore', 'do not inflate', '`evidence`']) {
      assert.ok(p.prompt.includes(token), `${p.skeptic} carries ${token}`)
    }
  }
  const empty = run(['review', 'brief', '--skeptics', '--findings', file('skeptic-none.json', []), '--json'])
  assert.equal(empty.code, 0, empty.stderr)
  assert.deepEqual(JSON.parse(empty.stdout), { prompts: [] })
  assert.match(empty.stderr, /nothing to judge/)

  const plain = run(['review', 'brief', '--skeptics', '--findings', findings])
  assert.deepEqual([plain.code, plain.stdout], [1, ''])
  assert.match(plain.stderr, /only as JSON/)

  const draft = file('skeptic-draft.json', {
    surviving: [],
    inputs: { answers: JSON.parse(readFileSync(findings, 'utf8')), verdicts: [{ findingTitle: 'one', file: 'lib/a.mjs', isReal: true }] }
  })
  const rerun = runJson(['review', 'brief', '--skeptics', '--findings', findings, '--rerun-of', draft])
  for (const p of rerun.prompts) assert.equal(p.findingIds.length, 1, 'the id the draft holds a verdict for is dropped')
})

// --- PR #29 review: the proof's changed list, the draft's input, the merge (spec: review/review-proof) ---

test('a rename is proven under its new path: the old path is not counted, with --changed from --name-only', () => {
  const repo = gitRepo('proof-rename', { 'lib/old.mjs': 'export const a = 1\nexport const b = 2\nexport const c = 3\n' })
  const git = args => spawnSync('git', args, { cwd: repo.root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x.invalid' } })
  git(['mv', 'lib/old.mjs', 'lib/new.mjs'])
  git(['commit', '-qm', 'rename'])
  const changed = git(['diff', '--name-only', `${repo.sha}...HEAD`]).stdout.trim()
  assert.equal(changed, 'lib/new.mjs', 'the skill\'s --changed names the new path only')
  const dims = file('rename-dims.json', { selected: ['regression'], ran: ['regression'], unavailable: [], skipped: [] })
  const answers = file('rename-answers.json', [{ dimension: 'regression', findings: [], coverage: ledgerOf('lib/new.mjs:1') }])
  const r = run(['review', '--findings', answers, '--verdicts', file('rename-v.json', []), '--changed', changed, '--dimensions', dims, '--base', repo.sha, '--root', repo.root, '--json'])
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.deepEqual(out.proof.uncited, [], JSON.stringify(out.proof))
  assert.equal(out.proof.changed, 1)
  assert.equal(out.proof.proven, true)
})

test('a --base git cannot list makes the proof not hold, said aloud, where --changed alone would have been proven', () => {
  const repo = proofRepo('proof-nobase')
  // A base that resolves but shares no history with HEAD: git has no merge base to diff from.
  const git = args => spawnSync('git', args, { cwd: repo.root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x.invalid' } })
  const tree = git(['mktree']).stdout.trim() || git(['hash-object', '-t', 'tree', '/dev/null']).stdout.trim()
  const orphan = git(['commit-tree', tree, '-m', 'unrelated']).stdout.trim()
  assert.match(orphan, /^[0-9a-f]{40}$/)
  const dims = file('nobase-dims.json', { selected: ['language'], ran: ['language'], unavailable: [], skipped: [] })
  const answers = file('nobase-answers.json', [{ dimension: 'language', findings: [], coverage: ledgerOf('lib/a.mjs:2') }])
  const args = ['review', '--findings', answers, '--verdicts', file('nobase-v.json', []), '--changed', 'lib/a.mjs', '--dimensions', dims, '--root', repo.root, '--json']
  const typed = run(args)
  assert.equal(typed.code, 0, typed.stderr)
  assert.equal(JSON.parse(typed.stdout).proof.proven, true, 'the typed list alone, cited')
  const broken = run([...args, '--base', orphan])
  assert.equal(broken.code, 0, broken.stderr)
  assert.ok(broken.stderr.includes(`the proof does not hold: git could not list ${orphan}...HEAD`), broken.stderr)
  const proof = JSON.parse(broken.stdout).proof
  assert.equal(proof.proven, false)
  assert.equal(proof.reason, 'no diff given')
})

test('--draft and --rerun-of refuse a findings input that is not per-dimension answers, and write nothing', () => {
  const repo = proofRepo('proof-flat')
  const dims = file('flat-dims.json', { selected: ['language'], ran: ['language'], unavailable: [], skipped: [] })
  const flat = file('flat-findings.json', [{ severity: 'blocker', dimension: 'language', file: 'lib/a.mjs', line: 2, title: 't', description: 'd' }])
  const out = join(dir, 'flat', 'review.json.draft.json')
  const base = ['--dimensions', dims, '--base', repo.base, '--root', repo.root]
  const r = run(['review', '--findings', flat, '--verdicts', file('flat-v.json', []), ...base, '--draft', '--out', out, '--json'])
  assert.deepEqual([r.code, r.stdout], [1, ''])
  assert.match(r.stderr, /--draft --findings needs per-dimension answers/)
  assert.ok(!existsSync(out), 'no draft is written')
  const wrapped = run(['review', '--findings', file('flat-wrapped.json', { findings: [] }), '--verdicts', file('flat-v2.json', []), ...base, '--draft', '--out', out, '--json'])
  assert.equal(wrapped.code, 1, '{ findings } with no dimension is not an answer')

  const draftAnswers = file('flat-draft.json', [{ dimension: 'language', findings: [], coverage: ledgerOf('lib/a.mjs:2') }])
  assert.equal(run(['review', '--findings', draftAnswers, '--verdicts', file('flat-v3.json', []), ...base, '--draft', '--out', out, '--json']).code, 0)
  const next = join(dir, 'flat', 'review.json.draft-2.json')
  const rerun = run(['review', '--rerun-of', out, '--findings', flat, '--verdicts', file('flat-v4.json', []), ...base, '--draft', '--out', next, '--json'])
  assert.deepEqual([rerun.code, rerun.stdout], [1, ''])
  assert.match(rerun.stderr, /--rerun-of --findings needs per-dimension answers/)
  assert.ok(!existsSync(next))
})

test('a blocker raised beside an unread input survives a clean re-run of its dimension to the promoted record', () => {
  const repo = proofRepo('proof-keep-blocker')
  const dims = file('keep-dims.json', { selected: ['security'], ran: ['security'], unavailable: [], skipped: [] })
  const blocker = { severity: 'blocker', file: 'lib/a.mjs', line: 2, title: 'token logged', description: 'the token reaches the log', suggestion: 'redact it' }
  const first = file('keep-first.json', [
    { dimension: 'security', findings: [blocker], coverage: { checked: [{ what: 'the log call', at: 'lib/a.mjs:2' }], unread: [{ input: 'REVIEW_CONTEXT', reason: 'not opened' }] } }
  ])
  const upheld = [1, 2].map(i => ({ findingTitle: 'token logged', file: 'lib/a.mjs', isReal: true, confidence: 0.9, reasoning: `skeptic ${i}`, evidence: 'lib/a.mjs:2', refinedSeverity: 'blocker', qualityScore: 4, severityScore: 4 }))
  const draft = join(dir, 'keep', 'review.json.draft.json')
  const base = ['--dimensions', dims, '--base', repo.base, '--root', repo.root]
  assert.equal(run(['review', '--findings', first, '--verdicts', file('keep-v.json', upheld), ...base, '--draft', '--out', draft, '--json']).code, 0)
  // The unread entry alone names no re-run: PROOF LEFT UNREAD, exit 0, the entry on a later line.
  const asked = run(['review', 'proof', '--review', draft])
  assert.equal(asked.code, 0, asked.stderr)
  assert.equal(asked.stdout.split('\n')[0], 'PROOF LEFT UNREAD: security')
  assert.match(asked.stdout, /^ +security: unread REVIEW_CONTEXT \(not opened\)$/m)

  // A hand-run re-run of that dimension still merges: it appends, and never clears the declared gap.
  const clean = file('keep-rerun.json', [{ dimension: 'security', findings: [], coverage: ledgerOf('lib/a.mjs:2-3') }])
  const next = join(dir, 'keep', 'review.json.draft-2.json')
  assert.equal(run(['review', '--rerun-of', draft, '--findings', clean, '--verdicts', file('keep-v2.json', []), ...base, '--draft', '--out', next, '--json']).code, 0)
  const final = join(dir, 'keep', 'review.json')
  const promoted = run(['review', '--rerun-of', next, ...base, '--out', final, '--json'])
  assert.equal(promoted.code, 0, promoted.stderr)
  const record = JSON.parse(readFileSync(final, 'utf8'))
  assert.deepEqual(record.surviving.map(f => f.title), ['token logged'], 'the first-pass blocker is not dropped')
  assert.equal(record.surviving[0].severity, 'blocker')
  assert.deepEqual(
    record.coverage.security,
    {
      checked: [{ what: 'the log call', at: 'lib/a.mjs:2' }, { what: 'the change', at: 'lib/a.mjs:2-3' }],
      unread: [{ input: 'REVIEW_CONTEXT', reason: 'not opened' }]
    },
    'the ledger holds the first pass\'s checked entries, the re-run\'s, and the first pass\'s unread entry'
  )
  assert.equal(record.proof.proven, false, 'a declared unread input still fails the proof')
  assert.deepEqual(record.proof.unread.map(u => u.dimension), ['security'])
})

// --- stop-proof-re-runs-for-unread-inputs: the proof line and the re-run brief ----------

test('review proof on an unread-only draft exits 0 with PROOF LEFT UNREAD first, the entry after it, and no re-run: line', () => {
  const repo = proofRepo('proof-unread-only')
  const dims = file('uo-dims.json', { selected: ['security'], ran: ['security'], unavailable: [], skipped: [] })
  const first = file('uo-first.json', [
    { dimension: 'security', findings: [], coverage: { checked: [{ what: 'the log call', at: 'lib/a.mjs:2-3' }], unread: [{ input: 'REVIEW_CONTEXT', reason: 'not opened' }] } }
  ])
  const draft = join(dir, 'uo', 'review.json.draft.json')
  const written = run(['review', '--findings', first, '--verdicts', file('uo-v.json', []), '--dimensions', dims, '--base', repo.base, '--root', repo.root, '--draft', '--out', draft, '--json'])
  assert.equal(written.code, 0, written.stderr)
  const record = JSON.parse(written.stdout)
  assert.equal(record.proof.proven, false)
  assert.deepEqual([record.proof.unproven, record.proof.uncited], [[], []], 'unread is the only gap')

  const proof = run(['review', 'proof', '--review', draft])
  assert.equal(proof.code, 0, proof.stderr)
  const lines = proof.stdout.split('\n').filter(Boolean)
  assert.equal(lines[0], 'PROOF LEFT UNREAD: security')
  assert.match(lines[1], /security: unread REVIEW_CONTEXT \(not opened\)/)
  assert.ok(!lines.some(l => l.trim().startsWith('re-run:')), proof.stdout)
})

test('an unread-only review stops: PROOF LEFT UNREAD, no re-run to spawn, and the settle comment starts REVIEW NOT PROVEN', () => {
  const repo = proofRepo('proof-uat-unread')
  const dims = file('uat-dims.json', { selected: ['security'], ran: ['security'], unavailable: [], skipped: [] })
  const first = file('uat-first.json', [
    { dimension: 'security', findings: [], coverage: { checked: [{ what: 'the log call', at: 'lib/a.mjs:2-3' }], unread: [{ input: 'REVIEW_CONTEXT', reason: 'not opened' }] } }
  ])
  const base = ['--dimensions', dims, '--base', repo.base, '--root', repo.root]
  const draft = join(dir, 'uat', 'review.json.draft.json')
  const written = run(['review', '--findings', first, '--verdicts', file('uat-v.json', []), ...base, '--draft', '--out', draft, '--json'])
  assert.equal(written.code, 0, written.stderr)
  const draftRecord = JSON.parse(written.stdout)
  assert.equal(draftRecord.proof.proven, false)
  assert.equal(draftRecord.proof.unread[0].dimension, 'security')
  assert.deepEqual(draftRecord.proof.uncited, [])

  const proof = run(['review', 'proof', '--review', draft])
  assert.equal(proof.code, 0, proof.stderr)
  assert.equal(proof.stdout.split('\n')[0], 'PROOF LEFT UNREAD: security')
  assert.ok(!proof.stdout.split('\n').some(l => l.trim().startsWith('re-run:')), proof.stdout)

  // Exit 0 is the skill's stop. Asking for this dimension's re-run prompt is refused, so there is nothing to spawn.
  const brief = run(['review', 'brief', '--dimension', 'security', '--base', repo.base, '--root', repo.root, '--change', 'stop-proof-re-runs-for-unread-inputs', '--changed', 'lib/a.mjs', '--rerun-of', draft])
  assert.deepEqual([brief.code, brief.stdout], [1, ''])
  assert.match(brief.stderr, /names no re-run for security/)

  const final = join(dir, 'uat', 'review.json')
  const promoted = run(['review', '--rerun-of', draft, ...base, '--head', repo.head, '--out', final, '--json'])
  assert.equal(promoted.code, 0, promoted.stderr)
  const record = JSON.parse(readFileSync(final, 'utf8'))
  assert.equal(record.proof.proven, false)
  assert.equal(record.proof.unread[0].dimension, 'security')
  assert.equal(record.proof.reruns, 0, 'promoting the first draft counts no re-run')
  assert.deepEqual(record.surviving, [], 'the record holds the first pass, which raised nothing')

  const comment = run(['settle', 'comment', '--review', final, '--head', repo.head, '--round', '0'])
  assert.equal(comment.code, 0, comment.stderr)
  assert.ok(comment.stdout.startsWith('REVIEW NOT PROVEN'), comment.stdout)
  assert.ok(comment.stdout.includes('REVIEW_CONTEXT'), comment.stdout)
  assert.ok(comment.stdout.includes('security'), comment.stdout)
})

test('interlock settle comment over a promoted unread-only record says REVIEW NOT PROVEN and names the unread input', () => {
  const repo = proofRepo('proof-unread-comment')
  const dims = file('uc-dims.json', { selected: ['security'], ran: ['security'], unavailable: [], skipped: [] })
  const first = file('uc-first.json', [
    { dimension: 'security', findings: [], coverage: { checked: [{ what: 'the log call', at: 'lib/a.mjs:2-3' }], unread: [{ input: 'REVIEW_CONTEXT', reason: 'not opened' }] } }
  ])
  const base = ['--dimensions', dims, '--base', repo.base, '--root', repo.root]
  const draft = join(dir, 'uc', 'review.json.draft.json')
  assert.equal(run(['review', '--findings', first, '--verdicts', file('uc-v.json', []), ...base, '--draft', '--out', draft, '--json']).code, 0)
  const final = join(dir, 'uc', 'review.json')
  const promoted = run(['review', '--rerun-of', draft, ...base, '--head', repo.head, '--out', final, '--json'])
  assert.equal(promoted.code, 0, promoted.stderr)
  const comment = run(['settle', 'comment', '--review', final, '--head', repo.head, '--round', '0'])
  assert.equal(comment.code, 0, comment.stderr)
  assert.ok(comment.stdout.startsWith('REVIEW NOT PROVEN'), comment.stdout)
  assert.ok(comment.stdout.includes('security'), comment.stdout)
  assert.ok(comment.stdout.includes('REVIEW_CONTEXT'), comment.stdout)
})

/** A repository whose second commit changes `lib/a.mjs`, `lib/b.mjs` and `hooks/mod.mjs`, each at lines 2-3. */
function rerunRepo(sub) {
  const repo = gitRepo(sub, { 'lib/a.mjs': 'a1\na2\n', 'lib/b.mjs': 'b1\nb2\n', 'hooks/mod.mjs': 'm1\nm2\n' })
  for (const [rel, text] of [['lib/a.mjs', 'a1\nA2\na3\n'], ['lib/b.mjs', 'b1\nB2\nb3\n'], ['hooks/mod.mjs', 'm1\nM2\nm3\n']]) writeFileSync(join(repo.root, rel), text)
  const git = args => spawnSync('git', args, { cwd: repo.root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x.invalid' } })
  git(['commit', '-qam', 'head'])
  return { root: repo.root, base: repo.sha, head: git(['rev-parse', 'HEAD']).stdout.trim() }
}

/** Write a draft for `ran` dimensions, `answers` being their per-dimension answers; the draft's path. */
function writeDraft(repo, name, ran, answers, extra = []) {
  const dims = file(`${name}-dims.json`, { selected: ran, ran, unavailable: [], skipped: [] })
  const draft = join(dir, name, 'review.json.draft.json')
  const r = run(['review', '--findings', file(`${name}-answers.json`, answers), '--verdicts', file(`${name}-v.json`, []), '--dimensions', dims, '--base', repo.base, '--root', repo.root, '--draft', '--out', draft, '--json', ...extra])
  assert.equal(r.code, 0, r.stderr)
  return { draft, proof: JSON.parse(r.stdout).proof }
}

const ALL_THREE = 'lib/a.mjs,lib/b.mjs,hooks/mod.mjs'
const briefOf = (repo, dimension, ...more) => run(['review', 'brief', '--dimension', dimension, '--base', repo.base, '--root', repo.root, ...more])

test('review brief --dimension --rerun-of: an unproven dimension gets the whole prompt, byte for byte what it prints without the flag', () => {
  const repo = rerunRepo('rerun-whole')
  const { draft, proof } = writeDraft(repo, 'rerun-whole-d', ['language', 'regression'], [
    { dimension: 'language', findings: [] },
    { dimension: 'regression', findings: [], coverage: ledgerOf('lib/a.mjs:2-3', 'lib/b.mjs:2-3', 'hooks/mod.mjs:2-3') }
  ])
  assert.deepEqual(proof.unproven.map(u => u.dimension), ['language'])
  assert.deepEqual(proof.uncited, [])
  const plain = briefOf(repo, 'language', '--changed', ALL_THREE)
  assert.equal(plain.code, 0, plain.stderr)
  const again = briefOf(repo, 'language', '--changed', ALL_THREE, '--rerun-of', draft)
  assert.equal(again.code, 0, again.stderr)
  assert.equal(again.stdout, plain.stdout)
  assert.match(again.stdout, /lib\/a\.mjs: 2-3/)
  assert.doesNotMatch(again.stdout, /RE-RUN FOR UNCITED FILES:/)
})

test('review brief --dimension --rerun-of: the uncited target is scoped to the uncited files alone, with one RE-RUN FOR UNCITED FILES: line and the same first line', () => {
  const repo = rerunRepo('rerun-uncited')
  const { draft, proof } = writeDraft(repo, 'rerun-uncited-d', ['language', 'regression'], [
    { dimension: 'language', findings: [], coverage: { checked: [{ what: 'a', at: 'lib/a.mjs:2-3' }], unread: [{ input: 'delta specs', reason: 'not opened' }] } },
    { dimension: 'regression', findings: [], coverage: ledgerOf('lib/b.mjs:2-3') }
  ])
  assert.deepEqual([proof.unproven, proof.uncited], [[], ['hooks/mod.mjs']])
  const plain = briefOf(repo, 'regression', '--changed', ALL_THREE)
  const r = briefOf(repo, 'regression', '--changed', ALL_THREE, '--rerun-of', draft)
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^ {2}- hooks\/mod\.mjs: 2-3$/m, 'the scope names the uncited file with its changed ranges')
  assert.match(r.stdout, /^ {2}- hooks\/mod\.mjs$/m, 'the must-cite list holds it')
  assert.doesNotMatch(r.stdout, /lib\/a\.mjs|lib\/b\.mjs/, 'neither other file is named')
  assert.equal(r.stdout.split('\n').filter(l => l.startsWith('RE-RUN FOR UNCITED FILES:')).length, 1)
  assert.equal(r.stdout.split('\n')[0], plain.stdout.split('\n')[0])
  assert.notEqual(r.stdout, plain.stdout)

  // A dimension with only an unread entry has no re-run: exit 1, nothing printed, its name said.
  const language = briefOf(repo, 'language', '--changed', ALL_THREE, '--rerun-of', draft)
  assert.deepEqual([language.code, language.stdout], [1, ''])
  assert.match(language.stderr, /language/)
  assert.match(language.stderr, /no re-run/)
})

test('review brief --dimension --rerun-of: a file that does not parse and a record with no proof each exit 1 with nothing printed', () => {
  const repo = rerunRepo('rerun-bad')
  for (const [name, contents] of [['broken', '{'], ['noproof', { surviving: [], findings: [] }]]) {
    const r = briefOf(repo, 'regression', '--changed', ALL_THREE, '--rerun-of', file(`rerun-bad-${name}.json`, contents))
    assert.deepEqual([r.code, r.stdout], [1, ''], name)
    assert.ok(r.stderr.length > 0, `${name} says why`)
  }
})

test('review brief --dimension --rerun-of: uncited files that are in neither git\'s diff nor --changed exit 1; one git\'s diff names still scopes the prompt', () => {
  const repo = rerunRepo('rerun-ghost')
  // Written with a --changed path git does not list, so the union names it uncited.
  const ghost = writeDraft(repo, 'rerun-ghost-d', ['regression'], [
    { dimension: 'regression', findings: [], coverage: ledgerOf('lib/a.mjs:2-3', 'lib/b.mjs:2-3', 'hooks/mod.mjs:2-3') }
  ], ['--changed', 'hooks/ghost.mjs'])
  assert.deepEqual(ghost.proof.uncited, ['hooks/ghost.mjs'])
  const none = briefOf(repo, 'regression', '--changed', 'lib/a.mjs', '--rerun-of', ghost.draft)
  assert.deepEqual([none.code, none.stdout], [1, ''])
  assert.match(none.stderr, /uncited/)
  assert.match(none.stderr, /--changed/)

  // The file git's diff does name stays in the list whatever --changed omits.
  const named = writeDraft(repo, 'rerun-named-d', ['regression'], [
    { dimension: 'regression', findings: [], coverage: ledgerOf('lib/a.mjs:2-3', 'lib/b.mjs:2-3') }
  ])
  assert.deepEqual(named.proof.uncited, ['hooks/mod.mjs'])
  const r = briefOf(repo, 'regression', '--changed', 'lib/a.mjs,lib/b.mjs', '--rerun-of', named.draft)
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^ {2}- hooks\/mod\.mjs: 2-3$/m)
  assert.doesNotMatch(r.stdout, /lib\/a\.mjs|lib\/b\.mjs/)
  assert.equal(r.stdout.split('\n').filter(l => l.startsWith('RE-RUN FOR UNCITED FILES:')).length, 1)
})

test('review --rerun-of on the append path prints LEDGER REJECTED and keeps the first ledger when the re-run ledger is malformed', () => {
  const repo = rerunRepo('rerun-malformed')
  const name = 'rerun-malformed-d'
  const { draft, proof } = writeDraft(repo, name, ['regression'], [
    { dimension: 'regression', findings: [], coverage: { checked: [{ what: 'a', at: 'lib/a.mjs:2-3' }], unread: [{ input: 'REVIEW_CONTEXT', reason: 'absent' }] } }
  ])
  assert.ok(proof.uncited.includes('lib/b.mjs'), JSON.stringify(proof.uncited))
  assert.deepEqual(proof.unproven, [])
  const next = join(dir, name, 'next.draft.json')
  const merged = run([
    'review', '--rerun-of', draft,
    '--findings', file(`${name}-bad.json`, [{ dimension: 'regression', findings: [], coverage: { checked: 'x' } }]),
    '--verdicts', file(`${name}-v2.json`, []),
    '--dimensions', join(dir, `${name}-dims.json`),
    '--base', repo.base, '--root', repo.root,
    '--draft', '--out', next, '--json'
  ])
  assert.equal(merged.code, 0, merged.stderr)
  assert.match(merged.stderr, /^LEDGER REJECTED: regression: coverage\."checked" must be a list; the first ledger was kept$/m)
  const record = JSON.parse(merged.stdout)
  assert.deepEqual(record.coverage.regression, {
    checked: [{ what: 'a', at: 'lib/a.mjs:2-3' }],
    unread: [{ input: 'REVIEW_CONTEXT', reason: 'absent' }]
  })
  assert.deepEqual(record.proof.unproven, [])
  assert.ok(record.proof.uncited.includes('lib/b.mjs'))
  assert.deepEqual(record.proof.unread.map(u => u.dimension), ['regression'])
})

test('review brief names a deleted file under its old path, and a deleted line that reads "-- x" is not a file header', () => {
  const repo = gitRepo('brief-deleted', { 'lib/gone.mjs': 'export const g = 1\n', 'lib/kept.sql': '-- comment\nselect 1;\n' })
  const git = args => spawnSync('git', args, { cwd: repo.root, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@x.invalid', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@x.invalid' } })
  git(['rm', '-q', 'lib/gone.mjs'])
  writeFileSync(join(repo.root, 'lib/kept.sql'), 'select 1;\n')
  git(['commit', '-qam', 'delete'])
  const r = run(['review', 'brief', '--dimension', 'regression', '--base', repo.sha, '--root', repo.root])
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^ {2}- lib\/gone\.mjs: no changed lines/m)
  assert.match(r.stdout, /^ {2}- lib\/kept\.sql: no changed lines/m)
  assert.doesNotMatch(r.stdout, /^ {2}- comment/m)
  assert.match(r.stdout, /^ {2}- lib\/gone\.mjs$/m, 'the deleted source is among those the proof counts')
})

// The hunk parser `review brief` and the ship run's review step share (fan-out-
// the-strict-ship-review, D16): a pure function over the text of a `git diff -U0`.
test('changedRanges reads the post-image hunks, names a deleted file with no ranges, and ignores a "-- x" line', () => {
  const diff = [
    'diff --git a/lib/a.mjs b/lib/a.mjs',
    'index 1..2 100644',
    '--- a/lib/a.mjs',
    '+++ b/lib/a.mjs',
    '@@ -3,0 +4,2 @@ context',
    '+one',
    '+two',
    '@@ -10 +12 @@',
    '-old',
    '+new',
    '@@ -20,3 +21,0 @@',
    '-gone',
    'diff --git a/lib/gone.mjs b/lib/gone.mjs',
    'deleted file mode 100644',
    '--- a/lib/gone.mjs',
    '+++ /dev/null',
    '@@ -1 +0,0 @@',
    '-export const g = 1',
    'diff --git a/lib/kept.sql b/lib/kept.sql',
    '--- a/lib/kept.sql',
    '+++ b/lib/kept.sql',
    '@@ -1,2 +1 @@',
    '--- comment',
    '-select 1;',
    '+select 2;'
  ].join('\n')
  assert.deepEqual(changedRanges(diff), [
    { path: 'lib/a.mjs', ranges: [[4, 5], [12, 12]] },
    { path: 'lib/gone.mjs', ranges: [] },
    { path: 'lib/kept.sql', ranges: [[1, 1]] }
  ])
})

test('changedRanges lists an observed path the diff does not name after the diff, whole when its lines are given, and never twice', () => {
  const diff = ['diff --git a/lib/a.mjs b/lib/a.mjs', '--- a/lib/a.mjs', '+++ b/lib/a.mjs', '@@ -1 +1,2 @@', '-x', '+y', '+z'].join('\n')
  assert.deepEqual(
    changedRanges(diff, ['lib/a.mjs', { path: 'lib/fresh.mjs', lines: 3 }, 'README.md', { path: 'empty.txt', lines: 0 }, { path: 'lib/a.mjs', lines: 9 }]),
    [
      { path: 'lib/a.mjs', ranges: [[1, 2]] },
      { path: 'lib/fresh.mjs', ranges: [[1, 3]] },
      { path: 'README.md', ranges: [] },
      { path: 'empty.txt', ranges: [] }
    ]
  )
  assert.deepEqual(changedRanges('', ['only.md']), [{ path: 'only.md', ranges: [] }], 'no diff text: the observed paths, with no ranges')
  assert.deepEqual(changedRanges(undefined), [])
})

// --- domain-context: the cut and the cited selection (spec: review/domain-review) ---

test('pr28: domain-context sets partial naming hooks/spec-meter and citing maxDomainSpecChars, and prints DOMAIN REVIEW PARTIAL', () => {
  const pr28 = JSON.parse(readFileSync(new URL('../fixtures/review-proof/pr28/domain-context.json', import.meta.url), 'utf8'))
  const files = {}
  for (const [capability, text] of Object.entries(pr28.livingTexts)) files[`openspec/specs/${capability}/spec.md`] = text
  for (const p of pr28.changedPaths) files[p] = 'export {}\n'
  const repo = gitRepo('domain-pr28', files)
  writeGraph(repo.root, pr28.links)
  const args = ['domain-context', '--changed', pr28.changedPaths.join(','), '--root', repo.root]
  const out = runJson(args)
  assert.match(out.partial, /hooks\/spec-meter/)
  assert.match(out.partial, /maxDomainSpecChars/)
  assert.deepEqual(out.emptied, ['hooks/spec-meter'])
  assert.equal(out.capabilities[0].capability, 'hooks/settle-meter', 'the most-linked capability fills the cap first')
  const text = run(args)
  assert.match(text.stdout, /^DOMAIN REVIEW PARTIAL: .*hooks\/spec-meter/m)
})

test('domain-context selects a capability via cited for a changed file the graph does not hold', () => {
  const repo = gitRepo('domain-cited', {
    'openspec/specs/hooks/settle-meter/spec.md': '# settle meter\n\n## Requirements\n\n### Requirement: It reads lib/settle-meter.mjs\n\nThe meter SHALL live in `lib/settle-meter.mjs`.\n\n#### Scenario: x\n\n- **WHEN** y\n- **THEN** z\n',
    'lib/settle-meter.mjs': 'export {}\n'
  })
  writeGraph(repo.root, [])
  const out = runJson(['domain-context', '--changed', 'lib/settle-meter.mjs', '--root', repo.root])
  assert.deepEqual(out.capabilities.map(c => [c.capability, c.via]), [['hooks/settle-meter', 'cited']])
  assert.deepEqual(out.ungraphed.files.map(f => f.path), ['lib/settle-meter.mjs'])
})

const CITES = paths =>
  `# cap\n\n## Requirements\n\n### Requirement: It is cited\n\nIt SHALL live in ${paths.map(p => `\`${p}\``).join(' and ')}.\n\n#### Scenario: x\n\n- **WHEN** y\n- **THEN** z\n`

test('domain-context: a docs-only change the graph does not hold selects nothing by citation; cli/interlock still does', () => {
  const repo = gitRepo('domain-cited-docs', {
    'openspec/specs/review/skill/spec.md': CITES(['skills/review-code/SKILL.md', 'cli/interlock']),
    'skills/review-code/SKILL.md': '# skill\n',
    'cli/interlock': '#!/usr/bin/env node\n'
  })
  writeGraph(repo.root, [])
  const docs = runJson(['domain-context', '--changed', 'skills/review-code/SKILL.md', '--root', repo.root])
  assert.deepEqual(docs.capabilities, [], 'a doc the graph never indexes is not an ungraphed source file')
  assert.equal(docs.ungraphed, null)
  assert.equal(docs.citedUnread, null)
  const bin = runJson(['domain-context', '--changed', 'cli/interlock', '--root', repo.root])
  assert.deepEqual(bin.capabilities.map(c => [c.capability, c.via]), [['review/skill', 'cited']])
  assert.deepEqual(bin.ungraphed.files.map(f => f.path), ['cli/interlock'])
})

test('domain-context --base lists the living capabilities at the base, not the working tree', () => {
  const repo = gitRepo('domain-cited-base', {
    'openspec/specs/hooks/settle-meter/spec.md': CITES(['lib/settle-meter.mjs']),
    'lib/settle-meter.mjs': 'export {}\n'
  })
  // Gone from the working tree after the base: the base still has it in force.
  rmSync(join(repo.root, 'openspec', 'specs'), { recursive: true, force: true })
  writeGraph(repo.root, [])
  const out = runJson(['domain-context', '--changed', 'lib/settle-meter.mjs', '--base', repo.sha, '--root', repo.root])
  assert.deepEqual(out.capabilities.map(c => [c.capability, c.via]), [['hooks/settle-meter', 'cited']])
  assert.equal(out.citedUnread, null)
  assert.match(out.text, /It SHALL live in `lib\/settle-meter\.mjs`/)
})

// --- counts-as-source paths and the size classes (change judge-size-by-what-a-person-reads) ---

test('counts as source: review-policy --json lists sourcePaths from the working tree, and the text prints the source line', () => {
  const repo = policyRepo('rp-source-working', null)
  writeFileSync(join(repo.root, 'REVIEW.md'), '## Counts as Source\n- skills/\n- ./agents\n')
  const out = JSON.parse(run(['review-policy', '--root', repo.root, '--json']).stdout)
  assert.deepEqual(out.sourcePaths, ['skills', 'agents'])
  assert.deepEqual(out.problems, [])
  const text = run(['review-policy', '--root', repo.root])
  assert.equal(text.code, 0, text.stderr)
  assert.match(text.stdout, /^ {2}source: skills, agents$/m)
})

test('counts as source: review-policy --base lists the reference’s sourcePaths, never one only the working tree holds', () => {
  const based = policyRepo('rp-source-base', '## Counts as Source\n- skills/\n')
  writeFileSync(join(based.root, 'REVIEW.md'), '## Counts as Source\n- docs/\n')
  const fromRef = JSON.parse(run(['review-policy', '--base', 'policy-base', '--root', based.root, '--json']).stdout)
  assert.deepEqual(fromRef.sourcePaths, ['skills'])
  assert.equal(fromRef.differsFromBase, true)

  const added = policyRepo('rp-source-added', '## Always Human Review\n- lib/release/\n')
  writeFileSync(join(added.root, 'REVIEW.md'), '## Counts as Source\n- skills/\n')
  const notApplied = JSON.parse(run(['review-policy', '--base', 'policy-base', '--root', added.root, '--json']).stdout)
  assert.deepEqual(notApplied.sourcePaths, [])
  assert.equal(notApplied.differsFromBase, true)

  const none = policyRepo('rp-source-absent', null)
  writeFileSync(join(none.root, 'REVIEW.md'), '## Counts as Source\n- skills/\n')
  const absentAtRef = JSON.parse(run(['review-policy', '--base', 'policy-base', '--root', none.root, '--json']).stdout)
  assert.deepEqual(absentAtRef.sourcePaths, [])
  assert.deepEqual(absentAtRef.problems, [])
})

test('counts as source: the usage text names sourcePaths', () => {
  const { stdout } = run(['--help'])
  assert.ok(stdout.includes('sourcePaths'), 'the review-policy usage does not name sourcePaths')
})

/** The widget change plus `baseFiles` at the base; `edit` makes the head commit. */
function sizeRepo(sub, baseFiles, edit) {
  const repo = gitRepo(sub, { ...widgetChangeFiles(), ...baseFiles })
  edit(repo.root)
  gitAt(repo.root, 'add', '-A')
  gitAt(repo.root, 'commit', '-q', '-m', 'head')
  return { root: repo.root, base: repo.sha }
}
const linesOf = (n, word = 'line') => Array.from({ length: n }, (_, i) => `${word} ${i}\n`).join('')
const appendTo = (root, rel, text) => {
  const path = join(root, rel)
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, (existsSync(path) ? readFileSync(path, 'utf8') : '') + text)
}
const sizeSignal = repo => {
  const r = run(['merge-confidence', 'add-widget-catalogue', '--root', repo.root, '--base', repo.base, '--json'])
  assert.equal(r.stdout.trim().startsWith('{'), true, r.stderr)
  return signalIn(JSON.parse(r.stdout), 'diff.shape')
}
const classLine = (signal, cls) => (signal.evidence || []).find(line => line.startsWith(`${cls}:`))

test('size: merge-confidence --base counts source, test and prose apart, a renamed file as source', () => {
  const repo = sizeRepo(
    'mc-size-classes',
    {
      'src/a.ts': 'export const a = 1\n',
      'test/a.test.mjs': 'test\n',
      'docs/guide.md': '# Guide\n',
      'docs/draft.md': linesOf(10, 'draft')
    },
    root => {
      appendTo(root, 'src/a.ts', linesOf(2, 'src'))
      appendTo(root, 'test/a.test.mjs', linesOf(3, 'case'))
      appendTo(root, 'docs/guide.md', linesOf(4, 'para'))
      gitAt(root, 'mv', 'docs/draft.md', 'src/draft.ts')
      appendTo(root, 'src/draft.ts', 'one more\n')
    }
  )
  const signal = sizeSignal(repo)
  assert.equal(signal.band, 'green', said(signal))
  assert.ok(classLine(signal, 'source'), said(signal))
  assert.ok(classLine(signal, 'source').includes('3 changed line(s)'), said(signal))
  assert.ok(classLine(signal, 'source').includes('2 file(s)'), `the renamed file is source: ${said(signal)}`)
  assert.ok(classLine(signal, 'test').includes('3 changed line(s)'), said(signal))
  assert.ok(classLine(signal, 'test').includes('1 file(s)'), said(signal))
  assert.ok(classLine(signal, 'prose').includes('4 changed line(s)'), said(signal))
  assert.ok(classLine(signal, 'prose').includes('1 file(s)'), said(signal))
  assert.ok(classLine(signal, 'total').includes('4 changed file(s)'), said(signal))
})

test('size: a file under a path listed at the base under Counts as Source is counted as source, naming the list', () => {
  const repo = sizeRepo(
    'mc-size-listed',
    { 'REVIEW.md': '## Counts as Source\n- skills/\n', 'skills/settle/SKILL.md': '# Settle\n' },
    root => appendTo(root, 'skills/settle/SKILL.md', linesOf(5, 'step'))
  )
  const signal = sizeSignal(repo)
  assert.ok(classLine(signal, 'source').includes('5 changed line(s)'), said(signal))
  assert.ok(classLine(signal, 'source').includes('1 file(s)'), said(signal))
  const named = signal.evidence.find(line => line.includes('Counts as Source'))
  assert.ok(named && named.includes('skills'), said(signal))
  assert.ok(named.includes(repo.base) || named.includes(repo.base.slice(0, 7)), named)

  const unlisted = sizeRepo(
    'mc-size-unlisted',
    { 'skills/settle/SKILL.md': '# Settle\n' },
    root => appendTo(root, 'skills/settle/SKILL.md', linesOf(5, 'step'))
  )
  const prose = sizeSignal(unlisted)
  assert.ok(classLine(prose, 'prose').includes('5 changed line(s)'), said(prose))
  assert.ok(classLine(prose, 'source').includes('0 changed line(s)'), said(prose))
})

// --- post-the-proof-beside-the-findings: the validation comment's bound, the exec record, the checked handoff ---

test('validation bound: interlock limits names the validation comment bound, as a published integer', () => {
  assert.ok(
    Number.isInteger(LIMITS.maxValidationCommentChars) && LIMITS.maxValidationCommentChars > 0,
    'LIMITS.maxValidationCommentChars must be a positive integer'
  )
  const out = runJson(['limits'])
  assert.equal(out.limits.maxValidationCommentChars, LIMITS.maxValidationCommentChars)
  const text = run(['limits'])
  assert.equal(text.code, 0)
  assert.match(text.stdout, /validation comment/i, 'the printed list names the bound')
})

/** A scratch root for one exec-record test. */
function execRoot() {
  return mkdtempSync(join(tmpdir(), 'interlock-exec-record-'))
}

test('exec record: --record appends one line with the five keys into a directory that did not exist', () => {
  const root = execRoot()
  try {
    const record = join(root, 'new', 'dir', 'exec.jsonl')
    const r = run(['verify', 'exec', '--kind', 'unit', '--command', 'node -e "process.exit(0)"', '--record', record], { cwd: root })
    assert.equal(r.code, 0, r.stderr)
    const lines = readFileSync(record, 'utf8').trim().split('\n')
    assert.equal(lines.length, 1)
    const entry = JSON.parse(lines[0])
    assert.deepEqual(Object.keys(entry).sort(), ['at', 'command', 'durationMs', 'exitCode', 'kind'])
    assert.equal(entry.kind, 'unit')
    assert.equal(entry.command, 'node -e "process.exit(0)"')
    assert.equal(entry.exitCode, 0)
    assert.ok(Number.isInteger(entry.durationMs) && entry.durationMs >= 0, JSON.stringify(entry))
    assert.ok(!Number.isNaN(Date.parse(entry.at)), entry.at)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('exec record: a command that exits 3 is recorded as 3 and returned as 3', () => {
  const root = execRoot()
  try {
    const record = join(root, 'exec.jsonl')
    const r = run(['verify', 'exec', '--kind', 'lint', '--command', 'node -e "process.exit(3)"', '--record', record], { cwd: root })
    assert.equal(r.code, 3)
    assert.equal(JSON.parse(readFileSync(record, 'utf8').trim()).exitCode, 3)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('exec record: a record path that cannot be written is said on stderr, keeps the exit code and still appends the timing', () => {
  const root = execRoot()
  try {
    const blocker = join(root, 'blocker')
    writeFileSync(blocker, 'a regular file')
    const record = join(blocker, 'exec.jsonl')
    const r = run(['verify', 'exec', '--kind', 'unit', '--command', 'node -e "process.exit(0)"', '--record', record], { cwd: root })
    assert.equal(r.code, 0, r.stderr)
    assert.ok(r.stderr.includes(record), `stderr names the path: ${r.stderr}`)
    assert.match(r.stderr, /not written/i)
    const timings = readFileSync(join(root, '.claude/ship/verify-timings.jsonl'), 'utf8').trim().split('\n')
    assert.equal(timings.length, 1)
    assert.equal(JSON.parse(timings[0]).kind, 'unit')
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('exec record: without the flag no record file is written under .claude/ship/settle', () => {
  const root = execRoot()
  try {
    const r = run(['verify', 'exec', '--kind', 'unit', '--command', 'node -e "process.exit(0)"'], { cwd: root })
    assert.equal(r.code, 0, r.stderr)
    assert.equal(existsSync(join(root, '.claude/ship/settle')), false)
    assert.equal(readFileSync(join(root, '.claude/ship/verify-timings.jsonl'), 'utf8').trim().split('\n').length, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('exec record: two runs append two lines in the order they ended, the first unchanged', () => {
  const root = execRoot()
  try {
    const record = join(root, 'exec.jsonl')
    const first = run(['verify', 'exec', '--kind', 'unit', '--command', 'node -e "process.exit(1)"', '--record', record], { cwd: root })
    assert.equal(first.code, 1)
    const afterFirst = readFileSync(record, 'utf8')
    const second = run(['verify', 'exec', '--kind', 'unit', '--command', 'node -e "process.exit(0)"', '--record', record], { cwd: root })
    assert.equal(second.code, 0)
    const text = readFileSync(record, 'utf8')
    assert.ok(text.startsWith(afterFirst), 'the first line is unchanged by the second run')
    assert.deepEqual(text.trim().split('\n').map(l => JSON.parse(l).exitCode), [1, 0])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('exec record: the record line is the timing line, byte for byte (PR #46 review, F-c2b8b6a4)', () => {
  const root = execRoot()
  try {
    const record = join(root, 'exec.jsonl')
    const r = run(['verify', 'exec', '--kind', 'unit', '--command', 'node -e "process.exit(0)"', '--record', record], { cwd: root })
    assert.equal(r.code, 0, r.stderr)
    const timing = readFileSync(join(root, '.claude/ship/verify-timings.jsonl'), 'utf8')
    assert.equal(readFileSync(record, 'utf8'), timing)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('exec record: a --record with no file is said on stderr, writes no record, and keeps the exit code and the timing', () => {
  const root = execRoot()
  try {
    for (const argv of [
      ['verify', 'exec', '--record', '--kind', 'unit', '--command', 'node -e "process.exit(2)"'],
      ['verify', 'exec', '--kind', 'unit', '--command', 'node -e "process.exit(2)"', '--record', ' ']
    ]) {
      const r = run(argv, { cwd: root })
      assert.equal(r.code, 2, r.stderr)
      assert.match(r.stderr, /--record needs a file; no exec record will be written/)
      assert.equal(existsSync(join(root, ' ')), false, 'a blank value names no file')
    }
    assert.equal(readFileSync(join(root, '.claude/ship/verify-timings.jsonl'), 'utf8').trim().split('\n').length, 2)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

// A guard, not a red test: the verdict's reader already ignores the keys the
// checked handoff adds, so this may pass before the change lands.
test('handoff verdict: a checked handoff reads by its counts, and its extra keys change no signal', () => {
  const repo = livingRepo('mc-checked-handoff')
  const rows = Array.from({ length: SCENARIO_COUNT }, (_, i) => ({
    id: `C${i + 1}`,
    kind: 'scenario',
    title: `case ${i + 1}`,
    claimed: 'confirmed',
    status: i === 0 ? 'unconfirmed' : 'confirmed',
    cite: i === 0 ? null : 'src/widgets/catalogue.ts:1',
    reason: i === 0 ? 'no citation' : null
  }))
  const counts = { scenariosChecked: SCENARIO_COUNT, scenariosUnconfirmed: 1, requirementsChecked: 0, requirementsUnconfirmed: 0 }
  const checked = {
    ok: true,
    checked: true,
    head: repo.sha,
    detail: 'd',
    ...counts,
    claimed: { ...counts, scenariosUnconfirmed: 0 },
    rows,
    living: { skipped: null, partial: null, omitted: 0 },
    unknownRows: []
  }
  const withKeys = runJson([...baseArgs(repo), '--handoff', file('mc-checked-with.json', checked)])
  const delta = signalIn(withKeys, 'conformance.delta')
  assert.ok(said(delta).includes(`${SCENARIO_COUNT} of ${SCENARIO_COUNT} scenario(s) checked`), said(delta))
  assert.ok(said(delta).includes('1 unconfirmed'), said(delta))
  assert.equal(delta.band, 'amber')

  const stripped = { ...checked }
  for (const key of ['checked', 'rows', 'claimed', 'unknownRows', 'living']) delete stripped[key]
  const without = runJson([...baseArgs(repo), '--handoff', file('mc-checked-without.json', stripped)])
  assert.deepEqual(withKeys.signals, without.signals)
})

// --- prose unread: the proof classes the files an unread entry names (spec: review/review-proof) ---

const PROSE_SKILL_BASE = '## Counts as Source\n- skills/\n'

/**
 * A checkout whose first commit may hold a REVIEW.md, and whose second changes
 * `lib/a.mjs`, `docs/a.md` and `skills/settle/SKILL.md` (and the policy file,
 * when the head says something else). `base` is the first commit.
 */
function proseRepo(sub, baseReview, { headReview, skill = true } = {}) {
  const repo = gitRepo(sub, { 'lib/a.mjs': 'one\n', ...(baseReview === null ? {} : { 'REVIEW.md': baseReview }) })
  commitFiles(repo.root, {
    'lib/a.mjs': 'one\ntwo\n',
    'docs/a.md': '# doc\n',
    ...(skill ? { 'skills/settle/SKILL.md': '# skill\n' } : {}),
    ...(headReview === undefined ? {} : { 'REVIEW.md': headReview })
  })
  return { root: repo.root, base: repo.sha }
}

const DOCS_UNREAD = { input: 'the docs', reason: 'prose-only edits, not opened', paths: ['docs/a.md'] }
const SKILL_UNREAD = { input: 'the skill', reason: 'not opened', paths: ['skills/settle/SKILL.md'] }

/** One `technical-lead` answer citing `lib/a.mjs` with the given `unread` entries. */
function proseReview(tag, repo, unread, ...extra) {
  const answers = file(`pu-${tag}-answers.json`, [
    { dimension: 'technical-lead', findings: [], coverage: { checked: [{ what: 'the change', at: 'lib/a.mjs:2' }], unread } }
  ])
  const dims = file(`pu-${tag}-dims.json`, { selected: ['technical-lead'], ran: ['technical-lead'], unavailable: [], skipped: [] })
  return run(['review', '--findings', answers, '--verdicts', file(`pu-${tag}-v.json`, []), '--dimensions', dims, '--base', repo.base, '--root', repo.root, ...extra])
}
const proseJson = (tag, repo, unread, ...extra) => {
  const r = proseReview(tag, repo, unread, ...extra, '--json')
  assert.equal(r.code, 0, r.stderr)
  return { out: JSON.parse(r.stdout), stderr: r.stderr }
}
const entriesOf = (list, dimension = 'technical-lead') => (list.find(u => u.dimension === dimension) || { entries: [] }).entries

test('prose unread: a base that lists skills/ keeps the skill entry unread and lists the docs entry apart', () => {
  const repo = proseRepo('pu-listed', PROSE_SKILL_BASE)
  const { out } = proseJson('listed', repo, [DOCS_UNREAD, SKILL_UNREAD])
  assert.deepEqual(entriesOf(out.proof.proseUnread), [DOCS_UNREAD])
  assert.deepEqual(entriesOf(out.proof.unread), [SKILL_UNREAD])
  assert.equal(out.proof.proven, false)
  assert.deepEqual(out.coverage['technical-lead'].unread, [DOCS_UNREAD, SKILL_UNREAD], 'the record keeps paths on each entry')
})

test('prose unread: a head whose REVIEW.md drops skills/ does not lift its own skill entry', () => {
  const repo = proseRepo('pu-dropped', PROSE_SKILL_BASE, { headReview: '## Do Not Report\n- dist/\n' })
  const { out } = proseJson('dropped', repo, [DOCS_UNREAD, SKILL_UNREAD])
  assert.deepEqual(entriesOf(out.proof.proseUnread), [DOCS_UNREAD])
  assert.deepEqual(entriesOf(out.proof.unread), [SKILL_UNREAD])
})

test('prose unread: a base with no section lists the skill entry apart too', () => {
  const repo = proseRepo('pu-nosection', null)
  const { out } = proseJson('nosection', repo, [SKILL_UNREAD])
  assert.deepEqual(entriesOf(out.proof.proseUnread), [SKILL_UNREAD])
  assert.deepEqual(out.proof.unread, [])
  assert.equal(out.proof.proven, true)
})

test('prose unread: a section that could not be read in full lists nothing apart, and the policy problem is still reported', () => {
  const repo = proseRepo('pu-pattern', '## Counts as Source\n- skills/**\n')
  const { out } = proseJson('pattern', repo, [DOCS_UNREAD])
  assert.deepEqual(entriesOf(out.proof.unread), [DOCS_UNREAD])
  assert.deepEqual(out.proof.proseUnread, [])
  assert.equal(out.proof.proven, false)
  assert.ok(out.policyProblems.some(p => p.includes('skills/**')), JSON.stringify(out.policyProblems))
})

test('prose unread: a problem in another section changes nothing', () => {
  const repo = proseRepo('pu-other', '## Do Not Report\n- dist/**\n\n## Counts as Source\n- skills/\n')
  const { out } = proseJson('other', repo, [DOCS_UNREAD])
  assert.deepEqual(entriesOf(out.proof.proseUnread), [DOCS_UNREAD])
  assert.deepEqual(out.proof.unread, [])
  assert.ok(out.policyProblems.length > 0, 'the other section\'s problem is still printed')
})

test('prose unread: a problem that belongs to no section lists nothing apart', () => {
  const repo = proseRepo('pu-front', '---\nteam: platform\n---\n\n## Counts as Source\n- skills/\n')
  const { out } = proseJson('front', repo, [DOCS_UNREAD])
  assert.deepEqual(entriesOf(out.proof.unread), [DOCS_UNREAD])
  assert.deepEqual(out.proof.proseUnread, [])
  assert.equal(out.proof.proven, false)
  assert.ok(out.policyProblems.some(p => p.includes('team')), JSON.stringify(out.policyProblems))
})

test('prose unread: the review\'s proof: line names the dimension, proven and not proven', () => {
  const repo = proseRepo('pu-text', PROSE_SKILL_BASE, { skill: false })
  const proven = proseReview('text-a', repo, [DOCS_UNREAD])
  assert.equal(proven.code, 0, proven.stderr)
  assert.ok(proven.stdout.split('\n').includes('  proof: proven (1 of 1 changed source file(s) cited; prose left unread: technical-lead)'), proven.stdout)
  const mixed = proseReview('text-b', repo, [DOCS_UNREAD, { input: 'delta specs', reason: 'not opened' }])
  assert.equal(mixed.code, 0, mixed.stderr)
  assert.ok(
    mixed.stdout.split('\n').includes('  proof: not proven (0 unproven, 1 with unread inputs, 0 uncited; prose left unread: technical-lead)'),
    mixed.stdout
  )
})

test('prose unread: interlock review proof prints proven, then a line naming the prose left unread', () => {
  const repo = proseRepo('pu-proof', PROSE_SKILL_BASE, { skill: false })
  const record = join(dir, 'pu-proof', 'review.json')
  const written = proseReview('proof', repo, [DOCS_UNREAD], '--out', record, '--json')
  assert.equal(written.code, 0, written.stderr)
  const proof = run(['review', 'proof', '--review', record])
  assert.equal(proof.code, 0, proof.stderr)
  const lines = proof.stdout.split('\n').filter(Boolean)
  assert.equal(lines[0], 'proven')
  assert.match(lines[1], /technical-lead: prose left unread docs\/a\.md \(prose-only edits, not opened\)/)
  assert.equal(lines.length, 2)
})

test('prose unread: guard: a record with no prose left unread prints proven alone, and its proof: line holds no such words', () => {
  const repo = proseRepo('pu-none', PROSE_SKILL_BASE, { skill: false })
  const record = join(dir, 'pu-none', 'review.json')
  const written = proseReview('none', repo, [], '--out', record)
  assert.equal(written.code, 0, written.stderr)
  assert.doesNotMatch(written.stdout, /prose left unread/)
  const proof = run(['review', 'proof', '--review', record])
  assert.equal(proof.stdout, 'proven\n')
})

test('prose unread: a paths of the wrong shape exits 0 with no LEDGER REJECTED and the entry stays unread', () => {
  const repo = proseRepo('pu-shape', PROSE_SKILL_BASE, { skill: false })
  for (const [i, bad] of ['docs/a.md', [], ['docs/a.md', 3]].entries()) {
    const entry = { input: 'the docs', reason: 'prose-only edits, not opened', paths: bad }
    const { out, stderr } = proseJson(`shape${i}`, repo, [entry])
    assert.doesNotMatch(stderr, /LEDGER REJECTED/, JSON.stringify(bad))
    assert.deepEqual(out.proof.unproven, [], JSON.stringify(bad))
    assert.deepEqual(entriesOf(out.proof.unread), [{ input: 'the docs', reason: 'prose-only edits, not opened' }], JSON.stringify(bad))
    assert.deepEqual(out.proof.proseUnread, [], JSON.stringify(bad))
    assert.equal(out.proof.proven, false)
  }
})

test('prose unread: a paths of the wrong shape is named on stderr as PATHS IGNORED, once per entry (PR #46 review, F-1436098d)', () => {
  const repo = proseRepo('pu-said', PROSE_SKILL_BASE, { skill: false })
  for (const [i, bad] of ['docs/a.md', [], ['docs/a.md', 3]].entries()) {
    const entry = { input: 'the docs', reason: 'prose-only edits, not opened', paths: bad }
    const { stderr } = proseJson(`said${i}`, repo, [entry])
    const said = stderr.split('\n').filter(line => line.startsWith('PATHS IGNORED: '))
    assert.equal(said.length, 1, `${JSON.stringify(bad)}: ${stderr}`)
    assert.match(said[0], /^PATHS IGNORED: technical-lead: unread\[0\] "the docs" .*stays unread$/)
  }
  const { stderr: clean } = proseJson('said-clean', repo, [DOCS_UNREAD])
  assert.doesNotMatch(clean, /PATHS IGNORED/)
})

// --- reviewing a colleague's pull request: target, bind, comment (spec: review/pull-request-review) ---
//
// Three prefixes, one per task that turns them green: `pr review target:` (task 2.1), `pr review bind:`
// (task 2.2) and `pr review comment:` (task 2.3). The bind and comment tests share a temporary
// repository whose target is built here from the shape the design gives, so they do not wait on
// `interlock review target`.

const PR_GITHUB_DOC = (base, head, over = {}) => ({
  number: 44,
  url: 'https://github.com/owner/repo/pull/44',
  state: 'OPEN',
  isDraft: false,
  isCrossRepository: false,
  baseRefName: 'main',
  baseRefOid: base,
  headRefName: 'feat/x',
  headRefOid: head,
  ...over
})

const PR_GITLAB_DOC = (base, head, over = {}) => ({
  iid: 12,
  web_url: 'https://gitlab.com/owner/repo/-/merge_requests/12',
  state: 'opened',
  draft: false,
  source_project_id: 7,
  target_project_id: 7,
  target_branch: 'main',
  source_branch: 'feat/y',
  sha: head,
  diff_refs: { base_sha: base, head_sha: head, start_sha: base },
  ...over
})

const PR_BASE_SHA = 'a'.repeat(40)
const PR_HEAD_SHA = 'b'.repeat(40)

// --- interlock review target ---

test('pr review target: --github reads a document, prints the target and writes it at the path it names under the repository', () => {
  const repo = gitRepo('pr-target-github', { 'README.md': 'x\n' })
  const doc = file('pr-target-github-doc.json', PR_GITHUB_DOC(PR_BASE_SHA, PR_HEAD_SHA))
  const r = run(['review', 'target', '--github', doc, '--json'], { cwd: repo.root })
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.platform, 'github')
  assert.equal(out.number, 44)
  assert.equal(out.head.sha, PR_HEAD_SHA)
  assert.equal(out.base.sha, PR_BASE_SHA)
  assert.equal(out.base.ref, 'main')
  assert.equal(out.runCode, false)
  const written = join(repo.root, out.file)
  assert.ok(existsSync(written), `no target file at ${written}`)
  assert.ok(written.startsWith(join(repo.root, out.dir)), 'the file sits inside the session directory')
  // The file is the printed target, field for field; the printed `lines` are the one addition, never in the file (M3).
  const { lines, ...printed } = out
  assert.deepEqual(JSON.parse(readFileSync(written, 'utf8')), printed)
  assert.deepEqual(Object.keys(lines), Object.keys(out.commands), 'one printed line for each command')
  assert.ok(out.worktree.startsWith('/') && out.worktree.endsWith(`/.claude/worktrees/review-pr-github-44-${PR_HEAD_SHA.slice(0, 12)}`), out.worktree)
})

test('pr review target: --gitlab reads a document the same way, and --run-code is recorded', () => {
  const repo = gitRepo('pr-target-gitlab', { 'README.md': 'x\n' })
  const doc = file('pr-target-gitlab-doc.json', PR_GITLAB_DOC(PR_BASE_SHA, PR_HEAD_SHA))
  const r = run(['review', 'target', '--gitlab', doc, '--run-code', '--json'], { cwd: repo.root })
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.platform, 'gitlab')
  assert.equal(out.number, 12)
  assert.equal(out.base.sha, PR_BASE_SHA, 'the base is diff_refs.base_sha')
  assert.equal(out.runCode, true)
  const { lines, ...printed } = out
  assert.deepEqual(JSON.parse(readFileSync(join(repo.root, out.file), 'utf8')), printed)
  assert.ok(lines && typeof lines.fetch === 'string', 'the printed target carries the lines')
})

test('pr review target: each command is printed as one shell line: a root holding a space stays one word, and the text and --json agree (M3)', () => {
  const repo = gitRepo('pr target spaced root', { 'README.md': 'x\n' })
  const doc = file('pr-target-spaced-doc.json', PR_GITHUB_DOC(PR_BASE_SHA, PR_HEAD_SHA, { baseRefName: 'release/1.2' }))
  const r = run(['review', 'target', '--github', doc, '--json'], { cwd: repo.root })
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.ok(out.worktree.includes(' '), `the root holds a space: ${out.worktree}`)
  assert.equal(out.lines.fetch, 'git fetch origin refs/heads/release/1.2 refs/pull/44/head', 'plain words print as themselves')
  assert.equal(out.lines.worktreeAdd, `git worktree add --detach '${out.worktree}' ${PR_HEAD_SHA}`)
  assert.equal(out.lines.changed, `git -C '${out.worktree}' diff --name-only ${PR_BASE_SHA}...HEAD`)
  assert.equal(out.lines.worktreeRemove, `git worktree remove --force '${out.worktree}'`)
  // The shell reads each line back as the argv the target holds.
  for (const [name, line] of Object.entries(out.lines)) {
    const words = spawnSync('sh', ['-c', `for w in ${line}; do printf '%s\\n' "$w"; done`], { encoding: 'utf8' })
    assert.deepEqual(words.stdout.split('\n').slice(0, -1), out.commands[name], `${name}: ${line}`)
  }
  const text = run(['review', 'target', '--github', doc], { cwd: repo.root })
  assert.equal(text.code, 0, text.stderr)
  for (const [name, line] of Object.entries(out.lines)) assert.ok(text.stdout.split('\n').includes(`  ${name}: ${line}`), `the text form prints ${name} as its line: ${text.stdout}`)
})

test('pr review target: a base branch holding a character a shell would read exits 1 and writes nothing (M3)', () => {
  const repo = gitRepo('pr-target-shell-base', { 'README.md': 'x\n' })
  for (const base of ['x$(id)', 'main;curl${IFS}x|sh']) {
    const r = run(['review', 'target', '--github', '-', '--json'], { cwd: repo.root, input: JSON.stringify(PR_GITHUB_DOC(PR_BASE_SHA, PR_HEAD_SHA, { baseRefName: base })) })
    assert.equal(r.code, 1, base)
    assert.equal(r.stdout, '', base)
    assert.match(r.stderr, /baseRefName[\s\S]*a shell would read/, base)
  }
  assert.ok(!existsSync(join(repo.root, '.claude', 'ship', 'review-pr')), 'nothing was written')
})

test('pr review target: the document is read from standard input with `-`', () => {
  const repo = gitRepo('pr-target-stdin', { 'README.md': 'x\n' })
  const r = run(['review', 'target', '--github', '-', '--json'], { cwd: repo.root, input: JSON.stringify(PR_GITHUB_DOC(PR_BASE_SHA, PR_HEAD_SHA)) })
  assert.equal(r.code, 0, r.stderr)
  assert.equal(JSON.parse(r.stdout).number, 44)
})

test('pr review target: a fork document exits 1 with nothing on standard output and no file written', () => {
  const repo = gitRepo('pr-target-fork', { 'README.md': 'x\n' })
  const doc = file('pr-target-fork-doc.json', PR_GITHUB_DOC(PR_BASE_SHA, PR_HEAD_SHA, { isCrossRepository: true }))
  const r = run(['review', 'target', '--github', doc, '--json'], { cwd: repo.root })
  assert.equal(r.code, 1)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /fork/i)
  assert.ok(!existsSync(join(repo.root, '.claude', 'ship', 'review-pr')), 'nothing was written')
  const lab = run(['review', 'target', '--gitlab', file('pr-target-fork-gitlab.json', PR_GITLAB_DOC(PR_BASE_SHA, PR_HEAD_SHA, { source_project_id: 9 }))], { cwd: repo.root })
  assert.equal(lab.code, 1)
  assert.equal(lab.stdout, '')
  assert.ok(!existsSync(join(repo.root, '.claude', 'ship', 'review-pr')), 'nothing was written for the GitLab fork either')
})

test('pr review target: empty standard input exits 1 saying the platform CLI printed no document, on both platforms, and writes nothing', () => {
  const repo = gitRepo('pr-target-empty', { 'README.md': 'x\n' })
  for (const platform of ['--github', '--gitlab']) {
    const r = run(['review', 'target', platform, '-'], { cwd: repo.root, input: '' })
    assert.equal(r.code, 1, platform)
    assert.equal(r.stdout, '', platform)
    assert.match(r.stderr, /printed no document/, platform)
  }
  assert.ok(!existsSync(join(repo.root, '.claude', 'ship', 'review-pr')), 'nothing was written')
})

test('pr review target: a file holding text that is not JSON exits 1 with the same reason and writes nothing', () => {
  const repo = gitRepo('pr-target-text', { 'README.md': 'x\n' })
  const text = file('pr-target-text.txt', 'GraphQL: Could not resolve to a PullRequest with the number of 44.\n')
  const r = run(['review', 'target', '--github', text], { cwd: repo.root })
  assert.equal(r.code, 1)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /printed no document/)
  assert.ok(!existsSync(join(repo.root, '.claude', 'ship', 'review-pr')), 'nothing was written')
})

test('pr review target: the usage text names review target', () => {
  const r = run(['--help'])
  assert.match(r.stdout, /review target\b/)
  assert.match(usageSection('review:'), /review target\b|--github/)
})

// --- the repository the bind and comment tests share ---

/**
 * A repository whose person's tree sits on `main` (the base commit), a branch `feat/x` holding the pull
 * request's head commit, and the target's own worktree created by the target's own `worktreeAdd`.
 * The head changes `lib/a.mjs` lines 2-3 and `hooks/guard-commit.mjs` line 2, adds a living-spec
 * requirement the base lacks, and adds the OpenSpec change `add-export`, which `main` does not hold.
 */
function prRepo(sub, { runCode = false } = {}) {
  const repo = gitRepo(sub, {
    'lib/a.mjs': 'one\ntwo\n',
    'lib/b.mjs': 'b\n',
    [GUARD_COMMIT]: 'export {}\n',
    [TOOL_GUARDS_PATH]: TOOL_GUARDS_SPEC
  })
  const base = repo.sha
  gitAt(repo.root, 'checkout', '-q', '-b', 'feat/x')
  const head = commitFiles(
    repo.root,
    {
      'lib/a.mjs': 'one\nTWO\nthree\n',
      [GUARD_COMMIT]: 'export {}\nexport const guarded = true\n',
      [TOOL_GUARDS_PATH]: `${TOOL_GUARDS_SPEC}\n### Requirement: Head only\n\nText SHALL.\n`,
      'openspec/changes/add-export/proposal.md': '# Proposal\n\nAdd an export.\n',
      'openspec/changes/add-export/design.md': '# Design\n\nOne file.\n',
      'openspec/changes/add-export/tasks.md': '# Tasks\n\n- [ ] 1.1 Write it\n',
      'openspec/changes/add-export/specs/export/spec.md': '## ADDED Requirements\n\n### Requirement: Export SHALL write a file\n\nIt SHALL.\n'
    },
    'the pull request'
  )
  gitAt(repo.root, 'checkout', '-q', 'main')
  const real = realpathSync(repo.root)
  const short = head.slice(0, 12)
  const tdir = `.claude/ship/review-pr/github-44-${short}`
  const worktree = join(real, '.claude', 'worktrees', `review-pr-github-44-${short}`)
  const target = {
    platform: 'github',
    number: 44,
    url: 'https://github.com/owner/repo/pull/44',
    draft: false,
    base: { ref: 'main', sha: base },
    head: { ref: 'feat/x', sha: head },
    runCode,
    dir: tdir,
    file: `${tdir}/target.json`,
    worktree,
    commands: {
      fetch: ['git', 'fetch', 'origin', 'refs/heads/main', 'refs/pull/44/head'],
      worktreeAdd: ['git', 'worktree', 'add', '--detach', worktree, head],
      changed: ['git', '-C', worktree, 'diff', '--name-only', `${base}...HEAD`],
      worktreeRemove: ['git', 'worktree', 'remove', '--force', worktree]
    }
  }
  const targetFile = join(repo.root, target.file)
  mkdirSync(dirname(targetFile), { recursive: true })
  writeFileSync(targetFile, JSON.stringify(target, null, 2))
  const [cmd, ...args] = target.commands.worktreeAdd
  const added = spawnSync(cmd, args, { cwd: repo.root, encoding: 'utf8', env: { ...process.env, ...GIT_IDENTITY } })
  assert.equal(added.status, 0, `the target's own worktreeAdd failed: ${added.stderr}`)
  return { root: repo.root, base, head, target, targetFile, worktree }
}

/** `git rev-parse HEAD` inside a directory. */
const headOfDir = cwd => gitAt(cwd, 'rev-parse', 'HEAD').stdout.trim()

const PR_CHANGED = 'lib/a.mjs,hooks/guard-commit.mjs'

/** A dimension brief under the repository's target, run from the person's own tree. */
const prBrief = (repo, dimension, ...more) =>
  run(['review', 'brief', '--dimension', dimension, '--target', repo.targetFile, ...more], { cwd: repo.root })

// --- bind: dimension and skeptic briefs ---

test('pr review bind: a dimension brief holds REVIEW ROOT with the worktree, the target\'s base and head, and the changed file with its ranges', () => {
  const repo = prRepo('pr-bind-brief')
  assert.equal(headOfDir(repo.worktree), repo.head, 'the fixture\'s worktree is at the pinned head')
  assert.notEqual(headOfDir(repo.root), repo.head, 'the person\'s own tree is on another commit')
  const r = prBrief(repo, 'regression', '--changed', 'lib/a.mjs')
  assert.equal(r.code, 0, r.stderr)
  assert.ok(r.stdout.includes('REVIEW ROOT'), r.stdout)
  assert.ok(r.stdout.includes(repo.worktree), 'the worktree\'s absolute path')
  assert.ok(r.stdout.includes(repo.base), 'the base commit')
  assert.ok(r.stdout.includes(repo.head), 'the head commit')
  assert.match(r.stdout, /^ {2}- lib\/a\.mjs: 2-3$/m)
  assert.equal(r.stdout.split('\n')[0], '# Dimension: regression', 'the first line is the rubric\'s')
})

test("pr review bind: the person's diff configuration does not change the scope a brief lists (PR #46 review, M1)", () => {
  const repo = prRepo('pr-bind-config')
  const external = join(dir, 'pr-bind-config', 'ext-diff.sh')
  writeFileSync(external, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  for (const [key, value] of [['diff.srcPrefix', 'old/'], ['diff.dstPrefix', 'new/'], ['diff.mnemonicPrefix', 'true'], ['diff.external', external]]) {
    gitAt(repo.root, 'config', key, value)
  }
  const r = prBrief(repo, 'regression', '--changed', 'lib/a.mjs')
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^ {2}- lib\/a\.mjs: 2-3$/m, r.stdout)
  assert.ok(!r.stdout.includes('new/lib/a.mjs'), 'no configured prefix reaches the scope')
})

test('pr review bind: a domain brief reads --changed - from standard input once, as the skill pipes it (PR #46 review, M3)', () => {
  const repo = prRepo('pr-bind-stdin')
  const r = run(['review', 'brief', '--dimension', 'domain', '--target', repo.targetFile, '--changed', '-'], { cwd: repo.root, input: 'lib/a.mjs\n' })
  assert.equal(r.code, 0, r.stderr)
  assert.ok(!/already been read/.test(r.stderr), r.stderr)
  assert.match(r.stdout, /^ {2}- lib\/a\.mjs: 2-3$/m, r.stdout)
})

test('pr review bind: a dimension brief quotes the review context of the directory it runs in, never the worktree\'s', () => {
  const repo = prRepo('pr-bind-context')
  mkdirSync(join(repo.root, '.claude', 'graph'), { recursive: true })
  writeFileSync(join(repo.root, '.claude', 'graph', 'REVIEW_CONTEXT.md'), 'PRIMER-OF-THE-PERSONS-OWN-TREE\n')
  mkdirSync(join(repo.worktree, '.claude', 'graph'), { recursive: true })
  writeFileSync(join(repo.worktree, '.claude', 'graph', 'REVIEW_CONTEXT.md'), 'PRIMER-INSIDE-THE-PULL-REQUEST\n')
  const r = prBrief(repo, 'regression', '--changed', 'lib/a.mjs')
  assert.equal(r.code, 0, r.stderr)
  assert.ok(r.stdout.includes('PRIMER-OF-THE-PERSONS-OWN-TREE'), 'the person\'s own context is quoted')
  assert.ok(!r.stdout.includes('PRIMER-INSIDE-THE-PULL-REQUEST'), 'the worktree\'s copy is the pull request\'s, and is not read')
})

test('pr review bind: the skeptic prompts hold the same REVIEW ROOT paragraph in every prompt', () => {
  const repo = prRepo('pr-bind-skeptics')
  const findings = file('pr-bind-skeptics-findings.json', [
    { dimension: 'regression', findings: [{ severity: 'warning', file: 'lib/a.mjs', line: 2, title: 'one', description: 'd' }] }
  ])
  const r = run(['review', 'brief', '--skeptics', '--findings', findings, '--target', repo.targetFile, '--json'], { cwd: repo.root })
  assert.equal(r.code, 0, r.stderr)
  const { prompts } = JSON.parse(r.stdout)
  assert.equal(prompts.length, 2)
  const paragraphs = prompts.map(p => /REVIEW ROOT[\s\S]*?(?=\n\s*\n|$)/.exec(p.prompt)?.[0])
  assert.ok(paragraphs.every(Boolean), 'every prompt holds a REVIEW ROOT paragraph')
  assert.equal(paragraphs[0], paragraphs[1])
  assert.ok(paragraphs[0].includes(repo.worktree), paragraphs[0])
  assert.ok(prompts[0].prompt.startsWith('You are a skeptical code reviewer.\n'))
  assert.ok(prompts[1].prompt.startsWith('You are an independent reviewer giving a second opinion.\n'))
})

test('pr review bind: a named change is resolved inside the worktree, where the person\'s own tree has none', () => {
  const repo = prRepo('pr-bind-change')
  assert.ok(!existsSync(join(repo.root, 'openspec', 'changes', 'add-export')), 'the person\'s tree does not hold the change')
  const r = prBrief(repo, 'technical-lead', '--change', 'add-export', '--changed', PR_CHANGED)
  assert.equal(r.code, 0, r.stderr)
  for (const artifact of ['proposal.md', 'design.md', 'tasks.md']) {
    assert.ok(r.stdout.includes(`openspec/changes/add-export/${artifact}`), `${artifact} is listed`)
  }
})

test('pr review bind: a target does not allow code to run by default, and a target that does says so in the prompt', () => {
  const quiet = prBrief(prRepo('pr-bind-norun'), 'regression', '--changed', 'lib/a.mjs')
  assert.equal(quiet.code, 0, quiet.stderr)
  assert.ok(quiet.stdout.includes('none of it'), 'read-and-run-nothing under runCode false')
  assert.ok(!quiet.stdout.includes('a single test file'))
  const loud = prBrief(prRepo('pr-bind-run', { runCode: true }), 'regression', '--changed', 'lib/a.mjs')
  assert.equal(loud.code, 0, loud.stderr)
  assert.ok(loud.stdout.includes('a single test file'), 'the ordinary run line under runCode true')
  assert.ok(!loud.stdout.includes('none of it'))
})

test('pr review bind: without --target a dimension prompt and the skeptic prompts hold neither REVIEW ROOT nor preExisting', () => {
  const repo = prRepo('pr-bind-without')
  const brief = run(['review', 'brief', '--dimension', 'regression', '--base', repo.base, '--changed', 'lib/a.mjs', '--root', repo.worktree])
  assert.equal(brief.code, 0, brief.stderr)
  assert.ok(!brief.stdout.includes('REVIEW ROOT'))
  assert.ok(!brief.stdout.includes('preExisting'))
  const findings = file('pr-bind-without-findings.json', [{ dimension: 'regression', findings: [{ severity: 'warning', file: 'lib/a.mjs', line: 2, title: 'one', description: 'd' }] }])
  const skeptics = run(['review', 'brief', '--skeptics', '--findings', findings, '--json'])
  assert.equal(skeptics.code, 0, skeptics.stderr)
  for (const { prompt } of JSON.parse(skeptics.stdout).prompts) {
    assert.ok(!prompt.includes('REVIEW ROOT'))
    assert.ok(!prompt.includes('preExisting'))
  }
  // And under a target the dimension prompt does ask for the mark, so the absence above is not vacuous.
  assert.ok(prBrief(repo, 'regression', '--changed', 'lib/a.mjs').stdout.includes('preExisting'))
})

// --- bind: refusals ---

test('pr review bind: a worktree moved to another commit exits 1 with nothing on standard output, and standard error names both commits', () => {
  const repo = prRepo('pr-bind-moved')
  const moved = gitAt(repo.worktree, 'checkout', '-q', '--detach', repo.base)
  assert.equal(moved.status, 0, moved.stderr)
  const r = prBrief(repo, 'regression', '--changed', 'lib/a.mjs')
  assert.equal(r.code, 1)
  assert.equal(r.stdout, '')
  assert.ok(r.stderr.includes(repo.base), `the worktree's commit: ${r.stderr}`)
  assert.ok(r.stderr.includes(repo.head), `the target's commit: ${r.stderr}`)
})

test('pr review bind: --base beside --target exits 1 naming --base and saying the target supplies it', () => {
  const repo = prRepo('pr-bind-base')
  const r = prBrief(repo, 'regression', '--changed', 'lib/a.mjs', '--base', 'origin/main')
  assert.equal(r.code, 1)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /--base/)
  assert.match(r.stderr, /suppl/i)
})

test('pr review bind: --root beside --target exits 1 naming --root, on brief and on domain-context', () => {
  const repo = prRepo('pr-bind-root')
  const brief = prBrief(repo, 'regression', '--changed', 'lib/a.mjs', '--root', repo.root)
  assert.equal(brief.code, 1)
  assert.equal(brief.stdout, '')
  assert.match(brief.stderr, /--root/)
  assert.match(brief.stderr, /suppl/i)
  const domain = run(['domain-context', '--target', repo.targetFile, '--changed', GUARD_COMMIT, '--root', repo.root], { cwd: repo.root })
  assert.equal(domain.code, 1)
  assert.equal(domain.stdout, '')
  assert.match(domain.stderr, /--root/)
  assert.match(domain.stderr, /suppl/i)
})

test('pr review bind: --head beside --target exits 1 naming --head and writes no record', () => {
  const repo = prRepo('pr-bind-head')
  const findings = file('pr-bind-head-findings.json', [{ dimension: 'regression', findings: [], coverage: ledgerOf('lib/a.mjs:2-3') }])
  const dims = file('pr-bind-head-dims.json', { selected: ['regression'], ran: ['regression'], unavailable: [], skipped: [] })
  const out = join(dir, 'pr-bind-head', 'review.json')
  const r = run(
    ['review', '--target', repo.targetFile, '--head', repo.head, '--findings', findings, '--verdicts', file('pr-bind-head-v.json', []), '--changed', PR_CHANGED, '--dimensions', dims, '--out', out],
    { cwd: repo.root }
  )
  assert.equal(r.code, 1)
  assert.match(r.stderr, /--head/)
  assert.match(r.stderr, /suppl/i)
  assert.ok(!existsSync(out), 'no record was written')
})

test('pr review bind: a removed worktree exits 1 naming its path, and a record is not written', () => {
  const repo = prRepo('pr-bind-removed')
  const [cmd, ...args] = repo.target.commands.worktreeRemove
  assert.equal(spawnSync(cmd, args, { cwd: repo.root, encoding: 'utf8' }).status, 0)
  const brief = prBrief(repo, 'regression', '--changed', 'lib/a.mjs')
  assert.equal(brief.code, 1)
  assert.equal(brief.stdout, '')
  assert.ok(brief.stderr.includes(repo.worktree), brief.stderr)
  const out = join(dir, 'pr-bind-removed', 'review.json')
  const record = run(
    ['review', '--target', repo.targetFile, '--findings', file('pr-bind-removed-f.json', [{ dimension: 'regression', findings: [] }]), '--verdicts', file('pr-bind-removed-v.json', []), '--out', out],
    { cwd: repo.root }
  )
  assert.equal(record.code, 1)
  assert.ok(record.stderr.includes(repo.worktree), record.stderr)
  assert.ok(!existsSync(out))
})

test('pr review bind: a file that is not a target exits 1 with nothing on standard output', () => {
  const repo = prRepo('pr-bind-notatarget')
  const notTarget = file('pr-bind-not-a-target.json', { platform: 'github', number: 44 })
  const r = run(['review', 'brief', '--dimension', 'regression', '--target', notTarget, '--changed', 'lib/a.mjs'], { cwd: repo.root })
  assert.equal(r.code, 1)
  assert.equal(r.stdout, '')
  assert.match(r.stderr, /target/i)
  assert.match(r.stderr, /pr-bind-not-a-target\.json|not a (review )?target|invalid target/i)
  const missing = run(['review', 'brief', '--dimension', 'regression', '--target', join(dir, 'no-such-target.json'), '--changed', 'lib/a.mjs'], { cwd: repo.root })
  assert.equal(missing.code, 1)
  assert.equal(missing.stdout, '')
})

// --- bind: the domain context and the record ---

test('pr review bind: domain-context reads the living requirements at the target\'s base commit', () => {
  const repo = prRepo('pr-bind-domain')
  // The graph is an ignored file: the skill builds one in the worktree, and the person's tree may keep its own.
  for (const root of [repo.root, repo.worktree]) writeGraph(root, [specEdge(TOOL_GUARDS_PATH, GUARD_COMMIT)])
  const r = run(['domain-context', '--target', repo.targetFile, '--changed', GUARD_COMMIT, '--json'], { cwd: repo.root })
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.selected, true, r.stdout)
  assert.equal(out.ref, repo.base, 'the reference the text was read from is the target\'s base')
  assert.ok(out.text.includes('Every guard SHALL fail open'), out.text)
  assert.ok(!out.text.includes('Head only'), 'the head\'s own addition is not the living requirement')
})

/** Findings, verdicts and a dimension record for one surviving finding on `lib/a.mjs`, optionally marked. */
function prAnswers(tag, { preExisting } = {}) {
  const raised = {
    severity: 'warning',
    file: 'lib/a.mjs',
    line: 1,
    title: 'Old unguarded read',
    description: 'It reads the value unchecked.',
    ...(preExisting === undefined ? {} : { preExisting })
  }
  const verdict = { findingTitle: 'Old unguarded read', isReal: true, confidence: 0.9, reasoning: 'read it', evidence: 'lib/a.mjs:1', refinedSeverity: 'warning', qualityScore: 4, severityScore: 3 }
  return {
    findings: file(`${tag}-findings.json`, [
      { dimension: 'regression', findings: [raised], coverage: { checked: [{ what: 'the change', at: 'lib/a.mjs:2-3' }, { what: 'the guard', at: 'hooks/guard-commit.mjs:2' }], unread: [] } }
    ]),
    verdicts: file(`${tag}-verdicts.json`, [verdict, verdict]),
    dims: file(`${tag}-dims.json`, { selected: ['regression'], ran: ['regression'], unavailable: [], skipped: [] })
  }
}

test('pr review bind: review --target writes a record whose head is the target\'s, judged against the target\'s changed files, and keeps the preExisting mark', () => {
  const repo = prRepo('pr-bind-record')
  const a = prAnswers('pr-bind-record', { preExisting: true })
  const out = join(dir, 'pr-bind-record', 'review.json')
  const r = run(
    ['review', '--target', repo.targetFile, '--findings', a.findings, '--verdicts', a.verdicts, '--changed', PR_CHANGED, '--dimensions', a.dims, '--out', out, '--json'],
    { cwd: repo.root }
  )
  assert.equal(r.code, 0, r.stderr)
  const record = JSON.parse(readFileSync(out, 'utf8'))
  assert.equal(record.head, repo.head, 'the record is bound to the platform\'s head, not the person\'s own')
  assert.equal(record.surviving.length, 1)
  assert.equal(record.surviving[0].preExisting, true, 'the mark is kept on the surviving finding')
  assert.equal(record.proof.proven, true, JSON.stringify(record.proof))
  assert.deepEqual(record.proof.uncited, [])
  assert.ok(record.proof.changed >= 2, 'both source files the target\'s base and head differ in are in the proof')
})

test('pr review bind: --metrics under a target lands in the repository the command ran in, not inside the worktree', () => {
  const repo = prRepo('pr-bind-metrics')
  const a = prAnswers('pr-bind-metrics')
  const out = join(dir, 'pr-bind-metrics', 'review.json')
  const r = run(
    ['review', '--target', repo.targetFile, '--findings', a.findings, '--verdicts', a.verdicts, '--changed', PR_CHANGED, '--dimensions', a.dims, '--metrics', 'add-export', '--out', out, '--json'],
    { cwd: repo.root }
  )
  assert.equal(r.code, 0, r.stderr)
  const { metrics } = JSON.parse(r.stdout)
  assert.equal(metrics.written, true, JSON.stringify(metrics))
  const real = realpathSync(metrics.path)
  assert.ok(real.startsWith(join(realpathSync(repo.root), '.claude', 'metrics')), `under the person's tree: ${real}`)
  assert.ok(!real.startsWith(repo.worktree), `not inside the worktree: ${real}`)
  assert.ok(!existsSync(join(repo.worktree, '.claude', 'metrics')))
})

test('pr review bind: the usage text names --target', () => {
  const help = run(['--help']).stdout
  assert.match(help, /--target\b/)
  assert.match(usageSection('review:'), /--target\b/)
})

// --- interlock review comment ---

/** A record at `head` holding the findings, written where the comment tests read it. */
function prRecord(tag, head, surviving, proof) {
  return file(`${tag}-record.json`, { head, surviving, counts: { raised: surviving.length, surviving: surviving.length }, ...(proof === undefined ? {} : { proof }) })
}

const PR_PROVEN = { proven: true, dimensions: ['regression'], carried: [], unproven: [], unread: [], proseUnread: [], uncited: [], changed: 2, cited: 2, reruns: 0, rejected: [] }

const prFinding = (over = {}) => ({ severity: 'warning', dimension: 'regression', file: 'lib/a.mjs', line: 1, title: 'Old unguarded read', description: 'It reads the value unchecked.', ...over })

test('pr review comment: prints the comment and writes the same text to --out', () => {
  const repo = prRepo('pr-comment-print')
  const record = prRecord('pr-comment-print', repo.head, [prFinding({ severity: 'blocker', line: 2, title: 'Drops the last row' })], PR_PROVEN)
  const out = join(dir, 'pr-comment-print', 'comment.md')
  const r = run(['review', 'comment', '--review', record, '--target', repo.targetFile, '--out', out], { cwd: repo.root })
  assert.equal(r.code, 0, r.stderr)
  assert.ok(r.stdout.startsWith(`## Automated review — ${repo.head}`), r.stdout)
  assert.ok(r.stdout.includes('Drops the last row'))
  assert.ok(existsSync(out), 'the file was written')
  assert.equal(readFileSync(out, 'utf8'), r.stdout, 'the file holds what was printed')
  assert.ok(r.stdout.includes('Reviewers read the code and ran none of it.'))
})

test('pr review comment: --json carries severity, weight and preExistingRefused, and the diff decides which marks are confirmed', () => {
  const repo = prRepo('pr-comment-json')
  const surviving = [
    prFinding({ severity: 'blocker', file: 'lib/a.mjs', line: 2, title: 'Changed-line blocker' }),
    prFinding({ severity: 'warning', file: 'lib/a.mjs', line: 1, title: 'Unchanged line, marked', preExisting: true }),
    prFinding({ severity: 'warning', file: 'lib/a.mjs', line: 2, title: 'Changed line, marked', preExisting: true }),
    prFinding({ severity: 'warning', file: 'lib/b.mjs', line: 1, title: 'Untouched file, marked', preExisting: true }),
    prFinding({ severity: 'warning', file: 'lib/b.mjs', line: 1, title: 'Untouched file, unmarked' }),
    prFinding({ severity: 'suggestion', file: 'lib/b.mjs', line: 1, title: 'A marked nit', preExisting: true }),
    prFinding({ severity: 'critical', file: 'lib/b.mjs', line: 1, title: 'Odd severity, marked', preExisting: true })
  ]
  const record = prRecord('pr-comment-json', repo.head, surviving, PR_PROVEN)
  const r = run(['review', 'comment', '--review', record, '--target', repo.targetFile, '--json'], { cwd: repo.root })
  assert.equal(r.code, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  assert.equal(out.head, repo.head)
  assert.equal(out.runCode, false)
  assert.ok(out.proof && out.proof.proven === true)
  const byTitle = Object.fromEntries(out.findings.map(f => [f.title, f]))
  for (const f of out.findings) for (const key of ['id', 'key', 'severity', 'weight', 'file', 'line', 'title']) assert.ok(key in f, `${f.title} lacks ${key}`)
  assert.deepEqual(
    Object.fromEntries(Object.entries(byTitle).map(([title, f]) => [title, [f.severity, f.weight]])),
    {
      'Changed-line blocker': ['blocker', 'Important'],
      'Unchanged line, marked': ['warning', 'Pre-existing'],
      'Changed line, marked': ['warning', 'Important'],
      'Untouched file, marked': ['warning', 'Pre-existing'],
      'Untouched file, unmarked': ['warning', 'Important'],
      'A marked nit': ['suggestion', 'Nit'],
      'Odd severity, marked': ['critical', 'Important']
    }
  )
  assert.deepEqual(out.preExistingRefused.map(x => x.id), [byTitle['Changed line, marked'].id], 'only the mark on a changed line is refused')
  assert.match(r.stderr, /1 pre-existing mark/i, 'standard error says one mark was refused')
})

test('pr review comment: a record of another head exits 1, names both commits and writes no file', () => {
  const repo = prRepo('pr-comment-head')
  const other = 'c'.repeat(40)
  const record = prRecord('pr-comment-head', other, [prFinding()], PR_PROVEN)
  const out = join(dir, 'pr-comment-head', 'comment.md')
  const r = run(['review', 'comment', '--review', record, '--target', repo.targetFile, '--out', out], { cwd: repo.root })
  assert.equal(r.code, 1)
  assert.equal(r.stdout, '')
  assert.ok(r.stderr.includes(other) && r.stderr.includes(repo.head), r.stderr)
  assert.ok(!existsSync(out), 'no comment file')
})

test('pr review comment: a target whose base commit git cannot find still prints the comment, with PRE-EXISTING NOT CHECKED: on standard error and no Pre-existing row', () => {
  const repo = prRepo('pr-comment-nobase')
  const lost = { ...repo.target, base: { ref: 'main', sha: 'f'.repeat(40) } }
  const targetFile = file('pr-comment-nobase-target.json', lost)
  const record = prRecord('pr-comment-nobase', repo.head, [prFinding({ preExisting: true })], PR_PROVEN)
  const r = run(['review', 'comment', '--review', record, '--target', targetFile], { cwd: repo.root })
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stderr, /PRE-EXISTING NOT CHECKED:/)
  assert.ok(r.stdout.includes('Old unguarded read'), 'the comment is still printed')
  assert.ok(!r.stdout.includes('Pre-existing'), 'nothing reads Pre-existing when the diff could not be read')
})

/** The weight `review comment --json` gives each finding, by title. */
const prWeights = r => {
  assert.equal(r.code, 0, r.stderr)
  return Object.fromEntries(JSON.parse(r.stdout).findings.map(f => [f.title, f.weight]))
}

test("pr review comment: the person's diff configuration cannot confirm a mark on a changed line (PR #46 review, M1)", () => {
  const repo = prRepo('pr-comment-config')
  const surviving = [
    prFinding({ severity: 'blocker', file: 'lib/a.mjs', line: 2, title: 'Changed-line blocker, marked', preExisting: true }),
    prFinding({ severity: 'warning', file: 'lib/b.mjs', line: 1, title: 'Untouched file, marked', preExisting: true })
  ]
  const record = prRecord('pr-comment-config', repo.head, surviving, PR_PROVEN)
  const comment = () => run(['review', 'comment', '--review', record, '--target', repo.targetFile, '--json'], { cwd: repo.root })
  const expected = { 'Changed-line blocker, marked': 'Important', 'Untouched file, marked': 'Pre-existing' }
  assert.deepEqual(prWeights(comment()), expected, 'default configuration')
  for (const [key, value] of [['diff.srcPrefix', 'old/'], ['diff.dstPrefix', 'new/'], ['diff.noprefix', 'true'], ['diff.mnemonicPrefix', 'true'], ['diff.relative', 'true']]) {
    gitAt(repo.root, 'config', key, value)
    assert.deepEqual(prWeights(comment()), expected, `with ${key}=${value}`)
  }
  const external = join(dir, 'pr-comment-config', 'ext-diff.sh')
  writeFileSync(external, '#!/bin/sh\nexit 0\n', { mode: 0o755 })
  gitAt(repo.root, 'config', 'diff.external', external)
  assert.deepEqual(prWeights(comment()), expected, 'with diff.external set to a driver that prints nothing')
})

test("pr review comment: a finding named by the worktree's absolute path is placed in the repository, and the comment publishes no machine path (PR #46 review, M2)", () => {
  const repo = prRepo('pr-comment-abs')
  const surviving = [
    prFinding({ severity: 'blocker', file: `${repo.worktree}/lib/a.mjs`, line: 2, title: 'Absolute, changed line, marked', preExisting: true }),
    prFinding({ severity: 'warning', file: 'lib//a.mjs', line: 2, title: 'Doubled slash, changed line, marked', preExisting: true }),
    prFinding({ severity: 'warning', file: 'lib/b.mjs', line: 9, title: 'Past the end, marked', preExisting: true }),
    prFinding({ severity: 'warning', file: 'lib/nowhere.mjs', line: 1, title: 'No such file, marked', preExisting: true }),
    prFinding({ severity: 'warning', file: 'lib/b.mjs', line: 1, title: `Reads ${repo.worktree}/lib/b.mjs`, description: `See ${realpathSync(repo.root)}/lib/a.mjs.` })
  ]
  const record = prRecord('pr-comment-abs', repo.head, surviving, PR_PROVEN)
  const weights = prWeights(run(['review', 'comment', '--review', record, '--target', repo.targetFile, '--json'], { cwd: repo.root }))
  for (const title of ['Absolute, changed line, marked', 'Doubled slash, changed line, marked', 'Past the end, marked', 'No such file, marked']) {
    assert.equal(weights[title], 'Important', title)
  }
  const text = run(['review', 'comment', '--review', record, '--target', repo.targetFile], { cwd: repo.root })
  assert.equal(text.code, 0, text.stderr)
  assert.ok(!text.stdout.includes(realpathSync(repo.root)), text.stdout)
  assert.ok(!text.stdout.includes(repo.root), text.stdout)
  assert.ok(text.stdout.includes('lib/a.mjs:2'), text.stdout)
})

test('pr review comment: an unproven record says REVIEW NOT PROVEN, and a target that allowed code says so', () => {
  const repo = prRepo('pr-comment-unproven', { runCode: true })
  const unproven = { ...PR_PROVEN, proven: false, unread: [{ dimension: 'regression', entries: [{ input: 'a build', reason: 'needed a run' }] }] }
  const record = prRecord('pr-comment-unproven', repo.head, [prFinding()], unproven)
  const r = run(['review', 'comment', '--review', record, '--target', repo.targetFile], { cwd: repo.root })
  assert.equal(r.code, 0, r.stderr)
  assert.match(r.stdout, /^REVIEW NOT PROVEN:/m)
  assert.ok(r.stdout.includes("Reviewers were allowed to run a single test file and the repository's own CLI."), r.stdout)
})

test('pr review comment: a record that is not an adjudicated review, and a missing --review or --target, exit 1 with nothing on standard output', () => {
  const repo = prRepo('pr-comment-refuse')
  const raw = file('pr-comment-refuse-raw.json', { findings: [prFinding()] })
  const notReview = run(['review', 'comment', '--review', raw, '--target', repo.targetFile], { cwd: repo.root })
  assert.equal(notReview.code, 1)
  assert.equal(notReview.stdout, '')
  const record = prRecord('pr-comment-refuse', repo.head, [prFinding()], PR_PROVEN)
  const noTarget = run(['review', 'comment', '--review', record], { cwd: repo.root })
  assert.equal(noTarget.code, 1)
  assert.equal(noTarget.stdout, '')
  assert.match(noTarget.stderr, /--target/)
  const noReview = run(['review', 'comment', '--target', repo.targetFile], { cwd: repo.root })
  assert.equal(noReview.code, 1)
  assert.equal(noReview.stdout, '')
  assert.match(noReview.stderr, /--review/)
})

test('pr review comment: the usage text names review comment and --target', () => {
  const help = run(['--help']).stdout
  assert.match(help, /review comment\b/)
  assert.match(usageSection('review:'), /review comment\b|--target\b/)
})

// --- journeys: where a dangling cite stops a change (change
// `check-journeys-against-living-requirements`, design §8) ---------------------

/** A repo with a living journey citing orders › Place an order, and a change that removes it. */
function journeyCiteRepo(prefix, { removeCited = true } = {}) {
  const root = mkdtempSync(join(tmpdir(), prefix))
  const put = (path, body) => {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), body)
  }
  const req = h => `### Requirement: ${h}\nThe system SHALL hold it.\n\n#### Scenario: One\n- **WHEN** x\n- **THEN** y\n`
  put(
    'openspec/specs/journeys/spec.md',
    '### Requirement: Journey — a person orders\nA person SHALL order.\n\n#### Scenario: Main flow\n- **GIVEN** a person\n- **WHEN** the person takes these steps in order\n  1. Places an order.\n     - **Cites:** orders › Place an order\n- **THEN** done\n'
  )
  put('openspec/specs/orders/spec.md', req('Place an order') + '\n' + req('Cancel an order'))
  put('openspec/changes/drop-order/proposal.md', '# Drop order\n\nwhy\n')
  put('openspec/changes/drop-order/design.md', '# Design\nhow\n')
  put('openspec/changes/drop-order/tasks.md', '- [ ] 1.1 do it\n')
  put(
    'openspec/changes/drop-order/specs/orders/spec.md',
    `## REMOVED Requirements\n### Requirement: ${removeCited ? 'Place an order' : 'Cancel an order'}\n**Reason**: gone\n`
  )
  return root
}

test('validate exits 1 with a journey cite orphaned entry when a change removes a cited requirement', () => {
  const root = journeyCiteRepo('sf-cli-journey-validate-')
  try {
    const text = run(['validate', 'drop-order', '--root', root])
    assert.equal(text.code, 1)
    assert.match(text.stdout + text.stderr, /journey cite orphaned: /)

    const out = runJson(['validate', 'drop-order', '--root', root], 1)
    assert.equal(out.ready, false)
    assert.ok(out.problems.some(p => p.startsWith('journey cite orphaned:')), JSON.stringify(out.problems))
    assert.equal(out.journeys.checked, true)
    assert.equal(out.journeys.present, true)
    assert.ok(Array.isArray(out.journeys.lines))
    assert.ok(out.journeys.rows.some(r => r.status === 'orphaned'))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('validate stays ready when the change removes a requirement no journey cites', () => {
  const root = journeyCiteRepo('sf-cli-journey-clean-', { removeCited: false })
  try {
    const out = runJson(['validate', 'drop-order', '--root', root], 0)
    assert.equal(out.ready, true)
    assert.equal(out.journeys.checked, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('drift exits 0 and prints the JOURNEYS section for a fixture with a broken cite', () => {
  const root = journeyCiteRepo('sf-cli-journey-drift-')
  try {
    // Make the cite broken in the living specs: no living spec holds it.
    writeFileSync(
      join(root, 'openspec', 'specs', 'orders', 'spec.md'),
      '### Requirement: Cancel an order\nThe system SHALL hold it.\n\n#### Scenario: One\n- **WHEN** x\n- **THEN** y\n'
    )
    const r = run(['drift', '--root', root])
    assert.equal(r.code, 0, 'drift must never block, also with a broken journey cite')
    assert.match(r.stdout, /JOURNEYS — 1 cite\(s\) the living specs do not hold/)
    assert.match(r.stdout, /JOURNEY BROKEN: /)

    const out = runJson(['drift', '--root', root], 0)
    assert.equal(out.journeys.rows[0].status, 'broken')
    assert.equal(out.hasFindings, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})
