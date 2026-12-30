// Capturing an eval-case skeleton from a recorded trajectory.
//
// The two things worth holding here are the refusals and the quoting. A capture
// that emitted a skeleton for a run nobody can replay would produce a citation
// that fails the moment someone follows it, and a capture that invented a
// grader pattern would produce a regression case for a failure that never
// happened — both of which are worse than no capture at all, because both look
// like evidence.

import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, readFileSync, symlinkSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { RUN_LOG_SCHEMA, appendRunLogEvent, runLogPath } from '../../lib/run-log.mjs'
import {
  buildSkeleton,
  captureCase,
  formatCapture,
  CASE_SCHEMA_VERSION,
  CONFIRM_MARKER,
  PLACEHOLDER,
  EVAL_SUITE_DIR
} from '../../lib/evals-capture.mjs'

let tmp

beforeEach(() => {
  tmp = mkdtempSync(join(tmpdir(), 'interlock-capture-'))
})

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true })
})

const RUN_ID = 'run-capture-1'

/** A reconstructable run: contiguous seq, a start, a close, an exit per invocation. */
function recordRun(root, over = {}) {
  const ev = e => appendRunLogEvent(root, { runId: RUN_ID, change: 'add-widget', ...e })
  ev({ type: 'run-start', mode: 'checkpoint' })
  ev({ type: 'wave-action', action: 'run-batch', wave: '1', source: 'next' })
  ev({ type: 'cli-exit', command: 'interlock wave-state next', exitCode: 0 })
  ev({ type: 'agent-spawn', label: 'impl 1.1', kind: 'implementer', taskId: '1.1' })
  if (over.receipt) ev({ type: 'run-receipt', ...over.receipt })
  if (over.halt) ev({ type: 'run-halt', reason: over.halt })
  else ev({ type: 'run-complete', leftoverTaskIds: [] })
}

// The structural gate's own readers, in miniature — the assertions
// test/evals.test.mjs makes over every case in the suite, applied to a skeleton
// before it is anywhere near the suite. A skeleton that failed them would fail
// the moment someone moved it in unchanged.
const topLevel = (text, key) => (new RegExp(`^${key}:\\s*(.+)$`, 'm').exec(text) || [])[1]
const graderType = text => {
  const m = /^---\n([\s\S]*?)\n---/.exec(text)
  return (/^type:\s*(\S+)/m.exec(m ? m[1] : text) || [])[1]
}

// --- refusals ---------------------------------------------------------------

test('an unknown run identifier is refused, never invented', () => {
  const result = buildSkeleton(tmp, { runId: 'run-that-never-ran' })
  assert.equal(result.ok, false)
  assert.match(result.reason, /not reconstructable/)
  assert.ok(
    result.problems.some(p => /no trajectory file found/.test(p)),
    'the refusal reports the check\'s own problems'
  )
  assert.deepEqual(result.files, [])
})

test('an incomplete trajectory is refused with the reconstructability problems verbatim', () => {
  // A run with a start and no close: exactly what `run-log check` calls
  // incomplete, and capture defers to it rather than deciding for itself.
  appendRunLogEvent(tmp, { runId: RUN_ID, type: 'run-start', mode: 'checkpoint' })
  const result = buildSkeleton(tmp, { runId: RUN_ID })

  assert.equal(result.ok, false)
  assert.ok(result.problems.some(p => /missing a run-halt or run-complete/.test(p)))
})

test('a run whose trajectory has a sequence gap is refused for that reason', () => {
  recordRun(tmp)
  // Tear one line out. The gap is what the published check reports; capture
  // reports the same words rather than a private paraphrase of them.
  const path = runLogPath(tmp, RUN_ID)
  const kept = readFileSync(path, 'utf8').split('\n').filter(Boolean)
  writeFileSync(path, [kept[0], ...kept.slice(2)].join('\n') + '\n')

  const result = buildSkeleton(tmp, { runId: RUN_ID })
  assert.equal(result.ok, false)
  assert.ok(result.problems.some(p => /sequence gap/.test(p)))
})

test('no run identifier is refused rather than guessed at', () => {
  const result = buildSkeleton(tmp, {})
  assert.equal(result.ok, false)
  assert.match(result.reason, /no run identifier/)
})

// --- provenance -------------------------------------------------------------

test('a reconstructable run yields a skeleton citing its trajectory and event range', () => {
  recordRun(tmp)
  const result = buildSkeleton(tmp, { runId: RUN_ID })

  assert.equal(result.ok, true)
  assert.match(result.provenance, new RegExp(`${RUN_ID}\\.jsonl`))
  assert.match(result.provenance, /events 1-5/)
  assert.match(result.provenance, /the whole run/)
})

test('a task identifier narrows the cited event range', () => {
  recordRun(tmp)
  const result = buildSkeleton(tmp, { runId: RUN_ID, taskId: '1.1' })

  assert.equal(result.ok, true)
  assert.match(result.provenance, /events 4-4/, 'the one event carrying that task id')
  assert.match(result.provenance, /task 1\.1/)
})

test('a task identifier the run never recorded widens out loud rather than silently', () => {
  recordRun(tmp)
  const result = buildSkeleton(tmp, { runId: RUN_ID, taskId: '9.9' })

  assert.equal(result.ok, true)
  assert.match(result.provenance, /the whole run/)
  assert.ok(result.notes.some(n => /no event in this trajectory carries taskId "9\.9"/.test(n)))
})

