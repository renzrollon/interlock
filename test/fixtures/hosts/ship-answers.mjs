// One fixture answer per step of a real ship run, shared by every fake host.
//
// Four fixture CLIs (`fake-claude`, `fake-codex`, `fake-qwen` and the ACP
// `agent.mjs`) drive the same run program, so they need the same answers. Four
// copies of "what does an implementer lane return" is four chances for one host
// to look green against a shape the others stopped producing — the same drift
// the run program itself exists to remove one layer up.
//
// Which step this is comes off the BRIEFING, because that is all a headless
// vendor CLI ever receives: there is no label on the wire. The review is a
// fan-out, so there are two answers to it: a dimension briefing (its own
// `# Dimension: <name>` heading) WRITES that dimension's ledger to the file the
// briefing names, and a skeptic briefing (its published opening sentence as a
// whole line) WRITES the verdicts for the findings it lists to the file it
// names. The CLI folds and adjudicates those files, since the strict tail is
// driven by them and never by a count the agent reports about itself — a
// fixture that only returned numbers would exercise nothing.
//
// The planner's answer WRITES the classification too, from the seed the test
// left at FIXTURE_CLASSIFIED_PATH: `run start` removes any classified.json that
// exists before the planner has run, so a repository seeded with the real file
// would start every run with no classification at all.

import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, isAbsolute, join } from 'node:path'

/** Write a file relative to the agent's own working directory (its lane worktree). */
export function write(rel, value) {
  const dest = join(process.cwd(), rel)
  mkdirSync(dirname(dest), { recursive: true })
  writeFileSync(dest, typeof value === 'string' ? `${value}\n` : JSON.stringify(value, null, 2) + '\n')
}

/**
 * Where a test repository leaves the classification its planner "writes".
 *
 * Outside `.claude/ship/`, so no run clears it. The real planner reads the
 * change and writes `.claude/ship/classified.json`; the fixture planner reads
 * this file and writes the same path, when — and only when — it is briefed.
 */
export const FIXTURE_CLASSIFIED_PATH = '.interlock-fixture/classified.json'

/** The planner's answer: write the classification the test seeded, as a real planner writes one. */
function plannerAnswer() {
  let seed
  try {
    seed = JSON.parse(readFileSync(join(process.cwd(), FIXTURE_CLASSIFIED_PATH), 'utf8'))
  } catch (err) {
    // Spoken, never silent: the run then halts on "no readable classified.json",
    // and this line says why instead of leaving the test to guess.
    process.stderr.write(
      `fixture planner: no classification seed at ${FIXTURE_CLASSIFIED_PATH} (${(err && err.code) || err}) — wrote nothing\n`
    )
    return { ok: true, taskCount: 0 }
  }
  write('.claude/ship/classified.json', seed)
  return { ok: true, taskCount: Array.isArray(seed.tasks) ? seed.tasks.length : 0 }
}

/**
 * The record `interlock verify exec` appends to, relative to the repository.
 * A copy of `VERIFY_TIMINGS_PATH` in `lib/run.mjs`, because a fake host's agent
 * process should not load the run program to answer one briefing;
 * `test/workflows.test.mjs` pins the two equal.
 */
export const VERIFY_TIMINGS_PATH = join('.claude', 'ship', 'verify-timings.jsonl')

/**
 * Write the measured lines a briefed verify agent leaves behind.
 *
 * The briefing tells the agent to run every planned command through
 * `interlock verify exec`, which appends `{ kind, exitCode, durationMs, command,
 * at }` once the command returns, and `run judge` holds the report to that line
 * (a report with none reads CHECK NOT MEASURED). So a fixture standing for an
 * agent that followed its briefing writes, for each result it reports as run,
 * the line the wrapper would have written: the kind, the planned command read
 * from the newest plan file (`vplan-<context>.json`), the reported exit code,
 * and an `at` after the plan. A kind the plan does not hold, or a result that
 * did not run, writes nothing, as the wrapper would. No readable plan is said
 * on stderr, never skipped silently.
 *
 * @param {string} root the repository the run's `.claude/ship/` lives in
 * @param {unknown} results the results the agent reports
 * @param {string} [timingsPath] the record, relative to `root`
 * @returns {number} the lines written
 */
