// The flags `interlock` accepts, as code (spec: cli/arguments; design D6-D8).
//
// `interlock` used to store any `--x` it was given and let each handler read the
// names it knew, so `autonomy record review-artifacts --blocker 2` exited 0
// having recorded nothing. This module holds what each subcommand reads, so the
// dispatcher can refuse the rest by name before anything runs.
//
// Three tests keep the table honest (test/spine/cli-arguments.test.mjs and
// test/spine/cli-inventory.test.mjs): every flag `cli/interlock` reads is in
// some set, every flag a USAGE line documents is accepted for its leaf, and every
// flag a shipped surface passes is accepted for its leaf. A flag added to a
// handler without a line here fails the first of them.
//
// Keys are leaf forms: the subcommand, or `<subcommand> <verb>` where the
// subcommand has verbs. Flags are bare names, without the leading `--`.

import { FLAG_FIELDS } from './run.mjs'

/** Read by the dispatcher or by every handler, so accepted for every subcommand. */
export const GLOBAL_FLAGS = Object.freeze(['json', 'root', 'state-home', 'change', 'help'])

const kebab = field => field.replace(/[A-Z]/g, c => `-${c.toLowerCase()}`)

// A manifest field and the command-line spelling that sets it are not always the
// same word: `laneMode` is `--mode`, `tddMode` is `--tdd` or `--no-tdd`, and
// `mode` records `--continue`. Anything not listed is its own kebab-case name, so
// a flag added to FLAG_FIELDS is accepted by `run start` with no second edit.
const FIELD_SPELLING = Object.freeze({
  laneMode: ['mode'],
  tddMode: ['tdd', 'no-tdd'],
  mode: ['continue']
})

/** What `run start` accepts: every ship flag the manifest records, the host flags it reads, the plugin root and the spec session's record. */
function runStartFlags() {
  const out = new Set(['host', 'host-capabilities', 'plugin-root', 'spec-session'])
  for (const field of FLAG_FIELDS) for (const name of FIELD_SPELLING[field] || [kebab(field)]) out.add(name)
  return [...out]
}

// Every `run` verb reads these before the verb is chosen.
const RUN_SHARED = ['results', 'host-records', 'report', 'baseline', 'compute-base']
const GATE_BAND = ['no-tolerance', 'min-quality']