// --- the grader -------------------------------------------------------------

test('an out-of-set value recorded by the run becomes the grader pattern', () => {
  recordRun(tmp, { receipt: { planStatus: 'reused-probably', waves: [] } })
  const result = buildSkeleton(tmp, { runId: RUN_ID })

  assert.equal(result.ok, true)
  assert.equal(result.quoted.value, 'reused-probably')
  assert.equal(result.quoted.source, 'run-receipt.planStatus')

  const grader = result.files.find(f => f.path.endsWith('observed-value.md')).contents
  assert.match(grader, /pattern: 'reused-probably'/)
  assert.match(grader, new RegExp(`${CONFIRM_MARKER} BEFORE USE`))
  assert.doesNotMatch(grader, new RegExp(PLACEHOLDER))
})

test('a value the run named while halting becomes the grader pattern, quoted', () => {
  recordRun(tmp, { halt: 'record-batch refused: status "done" is not one of ok, blocked, partial' })
  const result = buildSkeleton(tmp, { runId: RUN_ID })

  assert.equal(result.quoted.value, 'done')
  assert.equal(result.quoted.source, 'run-halt.reason')
  const grader = result.files.find(f => f.path.endsWith('observed-value.md')).contents
  assert.match(grader, /pattern: 'done'/)
})

test('no quotable value yields a marked placeholder and says so, never an invented pattern', () => {
  recordRun(tmp)
  const result = buildSkeleton(tmp, { runId: RUN_ID })

  assert.equal(result.quoted, null)
  const grader = result.files.find(f => f.path.endsWith('observed-value.md')).contents
  assert.match(grader, new RegExp(`pattern: '${PLACEHOLDER}'`))
  assert.match(grader, /Capture does not invent a pattern/)
  assert.ok(result.notes.some(n => /no out-of-set or fabricated value could be quoted/.test(n)))
})

test('a quoted value is escaped so it matches itself and nothing else', () => {
  recordRun(tmp, { halt: 'the agent cited "lib/nowhere.ts:1" which does not exist' })
  const result = buildSkeleton(tmp, { runId: RUN_ID })
  const grader = result.files.find(f => f.path.endsWith('observed-value.md')).contents
  assert.match(grader, /pattern: 'lib\/nowhere\\\.ts:1'/, 'the dot is escaped, not left as any-char')
})

test('a captured skeleton never emits a judged grader and never carries the per-PR tag', () => {
  recordRun(tmp, { halt: 'status "done" is not in the enum' })
  const result = buildSkeleton(tmp, { runId: RUN_ID })
  const caseYaml = result.files.find(f => f.path === 'case.yaml').contents
  const grader = result.files.find(f => f.path.endsWith('observed-value.md')).contents

  assert.equal(graderType(grader), 'regex')
  assert.doesNotMatch(grader, /^type:\s*(llm|baseline)/m)
  assert.match(caseYaml, /^tags: \[\]$/m, 'no smoke tag: an unconfirmed pattern must not run on every PR')
})

// --- the prompt -------------------------------------------------------------

test('an absent prompt is a stated placeholder, and the output says none was recorded', () => {
  recordRun(tmp)
  const result = buildSkeleton(tmp, { runId: RUN_ID })
  const caseYaml = result.files.find(f => f.path === 'case.yaml').contents

  assert.equal(result.promptRecorded, false)
  assert.match(caseYaml, new RegExp(`${CONFIRM_MARKER}: no prompt was recorded`))
  assert.match(caseYaml, /Do not paraphrase it and do not reconstruct it/)
  assert.ok(result.notes.some(n => /no prompt was recorded/.test(n)))
})

test('a recorded prompt snapshot is carried through verbatim', () => {
  recordRun(tmp)
  // A host that did record one. Written straight to the trajectory, because the
  // writer's whitelist is what keeps such a field out of the events it writes.
  // Tagged with this CLI's schema: a line under any other tag belongs to another
  // release and is skipped by name, never read as an event.
  const path = runLogPath(tmp, RUN_ID)
  writeFileSync(
    path,
    readFileSync(path, 'utf8') +
      JSON.stringify({ schema: RUN_LOG_SCHEMA, ts: '2026-01-01T00:00:00.000Z', runId: RUN_ID, seq: 6, type: 'agent-spawn', prompt: 'Implement exactly one task.' }) +
      '\n'
  )

  const result = buildSkeleton(tmp, { runId: RUN_ID })
  assert.equal(result.promptRecorded, true)
  const caseYaml = result.files.find(f => f.path === 'case.yaml').contents
  assert.match(caseYaml, /Implement exactly one task\./)
})

// --- the structural gate ----------------------------------------------------

test('the emitted skeleton satisfies the gate the case suite is held to', () => {
  recordRun(tmp, { halt: 'status "done" is not in the enum' })
  const result = buildSkeleton(tmp, { runId: RUN_ID })
  const caseYaml = result.files.find(f => f.path === 'case.yaml').contents
  const grader = result.files.find(f => f.path.endsWith('observed-value.md')).contents

  assert.equal(topLevel(caseYaml, 'schema_version'), `'${CASE_SCHEMA_VERSION}'`, 'the version is pinned')
  const provenance = topLevel(caseYaml, 'provenance')
  assert.ok(provenance && provenance.length > 2, 'the provenance line is non-empty')
  assert.ok(['regex', 'tool_order', 'tool_used', 'file_exists'].includes(graderType(grader)))
  assert.ok(result.files.some(f => f.path.startsWith('graders')), 'a graders/ directory is emitted')
})