export function writeMeasured(root, results, timingsPath = VERIFY_TIMINGS_PATH) {
  const dir = join(root, '.claude', 'ship')
  let plan = null
  let names = []
  try {
    names = readdirSync(dir).filter(name => /^vplan-[\w-]+\.json$/.test(name))
  } catch {
    names = []
  }
  for (const name of names) {
    try {
      const read = JSON.parse(readFileSync(join(dir, name), 'utf8'))
      if (!plan || String(read.plannedAt || '') > String(plan.plannedAt || '')) plan = read
    } catch {
      // An unreadable plan is not this check's; the newest readable one is.
    }
  }
  if (!plan) {
    process.stderr.write(`fixture verify: no readable plan under ${dir} — wrote no measured line\n`)
    return 0
  }
  const steps = Array.isArray(plan.steps) ? plan.steps : []
  let lines = ''
  let count = 0
  for (const r of Array.isArray(results) ? results : []) {
    if (!r || r.ran === false || !Number.isInteger(r.exitCode)) continue
    const step = steps.find(s => s && s.kind === r.kind && typeof s.command === 'string')
    if (!step) continue
    const at = new Date().toISOString()
    lines += JSON.stringify({ kind: r.kind, exitCode: r.exitCode, durationMs: 1, command: step.command, at }) + '\n'
    count++
  }
  if (!count) return 0
  const dest = join(root, timingsPath)
  mkdirSync(dirname(dest), { recursive: true })
  appendFileSync(dest, lines)
  return count
}

/** A shell line split the way `sh` splits the quoting the briefings use: bare words, '…' and \'. */
function shellWords(line) {
  const words = []
  let cur = null
  for (let i = 0; i < line.length; ) {
    const c = line[i]
    if (c === ' ' || c === '\t') {
      if (cur !== null) words.push(cur)
      cur = null
      i++
      continue
    }
    cur = cur === null ? '' : cur
    if (c === "'") {
      const end = line.indexOf("'", i + 1)
      if (end < 0) break
      cur += line.slice(i + 1, end)
      i = end + 1
    } else if (c === '\\') {
      cur += line[i + 1] || ''
      i += 2
    } else {
      cur += c
      i++
    }
  }
  if (cur !== null) words.push(cur)
  return words
}

/**
 * The red proof's answer: an agent that ran each line of its briefing and saw
 * every file fail, as a leading failing test should before the implementation.
 *
 * It reads each `interlock verify exec` line off the briefing, appends to the
 * line's `--record` the measured exit code 1 `verify exec` would have written,
 * stamped now (after the plan), and reports each file red with one name. The
 * file is the briefing's own list entry at the same position, so an ordinary
 * test-first run raises no proof banner; only a test about one cans its own.
 *
 * @param {string} briefing the proof's assembled briefing
 * @param {string} [root] where a relative record path resolves
 * @returns {{files: Array<{path: string, exitCode: number, names: string[]}>}}
 */
export function redProofAnswer(briefing, root = process.cwd()) {
  const text = String(briefing || '')
  const listed = (/^The files:\n((?:[ \t]+- .+\n?)+)/m.exec(text) || [null, ''])[1]
    .split('\n')
    .map(l => l.replace(/^[ \t]+- /, '').trim())
    .filter(Boolean)
  const files = []
  for (const raw of text.split('\n')) {
    const found = /^\s*interlock verify exec\s+(.*)$/.exec(raw)
    if (!found) continue
    const argv = shellWords(found[1])
    const flag = name => {
      const at = argv.indexOf(`--${name}`)
      return at >= 0 ? argv[at + 1] : undefined
    }
    const record = flag('record')
    const command = flag('command')
    if (!record || !command) continue
    const dest = isAbsolute(record) ? record : join(root, record)
    mkdirSync(dirname(dest), { recursive: true })
    const at = new Date().toISOString()
    appendFileSync(dest, JSON.stringify({ kind: 'unit', exitCode: 1, durationMs: 1, command, at }) + '\n')
    const words = shellWords(command)
    files.push({ path: listed[files.length] || words[words.length - 1], exitCode: 1, names: ['fixture red'] })
  }
  if (!files.length) process.stderr.write('fixture red proof: the briefing holds no verify exec line — measured nothing\n')
  return { files }
}

/** The answer file a review or skeptic briefing names, or null when it names none. */
function answerPathIn(text) {
  const m = /\.claude\/ship\/review\/(?:dimensions|skeptics)\/[A-Za-z0-9._-]+\.json/.exec(text)
  return m ? m[0] : null
}