const TABLE = {
  waves: ['classified', 'plan', 'format', 'mode', 'red-wave', 'tdd', 'no-tdd', 'state', 'columns', 'max-parallel'],
  surface: ['changed'],
  gate: ['findings', 'dismissed', 'metrics', 'stage', 'depth', 'reviewer', 'lenses', ...GATE_BAND],
  validate: [],
  changes: [],
  drift: ['changed'],
  report: ['since', 'html', 'max-runs'],
  conformance: ['changed', 'living', 'base'],
  'evidence check': ['base', 'head', 'require'],
  pipeline: ['github', 'gitlab-pr', 'gitlab', 'required', 'exclude', 'out', 'pending'],
  // The settle loop's renderers (lib/settle-cli.mjs). `--change` is global.
  'settle comment': ['review', 'head', 'round'],
  'settle replies': ['before', 'after', 'head', 'result', 'metrics'],
  'settle remediate-brief': ['review', 'round', 'head', 'pr', 'profile', 'result', 'previous', 'out'],
  'settle conformance-brief': ['changed', 'base', 'head', 'result', 'out'],
  'settle test-paths': ['changed', 'profile', 'protected-only', 'nul'],
  'settle tree-check': ['status'],
  'settle staging-pathspecs': ['nul'],
  'settle archived-change': ['name-status'],
  'settle description-brief': ['changed', 'base'],
  'settle description-check': ['file', 'from-json'],
  'settle fixer-result': ['result', 'review', 'round', 'head', 'brief', 'profile', 'previous'],
  'settle handoff-check': ['brief', 'reply', 'out', 'head'],
  'settle answer-comments': ['github', 'comment', 'list', 'out', 'bodies'],
  'settle answer-cut': ['comments', 'findings', 'head', 'out', 'all', 'ignored', 'paths'],
  'settle answer-reply': ['posted', 'head', 'brief', 'result'],
  'settle proof-brief': ['pr', 'changed', 'plan', 'linked', 'profile', 'out'],
  'settle merge-tree': ['brief', 'seal', 'unfetched', 'out', 'remove', 'keep-out'],
  'settle proof-run': ['brief', 'trees', 'seal', 'step', 'declined'],
  'settle proof-check': ['brief', 'seal', 'list', 'trees', 'findings', 'out'],
  'settle proof': ['manifest', 'seal', 'upload-lines', 'pr', 'out', 'uploads', 'rendered', 'posted', 'summary'],
  'settle validation': ['head', 'plan', 'results', 'verify', 'exec', 'pipeline', 'handoff', 'review', 'coverage', 'evidence', 'proof', 'changed', 'summary', 'unposted'],
  'merge-confidence': [
    'changed',
    'review',
    'verify',
    'handoff',
    'pipeline',
    'coverage',
    'probe',
    'proof',
    'run',
    'base',
    'require-merge',
    'markdown',
    'label-names',
    'metrics',
    'pr'
  ],
  limits: [],
  routing: ['depth', 'caller'],
  suggest: [],
  version: [],
  // `notify checkpoint <change>` takes no flag; the retired push flags were
  // accepted through 1.15.x and exit 2 from 1.16.0 (remove-the-push-notification D4).
  notify: [],
  'merge-lanes': ['base', 'lanes'],
  doctor: [],
  help: ['all'],
  'openspec provision': [],
  'openspec which': [],
  'evals triage': ['results', 'eval-dir'],
  'evals capture': ['run', 'out', 'task', 'review', 'base', 'head'],
  'evals calibrate': ['results', 'labels'],
  'evals promote': ['history', 'agreement'],
  'paths touched': ['commit'],
  'paths predicted': ['plan'],
  remediate: ['findings', 'round', ...GATE_BAND],
  review: ['findings', 'verdicts', 'changed', 'metrics', 'base', 'out', 'head', 'dimensions', 'carry', 'draft', 'rerun-of', 'target', ...GATE_BAND],
  'review proof': ['review'],
  'review brief': ['dimension', 'skeptics', 'findings', 'depth', 'rerun-of', 'base', 'changed', 'target', 'artifacts', 'lens', 'since'],
  'review target': ['github', 'gitlab', 'run-code'],
  'review comment': ['review', 'target', 'out'],
  'review-policy': ['base'],
  'review-policy suggest': ['all', 'summary'],
  'domain-context': ['changed', 'base', 'target'],
  'spec-audit': [],
  risk: ['paths'],
  intake: ['base'],
  'intake record': ['point', 'route'],
  ledger: [],
  'note add': ['file', 'surprise', 'rule', 'source'],
  'note derive': ['findings', 'source'],
  'note match': ['paths'],
  ready: ['findings', 'review', 'paths'],
  'outcomes append': ['record', 'run-id', 'state'],
  'outcomes list': [],
  // `--format` is accepted by every run-log verb so a stray one reaches the
  // handler's own message ("read by run-log show only") rather than a refusal.
  'run-log append': ['format', 'event'],
  'run-log list': ['format'],
  'run-log show': ['format', 'columns'],
  'run-log query': ['format', 'run', 'type', 'halted'],
  'run-log check': ['format', 'run-id', 'state'],
  'run-log follow': ['format', 'run'],
  'run-log criteria': ['format', 'run'],
  checkpoint: ['read', 'blockers'],
  'depends add': ['on', 'why', 'again'],
  'depends drop': ['on'],
  'depends check': [],
  'depends order': [],
  'agents-md show': [],
  'agents-md check': [],
  'agents-md write': [],
  'agents-md remove': [],
  'batch refs': [],
  'batch issue': ['github', 'gitlab', 'number'],
  'batch check': ['resume'],
  'batch status': [],
  'batch note': ['brief', 'defer', 'clear', 'credit'],
  'tasks tick': ['ids'],
  'tasks coverage': ['classified'],
  'verify plan': [
    'profile',
    'e2e',
    'context',
    'changed',
    'no-profile',
    'no-coverage',
    'no-lint',
    'typecheck-command',
    'lint-command',
    'pre-existing',
    'elapsed-ms',
    'budget-ms'
  ],
  'verify judge': [
    'plan',
    'results',
    'context',
    'state',
    'run-id',
    'baseline',
    'pre-existing',
    'pre-existing-signatures',
    'head'
  ],
  'verify unit': ['result', 'baseline', 'pre-existing', 'pre-existing-signatures'],
  'verify spill': ['kind', 'input', 'run-id'],
  'verify exec': ['kind', 'command', 'cwd', 'file', 'record'],
  'verify baseline': ['report', 'baseline'],
  'verify coverage': ['base', 'report', 'baseline', 'compute-base'],
  'verify probe': ['base', 'out'],
  'verify cluster': ['failures'],
  'verify repair': ['state'],
  'plan fingerprint': ['max-parallel', 'red-wave', 'mode', 'write', 'fingerprint'],
  'plan reuse': ['max-parallel', 'red-wave', 'mode', 'plan', 'fingerprint', 'out'],
  'wave-state create': ['plan', 'max-parallel'],
  'wave-state next': ['state'],
  'wave-state record-batch': ['state', 'result', 'write-state'],
  'wave-state record-verify': ['state', 'result', 'write-state'],
  'wave-state replan': ['state', 'groups', 'write-state'],
  'autonomy level': [],
  'autonomy record': ['blockers', 'human-override'],
  'autonomy clean': [],
  'autonomy state': [],
  'run start': runStartFlags(),
  'run classified': [...RUN_SHARED, 'classified'],
  'run record-batch': RUN_SHARED,
  'run judge': [...RUN_SHARED, 'context'],
  'run verify-final': RUN_SHARED,
  'run found': RUN_SHARED,
  'run reviewed': RUN_SHARED,
  'run remediated': [...RUN_SHARED, 'round'],
  'run commit': RUN_SHARED,
  'run replan': RUN_SHARED,
  'run next': RUN_SHARED,
  'run close': [...RUN_SHARED, 'halt', 'run-start', 'host-banners', 'host-observed']
}