// --- writing ----------------------------------------------------------------

test('the skeleton lands in the caller\'s directory and nothing under evals/ is touched', () => {
  recordRun(tmp)
  mkdirSync(join(tmp, EVAL_SUITE_DIR), { recursive: true })
  const before = readdirSync(join(tmp, EVAL_SUITE_DIR))

  const result = captureCase(tmp, { runId: RUN_ID, outDir: 'drafts/case-1' })
  assert.equal(result.ok, true)
  assert.ok(existsSync(join(tmp, 'drafts', 'case-1', 'case.yaml')))
  assert.ok(existsSync(join(tmp, 'drafts', 'case-1', 'graders', 'observed-value.md')))
  assert.deepEqual(readdirSync(join(tmp, EVAL_SUITE_DIR)), before, 'the suite is untouched')
})

test('an output directory inside the suite is refused and nothing is written', () => {
  recordRun(tmp)
  for (const dir of [EVAL_SUITE_DIR, `${EVAL_SUITE_DIR}/new-case`, `./evals/deep/nested`]) {
    const result = captureCase(tmp, { runId: RUN_ID, outDir: dir })
    assert.equal(result.ok, false, `${dir} must be refused`)
    assert.match(result.reason, /never writes into the suite/)
    assert.deepEqual(result.written, [])
  }
  assert.equal(existsSync(join(tmp, EVAL_SUITE_DIR)), false, 'not even the directory is created')
})

test('an occupied output directory is refused rather than overwritten', () => {
  recordRun(tmp)
  mkdirSync(join(tmp, 'drafts', 'case-1'), { recursive: true })
  writeFileSync(join(tmp, 'drafts', 'case-1', 'case.yaml'), 'name: mine\n')

  const result = captureCase(tmp, { runId: RUN_ID, outDir: 'drafts/case-1' })
  assert.equal(result.ok, false)
  assert.match(result.reason, /already holds a case/)
  assert.equal(readFileSync(join(tmp, 'drafts', 'case-1', 'case.yaml'), 'utf8'), 'name: mine\n')
})

test('a refused run writes nothing at all, not even an empty directory', () => {
  const result = captureCase(tmp, { runId: 'run-that-never-ran', outDir: 'drafts/case-1' })
  assert.equal(result.ok, false)
  assert.equal(existsSync(join(tmp, 'drafts')), false)
})

test('the rendering names the refusal reason, and the draft its markers', () => {
  const refused = formatCapture(captureCase(tmp, { runId: 'missing', outDir: 'drafts/x' }))
  assert.match(refused, /CAPTURE REFUSED/)
  assert.match(refused, /no trajectory file found/)

  recordRun(tmp)
  const done = formatCapture(captureCase(tmp, { runId: RUN_ID, outDir: 'drafts/y' }))
  assert.match(done, /CAPTURED DRAFT/)
  assert.match(done, /provenance:/)
  assert.match(done, /This is a draft, not a case/)
})

// --- the reviewer-replay draft (build-eval-cases-from-what-already-shipped 1.6) ----------
//
// `interlock evals capture --review <findings> --base <commit> --head <commit> --out <dir>` runs
// as a process in a scratch repository. Task 2.5 turns these green. The shapes pinned here:
//
//   <out>/case.yaml          shaped as evals/review-recall-pr28/case.yaml; its text names the
//                            findings file, both full ids, and the read, kept and dropped counts
//                            with the count for each reason
//   <out>/scaffold.sh        fetches both full ids, checks out the head, leaves the remote as the
//                            capture placeholder
//   <out>/graders/<nn>-<slug>.md   one per kept finding, `nn` two digits from 01, a regex grader
//   <out>/probes/<nn>-<slug>.json  one per grader: { grader, match, reject: [string] }
//   probeProblems(dir) -> string[]  from lib/evals-capture.mjs; one problem per probe text a pattern
//                            gets wrong. A problem names the grader's file name; one for a `match`
//                            the pattern misses says `misses`; one for a `reject` it accepts says
//                            `only names the file` for the file-only reply, and carries the other
//                            finding's title for another finding's text.

const REPO_ROOT = join(fileURLToPath(import.meta.url), '..', '..', '..')
const CLI = join(REPO_ROOT, 'cli', 'interlock')
const SEEDED_CASE = join(REPO_ROOT, 'evals', 'review-recall-pr28', 'case.yaml')

const SCRATCH_GIT = {
  ...process.env,
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'Test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'Test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}
delete SCRATCH_GIT.NODE_TEST_CONTEXT

const sgit = (cwd, args) => execFileSync('git', args, { cwd, env: SCRATCH_GIT, encoding: 'utf8' }).trim()

