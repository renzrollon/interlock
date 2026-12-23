// The proof a solo test-first lane makes of its own leading tests, piece by piece:
// the line it is handed, what `verify exec --file` runs for it, and what a run is
// told when the lane did something else. The whole path, through the run program, is
// in run.test.mjs ("the solo lane proves its own leading tests").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { judgeRedProof, planRedProof, proofCompareBanners, redProofBanners } from '../../lib/run-red-proof.mjs'
import { execTarget, soloProofLine } from '../../lib/run-solo-proof.mjs'

const CLI = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'interlock')
// Plain `node`: `node --test` reads `[id]` in a path as a glob, and exits 0 having run nothing.
const PROFILE = { version: 1, unit: { command: 'node --test', cwd: 'web', single_file: 'node <path>' } }
const RECORD = '.claude/ship/red-proof-exec.jsonl'

/** A tree holding `paths`, with the profile where the CLI looks for it. */
function tree(paths, profile = PROFILE) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'interlock-solo-')))
  for (const [path, body] of [...paths.map(p => [p, "throw new Error('not yet')\n"]), ['.claude/testing/profile.json', typeof profile === 'string' ? profile : JSON.stringify(profile)]]) {
    mkdirSync(dirname(join(root, path)), { recursive: true })
    writeFileSync(join(root, path), body)
  }
  return root
}
const within = (root, fn) => {
  try {
    return fn(root)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
}
const exec = (root, args) => {
  const env = { ...process.env }
  delete env.NODE_TEST_CONTEXT
  return spawnSync(process.execPath, [CLI, 'verify', 'exec', '--kind', 'unit', ...args], { cwd: root, encoding: 'utf8', env })
}
const recorded = root => readFileSync(join(root, RECORD), 'utf8').trim().split('\n').map(l => JSON.parse(l))

// --- the line -------------------------------------------------------------------

const STATE = { mode: 'solo', redWave: 1 }
const LANE = [{ id: '1.1', group: 1 }, { id: '2.1', group: 2 }]

test('the line goes only to a solo lane that holds a task of the failing-test section', () => {
  const line = soloProofLine(STATE, PROFILE, '/repo', LANE)
  assert.equal(line, `interlock verify exec --kind unit --record /repo/${RECORD} --file '<path>'`)
  assert.equal(soloProofLine(STATE, PROFILE, '/repo', [LANE[1]]), null, 'its section was finished before this run')
  assert.equal(soloProofLine(STATE, PROFILE, '/repo', undefined), null)
  assert.equal(soloProofLine({ ...STATE, mode: 'waves' }, PROFILE, '/repo', LANE), null, 'another agent proves a wave')
  assert.equal(soloProofLine({ mode: 'solo' }, PROFILE, '/repo', LANE), null, 'not a test-first run')
  assert.equal(soloProofLine(STATE, { unit: { command: 'node --test' } }, '/repo', LANE), null, 'no form to fill')
})

// --- what `verify exec --file` runs ---------------------------------------------

test('verify exec --file runs the command the judge looks for, from either spelling of the path', () => {
  for (const path of ['web/app/[id]/page.test.mjs', "web/it's new.test.mjs", 'web/-lead.test.mjs']) {
    within(tree([path]), root => {
      const { commands, cwd } = planRedProof([path], { profile: PROFILE, root })
      for (const given of [path, `./${path}`, join(root, path)]) {
        const ran = exec(root, ['--record', RECORD, '--file', given])
        assert.equal(ran.status, 1, `${given}: ${ran.stderr}`)
      }
      assert.equal(cwd, 'web')
      assert.deepEqual(new Set(recorded(root).map(l => l.command)), new Set([commands[0].command]), path)
      const record = judgeRedProof({ ...planRedProof([path], { profile: PROFILE, root }), solo: true }, { lines: recorded(root), reason: null }, [])
      assert.deepEqual(record.files.map(f => f.outcome), ['red'])
    })
  }
})

test('verify exec --file refuses what it cannot run, with the cause, and runs nothing', () => {
  within(tree(['web/a.test.mjs', 'tools/b.test.mjs', 'web/a.mjs']), root => {
    const refused = [
      [['--file', 'web/a.test.mjs', '--command', 'node --test'], /--file takes its command/],
      [['--file', 'web/a.test.mjs', '--cwd', 'web'], /--file takes its command and directory/],
      [[], /--command is required/],
      [['--file'], /--file needs a path/],
      [['--file', 'web/gone.test.mjs'], /web\/gone\.test\.mjs.*not in the tree/],
      [['--file', 'a.test.mjs'], /from the repository root/],
      [['--file', 'tools/b.test.mjs'], /outside the unit working directory \(web\)/],
      [['--file', 'web/a.mjs'], /not a test file/],
      [['--file', join(root, '..', 'x.test.mjs')], /outside the repository/]
    ]
    for (const [args, cause] of refused) {
      const ran = exec(root, ['--record', RECORD, ...args])
      assert.equal(ran.status, 1, args.join(' '))
      assert.match(ran.stderr, cause, args.join(' '))
    }
    assert.throws(() => recorded(root), /ENOENT/, 'nothing ran, so nothing was measured')
  })
})

test('verify exec --file names a profile it cannot use, and never quotes one that does not parse', () => {
  const target = (profile, flags = {}) => within(tree(['a.test.mjs'], profile), root => execTarget({ kind: 'unit', file: 'a.test.mjs', ...flags }, { root, profilePath: join(root, '.claude/testing/profile.json') }))
  assert.match(target({ unit: { command: 'node --test' } }).error, /unit\.single_file/)
  const broken = target('{ "unit": { "env": { "TOKEN": "hunter2" oops } }').error
  assert.match(broken, /profile\.json/)
  assert.doesNotMatch(broken, /hunter2/)
  assert.match(execTarget({ kind: 'unit', file: 'a.test.mjs' }, { root: '/repo', profilePath: null }).error, /no test profile/)
  assert.match(target({ unit: { single_file: 'node --test <path>' } }, { kind: 'e2e' }).error, /--kind unit/)
})

test('verify exec --command is what it was: the command and the directory as given', () => {
  assert.deepEqual(execTarget({ kind: 'lint', command: ' npm run lint ', cwd: 'pkg' }, { root: '/r', profilePath: null }), { command: ' npm run lint ', cwd: 'pkg' })
  assert.equal(execTarget({ kind: 'lint', command: 'x', cwd: ' ' }, { root: '/r', profilePath: null }).cwd, undefined)
  assert.match(execTarget({ kind: 'lint', command: ' ' }, { root: '/r', profilePath: null }).error, /--command is required/)
})

// --- which run of a file decides ------------------------------------------------

const PLAN = { commands: [{ path: 'a.test.mjs', command: 'run a' }], leftOut: [], skipped: null, plannedAt: '2026-01-01T00:00:00.000Z', cwd: '.', wave: 1 }
const lines = (...codes) => ({ lines: codes.map((exitCode, i) => ({ kind: 'unit', command: 'run a', exitCode, at: `2026-01-01T00:0${i + 1}:00.000Z` })), reason: null })
const outcome = (plan, ...codes) => judgeRedProof(plan, lines(...codes), []).files[0].outcome

test('a solo lane\'s file is shown red by any failing run of it, and a wave\'s by its first run alone', () => {
  const solo = { ...PLAN, solo: true }
  assert.deepEqual([[1], [0, 1], [0, 1, 0], [127, 1]].map(codes => outcome(solo, ...codes)), ['red', 'red', 'red', 'red'])
  assert.deepEqual([outcome(solo, 0), outcome(solo, 0, 0), outcome(solo, 127)], ['passes', 'passes', 'couldNotRun'])
  assert.deepEqual([outcome(PLAN, 0, 1), outcome(PLAN, 1, 0)], ['passes', 'red'], 'one agent runs a wave\'s file one time')
  const early = judgeRedProof({ ...solo, plannedAt: '2026-01-01T00:01:30.000Z' }, lines(1, 0), [])
  assert.equal(early.files[0].outcome, 'passes', 'a red line of an earlier run shows nothing')
})

test('the banners of a solo proof name the lane, and claim only what was measured', () => {
  const solo = judgeRedProof({ ...PLAN, solo: true }, lines(0), [])
  const [pass] = redProofBanners(solo)
  assert.match(pass, /^LEADING TESTS ALREADY PASS: the solo lane: a\.test\.mjs/)
  assert.doesNotMatch(pass, /before any implementation/)
  assert.match(redProofBanners(judgeRedProof(PLAN, lines(0), []))[0], /wave 1: .*before any implementation existed/, 'a wave saw it')
  const skipped = judgeRedProof({ ...PLAN, solo: true, skipped: 'no form' }, lines(), [])
  assert.match(redProofBanners(skipped)[0], /^RED PROOF SKIPPED: the solo lane: no form/)
})

test('a solo run with no leading task left says an earlier run finished them, not that nothing was measured', () => {
  const state = tasks => ({ redWave: 1, mode: 'solo', waves: [{ group: 1, kind: 'impl', batches: [[tasks]] }] })
  const cause = tasks => proofCompareBanners('/repo', state(tasks), { status: 'green' })[0]
  assert.match(cause([LANE[1]]), /RED PROOF SKIPPED:.*earlier run/)
  assert.match(cause(LANE), /no run of a test file was measured/)
})