/** leaf form -> the flags that leaf accepts beyond GLOBAL_FLAGS. */
export const SUBCOMMAND_FLAGS = Object.freeze(Object.fromEntries(Object.entries(TABLE).map(([k, v]) => [k, Object.freeze([...v])])))

// `run start` carries its ship flags in one place; the other run verbs read the
// shared set. A key here is a subcommand with verbs, and a verb outside its list
// is the handler's own "unknown subcommand" message, not this module's call.
const GROUPS = new Set(Object.keys(TABLE).filter(k => k.includes(' ')).map(k => k.split(' ')[0]))

/**
 * The key of `SUBCOMMAND_FLAGS` the positional words name, or null when they name
 * none (an unknown subcommand, or a verb the handler will itself refuse).
 *
 * A group named with no verb (`outcomes`, which lists) resolves to a union of its
 * verbs' sets, because the handler may default to any of them.
 */
export function leafOf(positional) {
  const [sub, verb] = positional
  if (typeof sub !== 'string') return null
  if (typeof verb === 'string' && Object.hasOwn(TABLE, `${sub} ${verb}`)) return `${sub} ${verb}`
  if (Object.hasOwn(TABLE, sub)) return sub
  if (GROUPS.has(sub) && verb === undefined) return `${sub} *`
  return null
}

function acceptedFor(leaf) {
  const accepted = new Set(GLOBAL_FLAGS)
  if (Object.hasOwn(TABLE, leaf)) {
    for (const f of TABLE[leaf]) accepted.add(f)
  } else if (leaf.endsWith(' *')) {
    const head = leaf.slice(0, -2)
    for (const [key, flags] of Object.entries(TABLE)) if (key.startsWith(`${head} `)) for (const f of flags) accepted.add(f)
  }
  return accepted
}