/**
 * A reviewer's answer: the ledger of the one dimension its briefing names, with
 * the fixture's findings under `language` and nothing under any other.
 */
function dimensionAnswer(text) {
  const path = answerPathIn(text)
  if (!path) return { ok: false, detail: 'the briefing names no answer file' }
  const dimension = path.replace(/^.*\//, '').replace(/\.json$/, '')
  write(path, { dimension, findings: dimension === 'language' ? reviewFiles().findings[0].findings : [] })
  return { ok: true }
}

/**
 * A skeptic's answer: a verdict for every finding its briefing lists, read off
 * the `### F-… — severity — file:line` heading and the `Title:` line beneath
 * it, voting real for every finding but the one the fixture refutes.
 */
function skepticAnswer(text) {
  const path = answerPathIn(text)
  if (!path) return { ok: false, detail: 'the briefing names no answer file' }
  const verdicts = [
    ...text.matchAll(/^### (F-[0-9a-f]{8}) — (\w+) — ([^\n]+?)(?::\d+)?\nDimension: [^\n]*\nTitle: ([^\n]+)/gm)
  ].map(([, findingId, severity, file, title]) => {
    const isReal = title !== 'a refuted warning'
    return {
      findingId,
      findingTitle: title,
      file,
      isReal,
      confidence: 0.9,
      reasoning: 'skeptic',
      evidence: `${file}:1`,
      refinedSeverity: isReal ? severity : 'dismiss',
      qualityScore: 4,
      severityScore: isReal ? 4 : 1
    }
  })
  write(path, verdicts)
  return { ok: true }
}

/** Findings and verdicts that adjudicate to one surviving warning, no blocker. */
export function reviewFiles() {
  const file = 'README.md'
  const findings = []
  const verdicts = []
  for (const [title, isReal] of [['a real warning', true], ['a refuted warning', false]]) {
    findings.push({ severity: 'warning', file, line: 1, title, description: `${title} here`, suggestion: 'fix it' })
    for (const i of [1, 2]) {
      verdicts.push({
        findingTitle: title,
        file,
        isReal,
        confidence: 0.9,
        reasoning: `skeptic ${i}`,
        evidence: `${file}:1`,
        refinedSeverity: isReal ? 'warning' : 'dismiss',
        qualityScore: 4,
        severityScore: isReal ? 4 : 1
      })
    }
  }
  return { findings: [{ dimension: 'language', findings }], verdicts }
}

/**
 * The commit step's answer. Without a mode it claims a commit nobody made.
 * `real` commits the whole tree and returns its id; `refused` is git saying no.
 *
 * @param {string} text the commit briefing
 * @param {string|null} mode `real`, `refused` or null
 */
function commitAnswer(text, mode) {
  if (!mode) return { ok: true, sha: 'fixture' }
  if (mode === 'refused') return { ok: false, detail: 'Author identity unknown' }
  if (mode !== 'real') return { ok: false, detail: `fixture commit: unknown mode ${mode}` }
  const change = (/^Commit change "([^"]+)"/m.exec(text) || [null, 'change'])[1]
  const git = (...args) => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  try {
    git('add', '-A')
    git('-c', 'commit.gpgsign=false', 'commit', '-q', '-m', `feat: build ${change}`)
    return { ok: true, sha: git('rev-parse', 'HEAD').trim() }
  } catch (err) {
    return { ok: false, detail: String(err.stderr || err.message).trim() }
  }
}

/**
 * The result one step's briefing asks for.
 *
 * @param {string} text the assembled briefing this spawn received
 * @param {object} [opts]
 * @param {string} [opts.writePath] the file an implementer lane writes; a test
 *   that needs two lanes to collide points them at the same one.
 * @param {boolean|string} [opts.perLane] derive the path from the lane's own task ids
 *   (`docs/lane-<id>.md`); a string names a source directory instead
 *   (`<dir>/lane-<id>.mjs`), for a test whose wave must not read as docs-only.
 *   instead, so a batch of disjoint lanes really is disjoint on the filesystem.
 * @param {object} [opts.schema] the result schema this spawn was given. The ACP
 *   adapter appends it to the prompt (there is no schema channel on that wire),
 *   but every vendor CLI takes it as a flag — so a fixture that only read the
 *   prompt would answer a one-task lane with the many-task shape and every lane
 *   would fail for a reason that has nothing to do with the code under test.
 * @param {string|null} [opts.commit] how the commit step answers: `real`, `refused`,
 *   or omitted for a claimed commit.
 * @returns {object}
 */
export function shipAnswer(text, { writePath = 'README.md', perLane = false, schema = null, commit = null } = {}) {
  const requires = key =>
    schema && Array.isArray(schema.required)
      ? schema.required.includes(key)
      : new RegExp(`"required":\\[[^\\]]*"${key}"`).test(text)
  // A skeptic's opening sentence is a whole line of its briefing, and a
  // dimension's heading is the first line of its rubric. The remediation
  // briefing quotes rubrics too, so it is told apart first.
  if (/^You are (a skeptical code reviewer|an independent reviewer giving a second opinion)\.$/m.test(text)) {
    return skepticAnswer(text)
  }
  if (/^Remediation /m.test(text)) return { ok: true }
  if (/^# Dimension: \S+$/m.test(text) && answerPathIn(text)) return dimensionAnswer(text)
  if (/Produce the handoff artifacts/.test(text)) {
    return { ok: true, manualTestPlan: false, skipReason: 'backend only', scenariosChecked: 0 }
  }
  if (/^Commit change /m.test(text)) return commitAnswer(text, commit)
  if (/classified\.json/.test(text)) return plannerAnswer()
  // The red proof, told by its exec lines: a verify agent that records to a file of its own.
  if (/^\s*interlock verify exec --kind unit --record /m.test(text)) return redProofAnswer(text)
  // The repair round after a red final check: it changes nothing, so the halt stands.
  if (requires('repaired')) return { repaired: [], left: [] }
  if (requires('results')) {
    // A test that needs a fix attempt names a marker file: the first verify
    // answer that finds it absent creates it and reports a red unit suite, so
    // the run emits a fix attempt; every later answer is green. Both answers
    // stand for an agent that ran the suite through `interlock verify exec`, so
    // each leaves the measured line its report is held to.
    const measured = body => {
      writeMeasured(process.cwd(), body.results)
      return body
    }
    const redOnce = process.env.INTERLOCK_FIXTURE_RED_VERIFY_ONCE
    if (redOnce && !existsSync(redOnce)) {
      writeFileSync(redOnce, 'red\n')
      return measured({ results: [{ kind: 'unit', exitCode: 1, total: 1, passed: 0, failed: 1, failures: ['fixture red'] }] })
    }
    return measured({ results: [{ kind: 'unit', exitCode: 0, total: 1, passed: 1, failed: 0 }] })
  }
  if (requires('revised')) return { revised: false }

  // An implementer lane. The ids are read off the briefing rather than guessed:
  // a lane result that omits an outcome for any task in it fails all of them,
  // which is the run's own fail-closed rule and not something to work around.
  // Both briefing shapes: `TASK 1/2 — 1.1: …` for a lane of several, and
  // `TASK 1.1: …` for a lane of one. Matching only the first silently yielded an
  // empty id list, and every lane then wrote the same fallback path — which
  // looked exactly like a real collision.
  const ids = [...text.matchAll(/^TASK (?:\d+\/\d+ — )?([^:\n]+):/gm)].map(m => m[1].trim())
  const one = requires('handoff') && requires('id')
  if (perLane) {
    const lane = (ids[0] || 'lane').replace(/[^\w.-]+/g, '-')
    writePath = typeof perLane === 'string' ? `${perLane}/lane-${lane}.mjs` : `docs/lane-${lane}.md`
  }
  const handoff = id => ({
    schema: 'interlock.wave-handoff/1',
    taskId: id,
    status: 'ok',
    summary: `did ${id}`,
    evidence: [`${writePath}:1`],
    next: 'nothing',
    blocker: null
  })
  // Actually write the file the result claims: the review's evidence has to
  // cite a path in the run's OBSERVED diff or the gate rejects the dismissal,
  // and an implementer that implements nothing would make that fixture lie.
  write(writePath, `touched by the fixture agent (${ids.join(', ') || 'lane'})`)
  if (one) {
    const id = ids[0] || '1.1'
    return { id, ok: true, filesChanged: [writePath], handoff: handoff(id) }
  }
  return {
    tasks: ids.map(id => ({ id, outcome: 'ok', filesChanged: [writePath], handoff: handoff(id) }))
  }
}