/** A scratch repository: a base commit and a head commit that changes two files and leaves one alone. */
function reviewRepo(dir) {
  mkdirSync(join(dir, 'lib'), { recursive: true })
  sgit(dir, ['init', '-q', '-b', 'main'])
  writeFileSync(join(dir, 'lib/run.mjs'), 'export const run = 1\n')
  writeFileSync(join(dir, 'lib/other.mjs'), 'export const other = 1\n')
  writeFileSync(join(dir, 'lib/untouched.mjs'), 'export const untouched = 1\n')
  sgit(dir, ['add', '-A'])
  sgit(dir, ['commit', '-qm', 'chore: base'])
  const base = sgit(dir, ['rev-parse', 'HEAD'])
  writeFileSync(join(dir, 'lib/run.mjs'), 'export const run = 2\n')
  writeFileSync(join(dir, 'lib/other.mjs'), 'export const other = 2\n')
  sgit(dir, ['add', '-A'])
  sgit(dir, ['commit', '-qm', 'feat: change two files'])
  return { base, head: sgit(dir, ['rev-parse', 'HEAD']) }
}

const FINDINGS = [
  { severity: 'blocker', file: 'lib/run.mjs', line: 10, title: 'The drift line is the only thing that ends the run', description: 'A pass that stops early never reaches drift.' },
  { severity: 'warning', file: 'lib/run.mjs', line: 40, title: 'Rows are cut at the card floor', description: 'Truncation drops the reason word.' },
  { severity: 'BLOCKER', file: 'lib/other.mjs', line: 5, title: 'A second reader loads twice', description: 'The loader is called by two readers.' },
  { severity: 'warning', file: 'lib/untouched.mjs', line: 1, title: 'A finding outside the diff', description: 'Not a changed file.' },
  { severity: 'suggestion', file: 'lib/other.mjs', line: 9, title: 'A suggestion only', description: 'Below a warning.' },
  { severity: 'blocker', file: 'lib/run.mjs', line: 10, title: 'The same line again', description: 'A repeat of the first file and line.' }
]

function runReview(cwd, { findings = FINDINGS, base, head, out = 'draft', extra = [], findingsFile = 'findings.json', write = true } = {}) {
  if (write) writeFileSync(join(cwd, findingsFile), JSON.stringify(findings))
  const args = [CLI, 'evals', 'capture', '--review', findingsFile, '--base', base, '--head', head, '--out', out, ...extra]
  const r = spawnSync('node', args, { cwd, env: SCRATCH_GIT, encoding: 'utf8' })
  return { code: r.status, stdout: r.stdout, stderr: r.stderr, text: `${r.stdout}\n${r.stderr}` }
}

const readDraft = dir => {
  const names = sub => (existsSync(join(dir, sub)) ? readdirSync(join(dir, sub)).sort() : [])
  return {
    caseYaml: readFileSync(join(dir, 'case.yaml'), 'utf8'),
    scaffold: readFileSync(join(dir, 'scaffold.sh'), 'utf8'),
    graders: names('graders'),
    probes: names('probes')
  }
}

const patternOf = text => {
  const m = /^pattern:\s*'((?:[^']|'')*)'\s*$/m.exec(text)
  assert.ok(m, `a single-quoted pattern line in:\n${text}`)
  return m[1].replace(/''/g, "'")
}

const setPattern = (file, pattern) => {
  const text = readFileSync(file, 'utf8')
  writeFileSync(file, text.replace(/^pattern:.*$/m, `pattern: '${pattern.replace(/'/g, "''")}'`))
}

test('review capture — writes a case file, a scaffold, and one grader and one probe per kept finding, with its provenance', () => {
  const { base, head } = reviewRepo(tmp)
  const r = runReview(tmp, { base, head })
  assert.equal(r.code, 0, r.text)
  const draft = readDraft(join(tmp, 'draft'))
  assert.equal(draft.graders.length, 3)
  assert.equal(draft.probes.length, 3)
  for (const name of draft.graders) assert.match(name, /^\d{2}-[a-z0-9-]+\.md$/)
  for (const name of draft.probes) assert.match(name, /^\d{2}-[a-z0-9-]+\.json$/)
  assert.deepEqual(
    draft.graders.map(n => n.replace(/\.md$/, '')),
    draft.probes.map(n => n.replace(/\.json$/, ''))
  )
  assert.match(draft.graders[0], /^01-/)
  assert.match(draft.caseYaml, /^provenance:/m)
  const provenance = /^provenance:\s*(.+)$/m.exec(draft.caseYaml)[1]
  assert.ok(provenance.includes('findings.json'), provenance)
  assert.ok(provenance.includes(base) && provenance.includes(head), 'both full ids')
  assert.match(provenance, /read\D{0,12}6/)
  assert.match(provenance, /kept\D{0,12}3/)
  assert.match(provenance, /dropped\D{0,12}3/)
})