/**
 * The first flag in `flags` the leaf the positionals name does not accept, as
 * `{ flag: '--x', leaf }`, or null. A subcommand the table does not know is not
 * this function's to refuse.
 */
export function firstUnknownFlag(positional, flags) {
  const leaf = leafOf(positional)
  if (!leaf) return null
  const accepted = acceptedFor(leaf)
  for (const name of Object.keys(flags || {})) {
    if (!accepted.has(name)) return { flag: `--${name}`, leaf: leaf.replace(/ \*$/, '') }
  }
  return null
}

/**
 * The help for the subcommand a reader asked about: the synopsis lines that begin
 * `  interlock <sub>`, with their continuation lines; then the subcommand's own
 * flag sections from further down the text; then a pointer to the full text
 * (spec: cli/arguments, design D8). The full text when nothing matches.
 *
 * A flag section is a block headed `<sub>:` or `<sub> <verb>:` at column 0 in
 * the body after `Common options:`, and runs to the next line that starts at
 * column 0. It is printed only when it names a flag or a bracketed argument: a
 * section of prose alone (doctor's) adds no flag, and stays in `--help --all`.
 */
export function helpFor(usage, sub) {
  if (typeof sub !== 'string' || !sub) return usage
  const lines = usage.split('\n')
  const first = lines.findIndex(l => l.trim() === 'Usage:')
  const options = lines.findIndex((l, i) => i > first && /^[A-Z][A-Za-z ]*:$/.test(l))
  if (first < 0 || options < 0) return usage
  const name = sub.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  const head = new RegExp(`^  interlock ${name}(?:\\s|$)`)
  const out = []
  let inside = false
  for (const line of lines.slice(first + 1, options)) {
    if (/^ {2}interlock\s/.test(line)) inside = head.test(line)
    if (inside && line.trim()) out.push(line)
  }
  if (!out.length) return usage
  const sections = flagSections(lines, options, new RegExp(`^${name}(?: [a-z][a-z0-9-]*)*:(?:\\s|$)`))
  return (
    `Usage:\n${out.join('\n')}\n` +
    sections.map(block => `\n${block}\n`).join('') +
    `\n${HELP_FOOTER}\n`
  )
}

/** The last line of one subcommand's help: what it leaves out, and where that is. */
export const HELP_FOOTER = 'Common options (--json, --root, --state-home) and exit codes: interlock --help --all'

/** The blocks after line `from` whose header matches `header` and that name a flag or a bracketed argument. */
function flagSections(lines, from, header) {
  const blocks = []
  for (let i = from + 1; i < lines.length; i++) {
    if (!header.test(lines[i])) continue
    let j = i + 1
    while (j < lines.length && (!lines[j].trim() || /^\s/.test(lines[j]))) j++
    const block = lines.slice(i, j)
    while (block.length && !block[block.length - 1].trim()) block.pop()
    if (block.some(l => /(?:^|\s)(?:--[a-z]|\[[a-z<])/.test(l))) blocks.push(block.join('\n'))
    i = j - 1
  }
  return blocks
}

/** The most edits apart a typed command may be from a real one and still be suggested. */
export const SUGGEST_MAX_DISTANCE = 2

/**
 * Below this many characters a typed command may be only one edit from a real
 * one: two edits turn most one- and two-letter inputs into some short command.
 */
export const SUGGEST_SHORT_INPUT = 5

function editDistance(a, b) {
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j)
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
    }
    prev = cur
  }
  return prev[b.length]
}

/**
 * The command name nearest `input` within SUGGEST_MAX_DISTANCE edits (one edit
 * for an input shorter than SUGGEST_SHORT_INPUT), or null. An exact name
 * returns itself; ties go to the first name listed. No I/O.
 */
export function suggestCommand(input, names) {
  if (typeof input !== 'string' || !input || !Array.isArray(names)) return null
  let best = null
  let bestD = (input.length < SUGGEST_SHORT_INPUT ? 1 : SUGGEST_MAX_DISTANCE) + 1
  for (const name of names) {
    if (typeof name !== 'string') continue
    const d = editDistance(input, name)
    if (d < bestD) { best = name; bestD = d }
  }
  return best
}
