// The intake record: one row per reading, appended to `<state home>/.claude/learning/intake.jsonl`
// (spec: intake/shadow-tier). The writer and the reader never throw. A shadow corpus: nothing
// routes on a row, and a failed write is reported by the caller and never touches an exit code.

import { spawnSync } from 'node:child_process'
import { appendFileSync, closeSync, existsSync, mkdirSync, openSync, readFileSync, readSync, statSync } from 'node:fs'
import { join } from 'node:path'

export const INTAKE_SCHEMA = 'interlock.intake/1'
export const INTAKE_FILE = 'intake.jsonl'
export const INTAKE_DIR = join('.claude', 'learning')
export const INTAKE_POINTS = Object.freeze(['dispatch', 'spec', 'settle', 'close'])
/** The shipped skill names (pinned to the directories under `skills/` by a test) and `none`. */
export const INTAKE_ROUTES = Object.freeze([
  'bootstrap',
  'commit',
  'dispatch',
  'docs-digest',
  'evals',
  'explain-code',
  'explore',
  'fix-tests',
  'graph',
  'manual-test-plan',
  'report',
  'review-artifacts',
  'review-code',
  'settle',
  'ship',
  'spec',
  'none'
])

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const str = v => (typeof v === 'string' && v ? v : null)
const SIGNALS = ['wide', 'long', 'devops', 'human']
const INPUT_KEYS = ['basis', 'capabilities', 'tasks', 'sourceLines', 'sourceFiles', 'devopsPaths', 'humanPaths', 'riskClass']

/** Build one row. Fields that belong to another point are null. */
export function buildIntakeRow(input) {
  const i = isObject(input) ? input : {}
  const reading = isObject(i.reading) ? i.reading : {}
  const point = i.point
  const signals = isObject(reading.signals) ? reading.signals : {}
  const inputs = isObject(reading.inputs) ? reading.inputs : {}
  return {
    schema: INTAKE_SCHEMA,
    ts: str(i.ts) ?? new Date().toISOString(),
    point: str(point),
    change: str(i.change),
    route: point === 'dispatch' ? str(i.route) : null,
    runId: point === 'close' ? str(i.runId) : null,
    commit: point === 'close' ? str(i.commit) : null,
    head: point === 'settle' ? str(i.head) : null,
    depthRan: (point === 'settle' || point === 'close') && (i.depthRan === 'lean' || i.depthRan === 'strict') ? i.depthRan : null,
    tier: [1, 2, 3].includes(reading.tier) ? reading.tier : null,
    lane: str(reading.lane),
    depth: str(reading.depth),
    signals: Object.fromEntries(SIGNALS.map(s => [s, typeof signals[s] === 'boolean' ? signals[s] : null])),
    inputs: Object.fromEntries(INPUT_KEYS.map(k => [k, inputs[k] ?? null])),
    notEstablished: Array.isArray(reading.notEstablished) ? reading.notEstablished : []
  }
}

/** Whether the file ends its last line. An empty file does; a write cut short does not. */
function endsWithNewline(file) {
  const size = statSync(file).size
  if (size === 0) return true
  const fd = openSync(file, 'r')
  try {
    const buf = Buffer.alloc(1)
    readSync(fd, buf, 0, 1, size - 1)
    return buf[0] === 0x0a
  } finally {
    closeSync(fd)
  }
}

/**
 * The one line to say when git does not ignore the record, or null. An unignored record dirties the
 * checkout, and `interlock settle tree-check` then refuses the settle loop. Only exit 1 is git saying
 * "not ignored": no repository at `home`, or no git, leaves no tree to dirty and says nothing.
 */
function unignoredNotice(home, path) {
  const entry = `${INTAKE_DIR}/${INTAKE_FILE}`
  const r = spawnSync('git', ['check-ignore', '-q', '--', entry], { cwd: home, stdio: 'ignore' })
  if (r.status !== 1) return null
  return (
    `intake record not ignored by git: ${path} now shows in git status, so \`interlock settle tree-check\` answers dirty; ` +
    `add ${entry} to ${join(home, '.gitignore')}`
  )
}

/**
 * Append one line. Never throws; tries no other directory. After a torn last line the row starts
 * on a line of its own, as `lib/outcomes.mjs` does, so only the torn line is lost.
 * `notice` is set only by the append that creates the file, when git does not ignore it. The
 * record verb and the ship close say it; a row the settle pass wrote is named by `settle tree-check`.
 */
export function appendIntake(home, row) {
  let path = null
  try {
    if (typeof home !== 'string' || !home.trim()) return { written: false, path: null, reason: 'no home directory given' }
    path = join(home, INTAKE_DIR, INTAKE_FILE)
    if (!isObject(row)) return { written: false, path, reason: `${path}: no row given` }
    mkdirSync(join(home, INTAKE_DIR), { recursive: true })
    const created = !existsSync(path)
    const prefix = !created && !endsWithNewline(path) ? '\n' : ''
    appendFileSync(path, `${prefix}${JSON.stringify(row)}\n`)
    return { written: true, path, reason: null, notice: created ? unignoredNotice(home, path) : null }
  } catch (err) {
    return { written: false, path, reason: `${path ?? INTAKE_FILE}: ${err && err.message ? err.message : String(err)}` }
  }
}

/** Read every row of the current schema. Never throws. */
export function readIntake(home) {
  const out = { exists: false, rows: [], unreadable: 0, otherSchema: 0, error: null }
  try {
    if (typeof home !== 'string' || !home.trim()) return out
    const path = join(home, INTAKE_DIR, INTAKE_FILE)
    if (!existsSync(path)) return out
    out.exists = true
    let text
    try {
      text = readFileSync(path, 'utf8')
    } catch (err) {
      out.error = `${path}: ${err && err.message ? err.message : String(err)}`
      return out
    }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue
      let parsed
      try {
        parsed = JSON.parse(line)
      } catch {
        out.unreadable++
        continue
      }
      if (!isObject(parsed)) out.unreadable++
      else if (parsed.schema !== INTAKE_SCHEMA) out.otherSchema++
      else out.rows.push(parsed)
    }
    return out
  } catch (err) {
    out.error = err && err.message ? err.message : String(err)
    return out
  }
}