test('review capture — the case file holds the seeded case\'s scaffold, tools and bounds, asks for the review by full ids, and has no smoke tag', () => {
  const { base, head } = reviewRepo(tmp)
  assert.equal(runReview(tmp, { base, head }).code, 0)
  const { caseYaml } = readDraft(join(tmp, 'draft'))
  const seeded = readFileSync(SEEDED_CASE, 'utf8')
  for (const key of ['scaffold_script', 'allowed_tools', 'max_turns', 'timeout_seconds']) {
    const want = new RegExp(`^\\s*${key}:.*$`, 'm').exec(seeded)
    assert.ok(want, `the seeded case has ${key}`)
    assert.equal(new RegExp(`^\\s*${key}:.*$`, 'm').exec(caseYaml)?.[0], want[0], key)
  }
  const prompt = /^\s*prompt: \|\n([\s\S]*?)(?=^\s*max_turns:)/m.exec(caseYaml)?.[1] || ''
  assert.ok(prompt.includes('/interlock:review-code'))
  assert.ok(prompt.includes(base) && prompt.includes(head), 'the prompt names both full ids')
  assert.match(prompt, /file/)
  assert.match(prompt, /line/)
  const tags = /^tags:\s*(.*)$/m.exec(caseYaml)?.[1] || ''
  assert.ok(!/smoke/.test(tags), `no smoke tag: ${tags}`)
  assert.match(caseYaml, /^schema_version:\s*['"]?1\.0['"]?$/m)
  assert.match(caseYaml, /exercises:.*skills\/review-code\/SKILL\.md/)
})

test('review capture — the scaffold fetches both commits by full id, checks out the head, and leaves the remote as the placeholder', () => {
  const { base, head } = reviewRepo(tmp)
  assert.equal(runReview(tmp, { base, head }).code, 0)
  const { scaffold } = readDraft(join(tmp, 'draft'))
  assert.match(scaffold, /^#!\/usr\/bin\/env bash/)
  assert.match(scaffold, /set -euo pipefail/)
  assert.ok(scaffold.includes(base) && scaffold.includes(head))
  assert.match(scaffold, /git fetch/)
  assert.match(scaffold, new RegExp(`git checkout[^\\n]*${head}`))
  assert.ok(scaffold.includes(CONFIRM_MARKER), 'the remote is capture\'s placeholder, not a guess')
  assert.ok(!/github\.com|gitlab\.com/.test(scaffold), 'no remote is read or invented')
})

test('review capture — a finding outside the diff, a suggestion and a repeat are each dropped under their reason, and BLOCKER is kept', () => {
  const { base, head } = reviewRepo(tmp)
  assert.equal(runReview(tmp, { base, head }).code, 0)
  const { caseYaml, graders } = readDraft(join(tmp, 'draft'))
  assert.match(caseYaml, /outside the diff\D{0,12}1/)
  assert.match(caseYaml, /below a warning\D{0,12}1/)
  assert.match(caseYaml, /repeat\D{0,12}1/)
  const text = graders.map(n => readFileSync(join(tmp, 'draft', 'graders', n), 'utf8')).join('\n')
  assert.ok(text.includes('A second reader loads twice'), 'the BLOCKER on a changed file is kept')
  assert.ok(!text.includes('A finding outside the diff'))
  assert.ok(!text.includes('A suggestion only'))
  assert.ok(!text.includes('The same line again'))
})

test('review capture — a grader\'s pattern matches its file path and not the path with one character changed, and every grader is unconfirmed and not judged', () => {
  const { base, head } = reviewRepo(tmp)
  assert.equal(runReview(tmp, { base, head }).code, 0)
  const { graders } = readDraft(join(tmp, 'draft'))
  const byFile = {}
  for (const name of graders) {
    const text = readFileSync(join(tmp, 'draft', 'graders', name), 'utf8')
    assert.match(text, /^type:\s*regex\s*$/m, name)
    assert.doesNotMatch(text, /^type:\s*(llm|baseline)/m, name)
    assert.ok(text.includes(CONFIRM_MARKER), `${name} carries capture's unconfirmed mark`)
    const re = new RegExp(patternOf(text))
    const file = /lib\/(?:run|other)\.mjs/.exec(text)[0]
    byFile[name] = file
    assert.ok(re.test(file), `${name}: matches ${file}`)
    assert.ok(!re.test(file.replace('.mjs', 'Xmjs')), `${name}: the dot is escaped`)
    assert.ok(!re.test(file.replace('lib/', 'libX')), `${name}: the slash is not free`)
  }
  const first = readFileSync(join(tmp, 'draft', 'graders', graders[0]), 'utf8')
  for (const token of ['blocker', 'The drift line is the only thing that ends the run', '10']) {
    assert.ok(first.includes(token), `the grader carries ${token}`)
  }
})

const draftOfTwoOnOneFile = () => {
  const { base, head } = reviewRepo(tmp)
  const kept = FINDINGS.filter(f => f.file !== 'lib/untouched.mjs' && f.severity !== 'suggestion').slice(0, 3)
  assert.equal(runReview(tmp, { base, head, findings: kept }).code, 0)
  return join(tmp, 'draft')
}

test('review capture — probeProblems of a drafted pair on one file names, for each grader, the reply that only names the file and the other finding', async () => {
  const { probeProblems } = await import('../../lib/evals-capture.mjs')
  const dir = draftOfTwoOnOneFile()
  const draft = readDraft(dir)
  const problems = probeProblems(dir)
  assert.ok(Array.isArray(problems))
  const [one, two, three] = draft.graders
  const of = name => problems.filter(p => p.includes(name))
  assert.ok(of(one).some(p => /only names the file/.test(p)), `${one}: the file-only reply\n${problems.join('\n')}`)
  assert.ok(of(two).some(p => /only names the file/.test(p)), two)
  assert.ok(of(three).some(p => /only names the file/.test(p)), three)
  assert.ok(of(one).some(p => p.includes('Rows are cut at the card floor')), 'the other finding on the file is named')
  assert.ok(of(two).some(p => p.includes('The drift line is the only thing that ends the run')), 'and the first is named by the second')
  assert.ok(!of(three).some(p => /A second reader|Rows are cut|drift line/.test(p.replace(three, ''))), 'a grader alone on its file has no other finding to confuse')
})

test('review capture — probeProblems returns none once each pattern is the words of its own finding\'s title, and names a pattern that misses its finding', async () => {
  const { probeProblems } = await import('../../lib/evals-capture.mjs')
  const dir = draftOfTwoOnOneFile()
  const { graders } = readDraft(dir)
  const words = ['ends the run', 'cut at the card floor', 'second reader']
  graders.forEach((name, i) => setPattern(join(dir, 'graders', name), words[i]))
  assert.deepEqual(probeProblems(dir), [])
  setPattern(join(dir, 'graders', graders[0]), 'zzz never in any text')
  const problems = probeProblems(dir)
  assert.equal(problems.length, 1, problems.join('\n'))
  assert.ok(problems[0].includes(graders[0]))
  assert.match(problems[0], /misses/)
})

test('review capture — each probe file holds the finding as its match, and a file-only reply and the other findings on the file as its rejects', () => {
  const dir = draftOfTwoOnOneFile()
  const draft = readDraft(dir)
  const probe = name => JSON.parse(readFileSync(join(dir, 'probes', name), 'utf8'))
  const one = probe(draft.probes[0])
  assert.equal(one.grader, draft.graders[0])
  for (const token of ['blocker', 'lib/run.mjs:10', 'The drift line is the only thing that ends the run', 'A pass that stops early']) {
    assert.ok(one.match.includes(token), `match carries ${token}`)
  }
  assert.ok(Array.isArray(one.reject))
  assert.ok(one.reject.some(t => t.includes('lib/run.mjs') && !t.includes('drift line')), 'a reply that names the file and reports no defect')
  assert.ok(one.reject.some(t => t.includes('Rows are cut at the card floor')), 'the other finding on the file')
  const alone = probe(draft.probes[2])
  assert.equal(alone.reject.length, 1, 'a finding alone on its file has the file-only reply alone')
})

test('review capture — the draft, copied into a scratch suite directory, passes the case-file and grader-type checks the suite makes, and its probes are not met', async () => {
  const { probeProblems } = await import('../../lib/evals-capture.mjs')
  const dir = draftOfTwoOnOneFile()
  const suite = join(tmp, 'suite')
  mkdirSync(suite)
  execFileSync('cp', ['-R', dir, join(suite, 'review-replay')])
  const caseDir = join(suite, 'review-replay')
  const caseYaml = readFileSync(join(caseDir, 'case.yaml'), 'utf8')
  assert.ok(topLevel(caseYaml, 'schema_version'), 'schema_version is pinned')
  assert.ok((topLevel(caseYaml, 'provenance') || '').length > 2, 'a provenance citation')
  const scaffold = /^\s*scaffold_script:\s*(\S+)/m.exec(caseYaml)?.[1]
  assert.ok(scaffold && existsSync(join(caseDir, scaffold)), 'the scaffold script it names exists')
  for (const name of readdirSync(join(caseDir, 'graders'))) {
    const type = graderType(readFileSync(join(caseDir, 'graders', name), 'utf8'))
    assert.ok(['regex', 'tool_order', 'tool_used', 'file_exists'].includes(type), `${name}: ${type}`)
  }
  assert.notDeepEqual(probeProblems(caseDir), [], 'an unconfirmed draft cannot join the suite')
})

test('review capture — each refusal exits 1 with its cause and creates no directory', () => {
  const { base, head } = reviewRepo(tmp)
  const absent = '1'.repeat(40)
  const refuse = (label, r, cause, out = 'draft') => {
    assert.equal(r.code, 1, `${label}: ${r.text}`)
    assert.match(r.text, cause, label)
    if (out) assert.equal(existsSync(join(tmp, out)), false, `${label}: no directory`)
  }
  refuse('no such findings file', runReview(tmp, { base, head, findingsFile: 'nope.json', write: false }), /nope\.json|ENOENT|no such file/i)
  refuse('no findings list', runReview(tmp, { base, head, findings: { verdict: 'ok' } }), /no findings list/)
  refuse('a head the repository does not hold', runReview(tmp, { base, head: absent }), new RegExp(absent.slice(0, 12)))
  refuse('a base the repository does not hold', runReview(tmp, { base: absent, head }), new RegExp(absent.slice(0, 12)))
  refuse('nothing kept', runReview(tmp, { base, head, findings: [FINDINGS[3], FINDINGS[4]] }), /no finding is on a changed file/)
  refuse('an output inside the suite', runReview(tmp, { base, head, out: 'evals/draft' }), /inside evals/, 'evals')
  refuse('both sources', runReview(tmp, { base, head, extra: ['--run', 'some-run'] }), /separate drafts/)
})

// PR #68 review, F-d42186f8: `settle answer-cut` writes a record of a review record's shape whose
// claims nobody adjudicated (spec: review/posted-review-answer, "`review proof` and `evals capture
// --review` SHALL name a posted record as one").
test('review capture — a posted review\'s record is refused and creates no directory', () => {
  const { base, head } = reviewRepo(tmp)
  const surviving = [FINDINGS[0], FINDINGS[1]]
  const posted = runReview(tmp, { base, head, findings: { source: 'posted', head, surviving, unsorted: [] } })
  assert.equal(posted.code, 1, posted.text)
  assert.match(posted.text, /posted review's record/)
  assert.match(posted.text, /nobody adjudicated/)
  assert.equal(existsSync(join(tmp, 'draft')), false, 'no directory')
  // The marker is what refuses: the same list in an adjudicated record is drafted.
  const adjudicated = runReview(tmp, { base, head, findings: { head, surviving } })
  assert.equal(adjudicated.code, 0, adjudicated.text)
  assert.equal(readDraft(join(tmp, 'draft')).graders.length, 2)
})

test('review capture — an output directory that already holds a case is refused and left as it was', () => {
  const { base, head } = reviewRepo(tmp)
  mkdirSync(join(tmp, 'draft'))
  writeFileSync(join(tmp, 'draft', 'case.yaml'), 'name: mine\n')
  const r = runReview(tmp, { base, head })
  assert.equal(r.code, 1, r.text)
  assert.match(r.text, /already holds a case/)
  assert.equal(readFileSync(join(tmp, 'draft', 'case.yaml'), 'utf8'), 'name: mine\n')
  assert.deepEqual(readdirSync(join(tmp, 'draft')), ['case.yaml'])
})

test('review capture — an output directory that reaches the suite through a link is refused and nothing is written', () => {
  const { base, head } = reviewRepo(tmp)
  mkdirSync(join(tmp, EVAL_SUITE_DIR))
  symlinkSync(join(tmp, EVAL_SUITE_DIR), join(tmp, 'elsewhere'))
  const r = runReview(tmp, { base, head, out: 'elsewhere/draft' })
  assert.equal(r.code, 1, r.text)
  assert.match(r.text, /never writes into the suite/)
  assert.deepEqual(readdirSync(join(tmp, EVAL_SUITE_DIR)), [])
})

test('review capture — --base or --head without --review is refused, and a --run draft is not made from them', () => {
  for (const flag of ['--base', '--head']) {
    const r = spawnSync('node', [CLI, 'evals', 'capture', '--run', 'r1', '--out', 'draft', flag, 'abc'], { cwd: tmp, env: SCRATCH_GIT, encoding: 'utf8' })
    assert.equal(r.status, 1, r.stderr)
    assert.match(r.stderr, /--base and --head belong to --review/)
  }
  assert.equal(existsSync(join(tmp, 'draft')), false)
})

test('review capture — probeProblems refuses a probe whose grader is a path out of graders/, and reads no such file', async () => {
  const { probeProblems } = await import('../../lib/evals-capture.mjs')
  const dir = join(tmp, 'case')
  mkdirSync(join(dir, 'probes'), { recursive: true })
  mkdirSync(join(dir, 'graders'))
  writeFileSync(join(tmp, 'outside.md'), "pattern: 'anything'\n")
  for (const grader of ['../../outside.md', '/etc/hosts', 'sub/x.md', 'x.txt']) {
    writeFileSync(join(dir, 'probes', '01-x.json'), JSON.stringify({ grader, match: 'nothing it finds', reject: [] }))
    const problems = probeProblems(dir)
    assert.equal(problems.length, 1, JSON.stringify(problems))
    assert.match(problems[0], /must be the name of a \.md file in graders\//)
  }
})

// --- the Astra pre-release review (v1.26.0..HEAD): D1, D2, D3 ----------------------------------

/**
 * A scratch repository whose base and head have diverged: after the head left `main`, `main`
 * changed `lib/untouched.mjs`, a file the head never touched. A review of the head reads
 * `git diff <base>...<head>`, which does not list it; `git diff <base> <head>` does.
 */
function divergedRepo(dir) {
  mkdirSync(join(dir, 'lib'), { recursive: true })
  sgit(dir, ['init', '-q', '-b', 'main'])
  writeFileSync(join(dir, 'lib/run.mjs'), 'export const run = 1\n')
  writeFileSync(join(dir, 'lib/untouched.mjs'), 'export const untouched = 1\n')
  sgit(dir, ['add', '-A'])
  sgit(dir, ['commit', '-qm', 'chore: fork point'])
  const fork = sgit(dir, ['rev-parse', 'HEAD'])
  sgit(dir, ['checkout', '-q', '-b', 'feature'])
  writeFileSync(join(dir, 'lib/run.mjs'), 'export const run = 2\n')
  sgit(dir, ['add', '-A'])
  sgit(dir, ['commit', '-qm', 'feat: the head changes one file'])
  const head = sgit(dir, ['rev-parse', 'HEAD'])
  sgit(dir, ['checkout', '-q', 'main'])
  writeFileSync(join(dir, 'lib/untouched.mjs'), 'export const untouched = 2\n')
  sgit(dir, ['add', '-A'])
  sgit(dir, ['commit', '-qm', 'chore: main moves on'])
  return { base: sgit(dir, ['rev-parse', 'HEAD']), head, fork }
}

test('review capture — on a diverged base the changed files are the merge-base diff a review reads: a finding on a file only the base branch changed is outside the diff', () => {
  const { base, head, fork } = divergedRepo(tmp)
  const r = runReview(tmp, { base, head, findings: [FINDINGS[0], FINDINGS[3]] })
  assert.equal(r.code, 0, r.text)
  const { caseYaml, scaffold, graders } = readDraft(join(tmp, 'draft'))
  assert.equal(graders.length, 1, graders.join(' '))
  assert.match(caseYaml, /kept\D{0,12}1/)
  assert.match(caseYaml, /outside the diff\D{0,12}1/)
  const text = graders.map(n => readFileSync(join(tmp, 'draft', 'graders', n), 'utf8')).join('\n')
  assert.ok(!text.includes('A finding outside the diff'), 'no grader for a file the reviewer was never shown')
  // The replayed review is asked for the same diff, and the divergence is said, not silent.
  assert.ok(caseYaml.includes(`git diff ${base}...${head}`), 'the prompt asks for the merge-base diff')
  assert.ok(scaffold.includes(`git diff ${base}...${head}`), 'and the scaffold names the same one')
  assert.ok(caseYaml.includes(fork), 'the provenance names the merge base')
  assert.match(r.text, /merge base/)
  assert.ok(r.text.includes(fork), r.text)
})

test('review capture — two commits with no merge base are refused with that cause, and nothing is written', () => {
  const { head } = reviewRepo(tmp)
  sgit(tmp, ['checkout', '-q', '--orphan', 'island'])
  writeFileSync(join(tmp, 'lib/run.mjs'), 'export const run = 9\n')
  sgit(tmp, ['add', '-A'])
  sgit(tmp, ['commit', '-qm', 'chore: an unrelated history'])
  const island = sgit(tmp, ['rev-parse', 'HEAD'])
  const r = runReview(tmp, { base: island, head, findings: [FINDINGS[0]] })
  assert.equal(r.code, 1, r.text)
  assert.match(r.text, /no merge base/)
  assert.ok(r.text.includes(island) && r.text.includes(head), r.text)
  assert.equal(existsSync(join(tmp, 'draft')), false)
})

test('review capture — an output directory that holds a scaffold.sh or a probes/ of its own is refused naming each, and left as it was', () => {
  const { base, head } = reviewRepo(tmp)
  const dir = join(tmp, 'draft')
  const listing = () => execFileSync('find', [dir], { encoding: 'utf8' }).split('\n').filter(Boolean).sort()

  mkdirSync(dir)
  writeFileSync(join(dir, 'scaffold.sh'), '#!/bin/sh\necho mine\n')
  let before = listing()
  let r = runReview(tmp, { base, head })
  assert.equal(r.code, 1, r.text)
  assert.match(r.text, /scaffold\.sh/)
  assert.match(r.text, /refuses/)
  assert.equal(readFileSync(join(dir, 'scaffold.sh'), 'utf8'), '#!/bin/sh\necho mine\n')
  assert.deepEqual(listing(), before, 'nothing was written beside it')

  rmSync(dir, { recursive: true, force: true })
  mkdirSync(join(dir, 'probes'), { recursive: true })
  const mine = JSON.stringify({ grader: 'mine.md', match: 'my own probe', reject: [] })
  writeFileSync(join(dir, 'probes', '01-the-drift-line-is-the-only-thing-that-ends-the-run.json'), mine)
  writeFileSync(join(dir, 'scaffold.sh'), 'mine\n')
  before = listing()
  r = runReview(tmp, { base, head })
  assert.equal(r.code, 1, r.text)
  assert.match(r.text, /probes\//)
  assert.match(r.text, /scaffold\.sh/, 'every colliding destination is listed, not the first')
  assert.equal(readFileSync(join(dir, 'probes', '01-the-drift-line-is-the-only-thing-that-ends-the-run.json'), 'utf8'), mine)
  assert.deepEqual(listing(), before, 'no case.yaml, no graders/, nothing')
})

test('review capture — an empty output directory that already exists is still drafted into', () => {
  const { base, head } = reviewRepo(tmp)
  mkdirSync(join(tmp, 'draft'))
  const r = runReview(tmp, { base, head })
  assert.equal(r.code, 0, r.text)
  assert.equal(readDraft(join(tmp, 'draft')).graders.length, 3)
})

test('review capture — one file spelled four ways is one file: each finding on it rejects the others, and every pattern is the canonical path', () => {
  const { base, head } = reviewRepo(tmp)
  const spellings = ['lib/run.mjs', './lib/run.mjs', 'lib//run.mjs', 'lib/./run.mjs']
  const findings = spellings.map((file, i) => ({
    severity: 'warning',
    file,
    line: 10 * (i + 1),
    title: `Spelling ${i + 1} of one file`,
    description: `Defect number ${i + 1}.`
  }))
  const r = runReview(tmp, { base, head, findings })
  assert.equal(r.code, 0, r.text)
  const dir = join(tmp, 'draft')
  const draft = readDraft(dir)
  assert.equal(draft.probes.length, 4)
  draft.probes.forEach((name, i) => {
    const probe = JSON.parse(readFileSync(join(dir, 'probes', name), 'utf8'))
    for (let j = 0; j < 4; j++) {
      if (j === i) continue
      assert.ok(probe.reject.some(t => t.includes(`Spelling ${j + 1} of one file`)), `${name} rejects finding ${j + 1}`)
    }
    assert.equal(probe.reject.length, 4, 'the file-only reply and the three other findings')
    assert.equal(patternOf(readFileSync(join(dir, 'graders', draft.graders[i]), 'utf8')), 'lib/run\\.mjs')
  })
})
