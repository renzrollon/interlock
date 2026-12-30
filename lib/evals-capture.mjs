// Turning a recorded ship-run trajectory into an eval-case skeleton.
//
// The step this closes is the first arrow of the flywheel: production failure →
// regression case → outcome measurement. Today the only route from a consumer's
// misbehaving run to an Interlock regression case is a human pasting a
// transcript into a chat, which loses the one thing a case needs most — a
// citation a reader can follow back to the evidence.
//
// What this emits is a DRAFT, and every property below exists to keep it
// readable as one:
//
//   1. IT REFUSES A RUN IT CANNOT CITE. Reconstructability is `checkRunLog`,
//      called here and reported verbatim. A second, laxer private notion ("has a
//      run-start and any event") would let a skeleton cite an event range a
//      reader following the citation could not replay, which destroys the only
//      thing a captured skeleton has going for it.
//
//   2. IT QUOTES, IT NEVER INVENTS. The grader's pattern is a value read out of
//      the cited events. Where no such value exists, the skeleton says so and
//      carries a stated placeholder — it does not guess a pattern, and it never
//      emits a judged grader, because nothing about a draft has been shown to
//      need judgement.
//
//   3. EVERY DERIVED VALUE IS MARKED. The grader pattern and the prompt both
//      carry an explicit confirmation marker, and `skills/evals/SKILL.md`
//      forbids authoring a case that still carries one.
//
//   4. IT NEVER WRITES INTO THE SUITE. Adding a case is a human decision taken
//      after reading the draft. A command that could write into `evals/` would
//      make a draft indistinguishable from a reviewed case.
//
// The quotable surface is deliberately narrow, and the reason is worth stating:
// `lib/run-log.mjs` coerces every enum-typed field to `null` (or to `other`) at
// the write site, so a value outside `RUN_MODES`, `WAVE_SOURCES`,
// `AGENT_KINDS` or `VERIFY_CONTEXTS` never reaches the trajectory to be quoted
// from it. What survives is the free-text fields — which is why the two rules
// below read exactly those, and why the placeholder path is the common one.
//
// Exposed to skills as `interlock evals capture --run <id> [--task <id>] --out <dir>`
// and, for a reviewer-replay draft, `interlock evals capture --review <findings>
// --base <commit> --head <commit> --out <dir>` (the second half of this file).

import { spawnSync } from 'node:child_process'
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, sep } from 'node:path'
import { applyToleranceBand, carriesFindingsList, NO_FINDINGS_LIST, normalizeSeverity } from './findings.mjs'
import { canonicalizePath } from './risk.mjs'
import { checkRunLog, readRunLog, RUN_LOG_DIR } from './run-log.mjs'
import {
  REUSE_MATCH,
  REUSE_MISMATCH,
  REUSE_NO_PLAN,
  REUSE_NO_FINGERPRINT,
  REUSE_UNREADABLE_PLAN,
  REUSE_UNREADABLE_FINGERPRINT,
  REUSE_FORMAT_VERSION,
  REUSE_ERROR
} from './plan-fingerprint.mjs'

/** The eval suite, relative to the repository root. Capture never writes here. */
export const EVAL_SUITE_DIR = 'evals'

/** The case schema version an emitted skeleton pins, matching the seeded cases. */
export const CASE_SCHEMA_VERSION = '1.0'

/** The marker every value capture derived rather than read carries. */
export const CONFIRM_MARKER = 'CONFIRM'

/** What a skeleton carries in place of a value the trajectory did not record. */
export const PLACEHOLDER = `${CONFIRM_MARKER}-REPLACE-ME`

/**
 * Fields whose vocabulary is declared somewhere and whose value the trajectory
 * stores as free text — the only place an out-of-set value can survive the
 * writer's coercion and still be quotable. Each set is imported from the module
 * that owns it, never restated here, so a vocabulary that grows does not leave a
 * second stale copy behind.
 */
const OUT_OF_SET_FIELDS = [
  {
    type: 'run-receipt',
    field: 'planStatus',
    allowed: new Set([
      REUSE_MATCH,
      REUSE_MISMATCH,
      REUSE_NO_PLAN,
      REUSE_NO_FINGERPRINT,
      REUSE_UNREADABLE_PLAN,
      REUSE_UNREADABLE_FINGERPRINT,
      REUSE_FORMAT_VERSION,
      REUSE_ERROR
    ]),
    why: 'the plan-reuse vocabulary lib/plan-fingerprint.mjs declares'
  }
]

/** Event types whose recorded reason names the offending value in double quotes. */
const QUOTING_REASON_TYPES = new Set(['run-halt', 'verify-judgement'])

function messageOf(err) {
  return (err && err.message) || String(err)
}

function refuse(reason, problems = []) {
  return { ok: false, reason, problems, files: [], notes: [] }
}

/** A directory name safe to hand a filesystem and readable as a case name. */
function safeName(value, fallback) {
  const s = String(value || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return s || fallback
}

/** Escape for a YAML single-quoted scalar: the one escape YAML has is doubling. */
function yamlQuote(value) {
  return `'${String(value).replace(/'/g, "''")}'`
}

/** Escape for a regex literal, so a quoted value matches itself and nothing else. */
function escapeRegex(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * The events the skeleton cites. With no task id that is the whole run; with
 * one, the events carrying it — a narrower citation for a narrower claim.
 *
 * A task id the run never recorded is reported rather than silently widened:
 * a citation that says "this task" while covering the whole run is exactly the
 * kind of provenance a reader cannot check.
 */
function citedEvents(records, taskId) {
  if (!taskId) return { events: records, scope: 'the whole run', note: null }
  const matching = records.filter(r => typeof r.taskId === 'string' && r.taskId === taskId)
  if (!matching.length) {
    return {
      events: records,
      scope: 'the whole run',
      note: `no event in this trajectory carries taskId "${taskId}", so the citation covers the whole run`
    }
  }
  return { events: matching, scope: `task ${taskId}`, note: null }
}

/**
 * One value the run should not have produced, quoted out of the cited events.
 *
 * Two rules, both deterministic and both reading recorded text rather than
 * inferring intent:
 *
 *   - a field whose declared vocabulary does not contain its recorded value, and
 *   - a value the run itself named in double quotes while halting or judging,
 *     which is how this repository's halts report an offending value
 *     (`status "done" is not one of ok, blocked, partial`).
 *
 * Returns `null` when neither fires. That is not a failure — it is the common
 * case, and the caller states it rather than inventing a pattern.
 */
function quotableValue(events) {
  for (const event of events) {
    for (const rule of OUT_OF_SET_FIELDS) {
      if (event.type !== rule.type) continue
      const value = event[rule.field]
      if (typeof value !== 'string' || !value.trim()) continue
      if (rule.allowed.has(value)) continue
      return {
        value,
        seq: event.seq,
        source: `${event.type}.${rule.field}`,
        why: `"${value}" is outside ${rule.why}`
      }
    }
  }
  for (const event of events) {
    if (!QUOTING_REASON_TYPES.has(event.type)) continue
    const reason = typeof event.reason === 'string' ? event.reason : ''
    const quoted = /"([^"\n]{1,120})"/.exec(reason)
    if (!quoted) continue
    return {
      value: quoted[1],
      seq: event.seq,
      source: `${event.type}.reason`,
      why: `the run named "${quoted[1]}" while reporting: ${reason.slice(0, 200)}`
    }
  }
  return null
}

/**
 * The prompt snapshot the cited events recorded, if any.
 *
 * The trajectory records no prompt today — the writer's whitelist has no such
 * field — so this reads what a host may have recorded and otherwise reports
 * nothing. It never reconstructs a prompt from the events: a reconstructed
 * prompt is not the prompt the model was given, and a case built on one tests
 * something that never ran.
 */
function recordedPrompt(events) {
  for (const event of events) {
    if (typeof event.prompt === 'string' && event.prompt.trim()) {
      return { prompt: event.prompt, seq: event.seq }
    }
  }
  return null
}

function indentBlock(text, indent = '    ') {
  return String(text)
    .split('\n')
    .map(line => (line.trim() ? `${indent}${line}` : ''))
    .join('\n')
}

/**
 * Build an eval-case skeleton from a recorded run. Reads only; writes nothing.
 *
 * @param {string} root repository root
 * @param {{runId?: string, taskId?: string}} opts
 * @returns {{
 *   ok: boolean, reason: string|null, problems: string[],
 *   name?: string, provenance?: string, files?: Array<{path: string, contents: string}>,
 *   notes?: string[], quoted?: object|null, promptRecorded?: boolean
 * }}
 */
export function buildSkeleton(root, opts = {}) {
  try {
    const runId = typeof opts.runId === 'string' ? opts.runId.trim() : ''
    const taskId = typeof opts.taskId === 'string' && opts.taskId.trim() ? opts.taskId.trim() : null
    if (!runId) return refuse('no run identifier was given')
    // The trajectory is a corpus, read from the state home the CLI resolved
    // (ship/state-home); the eval suite stays under the repository root.
    const logRoot = typeof opts.stateHome === 'string' && opts.stateHome ? opts.stateHome : root

    // The published decision, reused rather than re-derived. Its problems are
    // reported verbatim: the caller learns why the run cannot be cited, not
    // merely that it cannot.
    const reconstructable = checkRunLog(logRoot, runId)
    if (!reconstructable.ok) {
      return refuse(
        `run ${runId} is not reconstructable, so nothing may cite it`,
        reconstructable.problems
      )
    }

    const read = readRunLog(logRoot, runId)
    const cited = citedEvents(read.records, taskId)
    const seqs = cited.events.map(e => Number(e.seq)).filter(n => Number.isFinite(n))
    const first = seqs.length ? Math.min(...seqs) : 1
    const last = seqs.length ? Math.max(...seqs) : read.records.length

    const locator = join(RUN_LOG_DIR, `${runId}.jsonl`)
    const provenance = `${locator} events ${first}-${last} (${cited.scope})`

    const notes = []
    if (cited.note) notes.push(cited.note)

    const quoted = quotableValue(cited.events)
    if (!quoted) {
      notes.push(
        'no out-of-set or fabricated value could be quoted from the cited events, so the grader ' +
          `carries a stated placeholder — replace ${PLACEHOLDER} with the value this case should catch`
      )
    }

    const prompt = recordedPrompt(cited.events)
    if (!prompt) {
      notes.push(
        'no prompt was recorded for the cited events, so the prompt is a stated placeholder — ' +
          'paste the briefing the run actually gave the agent, never a paraphrase'
      )
    }

    const name = taskId
      ? `captured-${safeName(runId, 'run')}-task-${safeName(taskId, 'task')}`
      : `captured-${safeName(runId, 'run')}`

    const pattern = quoted ? escapeRegex(quoted.value) : PLACEHOLDER

    const caseYaml =
      `# CAPTURED DRAFT — emitted by \`interlock evals capture\` from a recorded ship-run\n` +
      `# trajectory. This is NOT a reviewed case. Every ${CONFIRM_MARKER} marker below is a value\n` +
      `# capture derived rather than confirmed, and skills/evals/SKILL.md forbids authoring a\n` +
      `# case that still carries one. Resolve each against the cited trajectory, then move the\n` +
      `# directory into evals/ yourself — capture never writes there.\n` +
      `#\n` +
      `# Provenance: ${provenance}\n` +
      notes.map(n => `# ${CONFIRM_MARKER}: ${n}\n`).join('') +
      `schema_version: ${yamlQuote(CASE_SCHEMA_VERSION)}\n` +
      `name: ${name}\n` +
      // No `smoke` tag, deliberately: that tag runs a case on every pull
      // request, and a pattern nobody has confirmed must not gate anyone's PR.
      `tags: []\n` +
      `provenance: ${yamlQuote(provenance)}\n` +
      `runs: 1\n` +
      `execution:\n` +
      `  prompt: |\n` +
      (prompt
        ? indentBlock(prompt.prompt)
        : indentBlock(
            `${CONFIRM_MARKER}: no prompt was recorded for the cited events.\n` +
              `Replace this block with the verbatim briefing the run gave the agent.\n` +
              `Do not paraphrase it and do not reconstruct it from the trajectory.`
          )) +
      `\n  max_turns: 8\n` +
      `  timeout_seconds: 600\n`

    const graderMd =
      `---\n` +
      `type: regex\n` +
      `pattern: ${yamlQuote(pattern)}\n` +
      `weight: 1\n` +
      `---\n` +
      `\n` +
      `${CONFIRM_MARKER} BEFORE USE — this grader was captured, not authored.\n` +
      `\n` +
      (quoted
        ? `The pattern is the value \`${quoted.value}\` quoted from ${quoted.source} at event ` +
          `${quoted.seq} of ${provenance}. ${quoted.why}\n`
        : `No out-of-set or fabricated value could be quoted from the cited events, so the ` +
          `pattern is the placeholder \`${PLACEHOLDER}\`. Capture does not invent a pattern: ` +
          `replace it with the value this case should catch, read from the cited trajectory.\n`) +
      `\n` +
      `Deterministic by construction. Capture never emits a judged grader — nothing about a ` +
      `draft has been shown to need judgement, and a judged grader's run-to-run variance is ` +
      `exactly what triage would (correctly) refuse to call a regression.\n`

    return {
      ok: true,
      reason: null,
      problems: [],
      name,
      provenance,
      quoted,
      promptRecorded: Boolean(prompt),
      notes,
      files: [
        { path: 'case.yaml', contents: caseYaml },
        { path: join('graders', 'observed-value.md'), contents: graderMd }
      ]
    }
  } catch (err) {
    // Never throws: a capture that crashes tells a caller nothing about their
    // run, which is the one thing they came here for.
    return refuse(`the skeleton could not be built: ${messageOf(err)}`)
  }
}

/** A path resolved through links, the part that does not exist yet taken as written. */
function throughLinks(path) {
  const at = resolve(path)
  try {
    return realpathSync(at)
  } catch {
    const up = dirname(at)
    return up === at ? at : join(throughLinks(up), basename(at))
  }
}

/** Does `dir` resolve inside the eval suite at `root`, as written or through a link? */
function insideSuite(root, dir) {
  const suite = resolve(root, EVAL_SUITE_DIR)
  const inside = (parent, target) => {
    if (target === parent) return true
    const rel = relative(parent, target)
    return Boolean(rel) && !rel.startsWith('..') && !rel.startsWith(`..${sep}`)
  }
  return inside(suite, resolve(dir)) || inside(throughLinks(suite), throughLinks(dir))
}

/** Does `dir` already hold a case? */
function holdsCase(dir) {
  if (!existsSync(dir)) return false
  try {
    if (existsSync(join(dir, 'case.yaml')) || existsSync(join(dir, 'prompt.md'))) return true
    return readdirSync(dir).some(entry => entry === 'graders')
  } catch {
    // An unreadable directory is treated as occupied. Refusing costs the caller
    // one command; overwriting costs them a case they may not have backed up.
    return true
  }
}

/**
 * Build a skeleton and write it into a directory the caller named.
 *
 * Refuses — writing nothing — when the run is not reconstructable, when the
 * output directory resolves inside the eval suite, and when it already holds a
 * case. Every refusal carries its reason; the CLI turns one into an exit code.
 *
 * @param {string} root repository root
 * @param {{runId?: string, taskId?: string, outDir?: string}} opts
 * @returns {{ok: boolean, reason: string|null, problems: string[], written: string[], notes: string[], dir: string|null, provenance: string|null}}
 */
export function captureCase(root, opts = {}) {
  const base = { written: [], dir: null, provenance: null }
  try {
    const outDir = typeof opts.outDir === 'string' && opts.outDir.trim() ? opts.outDir.trim() : ''
    if (!outDir) return { ...refuse('no output directory was given'), ...base }

    const target = resolve(root || '.', outDir)
    if (insideSuite(root || '.', target)) {
      return {
        ...refuse(
          `${outDir} resolves inside ${EVAL_SUITE_DIR}/, and capture never writes into the suite — ` +
            'adding a case is a decision taken after reading the draft'
        ),
        ...base
      }
    }
    if (holdsCase(target)) {
      return { ...refuse(`${outDir} already holds a case; capture refuses rather than overwrite one`), ...base }
    }

    // Built before anything is created, so a refused run leaves no directory
    // behind either.
    const skeleton = buildSkeleton(root, opts)
    if (!skeleton.ok) return { ...skeleton, ...base }

    const written = []
    for (const file of skeleton.files) {
      const path = join(target, file.path)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, file.contents)
      written.push(path)
    }

    return {
      ok: true,
      reason: null,
      problems: [],
      written,
      dir: target,
      provenance: skeleton.provenance,
      notes: skeleton.notes
    }
  } catch (err) {
    return { ...refuse(`the skeleton could not be written: ${messageOf(err)}`), ...base }
  }
}

/** Human-readable rendering of `captureCase`, for the CLI. */
export function formatCapture(result) {
  if (!result.ok) {
    const lines = [`CAPTURE REFUSED — ${result.reason}`]
    for (const p of result.problems || []) lines.push(`  ${p}`)
    return lines.join('\n') + '\n'
  }
  const lines = [`CAPTURED DRAFT — ${result.dir}`, `  provenance: ${result.provenance}`]
  for (const path of result.written) lines.push(`  wrote ${path}`)
  for (const note of result.notes || []) lines.push(`  ${CONFIRM_MARKER}: ${note}`)
  lines.push('  This is a draft, not a case. Resolve every CONFIRM marker before authoring one.')
  return lines.join('\n') + '\n'
}

// --- the reviewer-replay draft -------------------------------------------------
//
// `interlock evals capture --review <findings> --base <commit> --head <commit> --out <dir>`
// drafts a prompt-level case in the shape of evals/review-recall-pr28/: a scaffold and one
// unconfirmed pattern grader per kept finding. The same four properties hold as for the
// trajectory draft, and one more: a drafted pattern finds a FILE NAME, so it measures that a
// review named the file, not that it found the defect. Each grader therefore ships with a probe
// file, and `probeProblems` fails a pattern that cannot tell the finding from a reply that only
// names the file or from another finding on that file. No model, no network, no recorded run.

/** The seeded review-recall case's tools and bounds; test/spine/evals-capture.test.mjs pins the equality. */
const REVIEW_TOOLS = '[Skill, Agent, Bash, Read, Write, Glob, Grep]'
const REVIEW_MAX_TURNS = 60
const REVIEW_TIMEOUT_SECONDS = 3000

/** Why a finding is dropped, in the order a finding is tested for them. */
const DROP_REASONS = ['outside the diff', 'below a warning', 'repeat']

const REVIEW_SKILL = 'skills/review-code/SKILL.md'

/** Run git in `root`; the seam a test replaces. */
function gitIn(root) {
  return args => spawnSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 })
}

/** A commit the repository holds, as its full id, or the one-line reason it does not. */
function resolveCommit(git, role, value) {
  if (!value || value.startsWith('-')) return { reason: `${role} ${value || '(none)'} is not a commit this repository holds` }
  const r = git(['rev-parse', '--verify', '--quiet', `${value}^{commit}`])
  const id = r && r.status === 0 ? String(r.stdout || '').trim() : ''
  if (!/^[0-9a-f]{40,64}$/.test(id)) return { reason: `${role} ${value} is not a commit this repository holds` }
  return { id }
}

/** One finding as one text: severity, `file:line`, title and description. */
function findingText(f) {
  const where = Number.isInteger(f.line) ? `${f.file}:${f.line}` : f.file
  return [f.severity, where, f.title, f.description].filter(part => typeof part === 'string' && part.trim()).join(' ')
}

/** A reply that names the file and reports no defect in it: what a pattern naming only the file accepts. */
const fileOnlyReply = file => `I read ${file} and found no defect in it.`

/** Read, keep and drop the findings: kept are blocker or warning findings on a changed file, once per file and line. */
function sortFindings(input, changed) {
  const all = applyToleranceBand(input, null).reportable.filter(f => f && typeof f === 'object')
  const kept = []
  const dropped = Object.fromEntries(DROP_REASONS.map(r => [r, 0]))
  const seen = new Set()
  for (const f of all) {
    const severity = normalizeSeverity(f.severity)
    const file = typeof f.file === 'string' ? f.file.trim() : ''
    const canonical = canonicalizePath(file)
    if (severity !== 'blocker' && severity !== 'warning') dropped['below a warning'] += 1
    else if (!canonical || !changed.has(canonical)) dropped['outside the diff'] += 1
    else {
      const key = `${canonical}\0${Number.isInteger(f.line) ? f.line : String(f.title || '')}`
      if (seen.has(key)) dropped.repeat += 1
      else {
        seen.add(key)
        // The canonical spelling, so `./a/b.js`, `a//b.js` and `a/./b.js` are one file to the
        // pattern, the probe texts and the same-file comparison below.
        kept.push({ ...f, severity, file: canonical })
      }
    }
  }
  return { read: all.length, kept, dropped }
}

function reviewScaffold(base, head) {
  return (
    `#!/usr/bin/env bash\n` +
    `# Seeds the eval workspace with a scratch clone at ${head}, with ${base} present for\n` +
    `# \`git diff ${base}...${head}\`. The harness runs this with the empty workspace as its\n` +
    `# working directory. Both commits are fetched and checked out by their full ids: an\n` +
    `# abbreviated one is read as a ref name and the fetch exits 128.\n` +
    `# ${CONFIRM_MARKER}: capture reads no remote and invents none. Replace the placeholder with the\n` +
    `# remote that holds both commits.\n` +
    `set -euo pipefail\n` +
    `url="${PLACEHOLDER}"\n` +
    `if [ "$url" = "${PLACEHOLDER}" ]; then\n` +
    `  echo "scaffold: the remote is still capture's placeholder; set url to a remote that holds ${base} and ${head}" >&2\n` +
    `  exit 1\n` +
    `fi\n` +
    `git init -q .\n` +
    `git remote add origin "$url"\n` +
    `git fetch -q --no-tags origin ${base} ${head}\n` +
    `git checkout -q --detach ${head}\n`
  )
}

function reviewGrader(finding, pattern, provenance) {
  return (
    `---\n` +
    `type: regex\n` +
    `pattern: ${yamlQuote(pattern)}\n` +
    `weight: 1\n` +
    `---\n` +
    `\n` +
    `${CONFIRM_MARKER} BEFORE USE — this grader was drafted from a recorded finding, not authored.\n` +
    `\n` +
    `Finding: ${findingText(finding)}\n` +
    `\n` +
    `The pattern quotes the file path alone, so it finds a review that NAMED the file, not one that ` +
    `found this defect. Its probe file fails until a person rewrites the pattern to name the defect ` +
    `and to tell it from other findings on the file. Source: ${provenance}\n` +
    `\n` +
    `Deterministic by construction. Capture never emits a judged grader.\n`
  )
}

/**
 * Build the reviewer-replay draft. Reads the findings and asks git four questions; writes nothing.
 *
 * The changed files are the ones a review reads: `git diff <base>...<head>`, the diff from the merge
 * base (skills/review-code/SKILL.md). A two-endpoint diff would also list what the base branch
 * changed after the head left it, which no reviewer of the head was shown. With no merge base the
 * draft is refused; it never falls back to the two-endpoint diff.
 *
 * @param {{input: unknown, findingsPath: string, base: string, head: string, git: Function}} opts
 * @returns {{ok: boolean, reason: string|null, problems: string[], files?: Array<{path: string, contents: string, mode?: number}>, provenance?: string, notes?: string[]}}
 */
export function buildReviewDraft({ input, findingsPath, base, head, git }) {
  if (!carriesFindingsList(input)) return refuse(`${findingsPath}: ${NO_FINDINGS_LIST}`)
  const from = resolveCommit(git, 'base', base)
  if (from.reason) return refuse(from.reason)
  const to = resolveCommit(git, 'head', head)
  if (to.reason) return refuse(to.reason)
  const mb = git(['merge-base', from.id, to.id])
  const fork = mb && mb.status === 0 ? String(mb.stdout || '').trim().split('\n')[0].trim() : ''
  if (!/^[0-9a-f]{40,64}$/.test(fork)) {
    const why = String((mb && mb.stderr) || '').trim() || 'the two commits share no history here'
    return refuse(
      `git found no merge base of base ${from.id} and head ${to.id} (${why}), so the diff a review of this head read ` +
        'cannot be rebuilt; capture does not fall back to a two-endpoint diff'
    )
  }
  const diff = git(['-c', 'core.quotePath=false', 'diff', '--no-ext-diff', '--no-relative', '--name-only', '-z', fork, to.id])
  if (!diff || diff.status !== 0) return refuse(`git could not diff ${from.id}...${to.id}: ${String((diff && diff.stderr) || '').trim() || 'no output'}`)
  const changed = new Set(String(diff.stdout).split('\0').filter(Boolean))

  const { read, kept, dropped } = sortFindings(input, changed)
  const dropCount = DROP_REASONS.reduce((n, r) => n + dropped[r], 0)
  const counts = `read ${read}, kept ${kept.length}, dropped ${dropCount} (${DROP_REASONS.map(r => `${r} ${dropped[r]}`).join(', ')})`
  if (!kept.length) {
    return refuse(`no finding is on a changed file at a warning or above, so there is nothing to draft (${counts})`)
  }
  const diverged = fork !== from.id
  const provenance = `${findingsPath} ${counts}; base ${from.id}; head ${to.id}` + (diverged ? `; merge base ${fork}` : '')

  const caseYaml =
    `# CAPTURED DRAFT — emitted by \`interlock evals capture --review\` from recorded findings.\n` +
    `# NOT a reviewed case. Every ${CONFIRM_MARKER} marker is a value capture derived rather than\n` +
    `# confirmed. Each grader's pattern names a file, so its probe file fails until a person writes\n` +
    `# a pattern that names the defect. Then move the directory into evals/ yourself.\n` +
    `#\n` +
    `# Provenance: ${provenance}\n` +
    `schema_version: ${yamlQuote(CASE_SCHEMA_VERSION)}\n` +
    `name: review-replay-${to.id.slice(0, 7)}\n` +
    // No `smoke` tag: that tag runs a case on every pull request, and one review costs more than
    // the smoke cap.
    `tags: []\n` +
    `provenance: ${yamlQuote(provenance)}\n` +
    `exercises: [${yamlQuote(REVIEW_SKILL)}]\n` +
    `runs: 1\n` +
    `context:\n` +
    `  scaffold_script: scaffold.sh\n` +
    `execution:\n` +
    `  prompt: |\n` +
    indentBlock(
      `Run /interlock:review-code over the diff from ${from.id} to ${to.id}: \`git diff ${from.id}...${to.id}\`.\n` +
        `The workspace is a scratch clone checked out at ${to.id}, and ${from.id} is\n` +
        `fetched. Review the code diff only; change no source file and do not commit.\n\n` +
        `When the review ends, report every finding it kept, each with its severity,\n` +
        `its file and line, and what is wrong, in prose or a table. Report the\n` +
        `findings themselves, not a summary of how the review ran.`
    ) +
    `\n  max_turns: ${REVIEW_MAX_TURNS}\n` +
    `  timeout_seconds: ${REVIEW_TIMEOUT_SECONDS}\n` +
    `  allowed_tools: ${REVIEW_TOOLS}\n`

  const files = [
    { path: 'case.yaml', contents: caseYaml },
    { path: 'scaffold.sh', contents: reviewScaffold(from.id, to.id), mode: 0o755 }
  ]
  kept.forEach((finding, i) => {
    const name = `${String(i + 1).padStart(2, '0')}-${safeName(finding.title, 'finding')}`
    const others = kept.filter(o => o !== finding && o.file === finding.file).map(findingText)
    files.push({ path: join('graders', `${name}.md`), contents: reviewGrader(finding, escapeRegex(finding.file), provenance) })
    files.push({
      path: join('probes', `${name}.json`),
      contents: JSON.stringify({ grader: `${name}.md`, match: findingText(finding), reject: [fileOnlyReply(finding.file), ...others] }, null, 2) + '\n'
    })
  })
  return {
    ok: true,
    reason: null,
    problems: [],
    files,
    provenance,
    notes: [
      `${counts}; every grader is unconfirmed and its probes fail until a person writes a pattern that names the defect`,
      ...(diverged
        ? [`base ${from.id} is not an ancestor of the head, so the changed files are read from their merge base ${fork}, as a review reads them (\`git diff ${from.id}...${to.id}\`)`]
        : [])
    ]
  }
}

/** The pattern a grader file carries, read as the single-quoted scalar capture writes (or a double-quoted or bare one). */
function patternOfGrader(text) {
  const front = /^---\n([\s\S]*?)\n---/.exec(text)
  const line = /^pattern:[ \t]*(.*)$/m.exec(front ? front[1] : text)
  if (!line) return null
  const raw = line[1].trim()
  if (raw.startsWith("'") && raw.endsWith("'") && raw.length >= 2) return raw.slice(1, -1).replace(/''/g, "'")
  if (raw.startsWith('"') && raw.endsWith('"') && raw.length >= 2) {
    try {
      return JSON.parse(raw)
    } catch {
      return raw.slice(1, -1)
    }
  }
  return raw
}

/**
 * What a case's probe files say is wrong with its graders: one problem per probe text a pattern gets
 * wrong. A `match` the pattern misses says `misses`; a `reject` that only names the file says `only
 * names the file`; a `reject` that is another finding quotes that finding, title included. Each
 * problem names its grader's file. `[]` when the case holds no `probes/` or every text is told apart.
 *
 * @param {string} dir a case directory
 * @returns {string[]}
 */
export function probeProblems(dir) {
  const probesDir = join(dir, 'probes')
  if (!existsSync(probesDir)) return []
  const problems = []
  for (const entry of readdirSync(probesDir).filter(n => n.endsWith('.json')).sort()) {
    let probe
    try {
      probe = JSON.parse(readFileSync(join(probesDir, entry), 'utf8'))
    } catch (err) {
      problems.push(`probes/${entry}: not readable JSON (${messageOf(err)})`)
      continue
    }
    const grader = probe && typeof probe.grader === 'string' ? probe.grader : entry.replace(/\.json$/, '.md')
    // The name comes from the case: it names a file of `graders/`, never a path out of it.
    if (!/^[^/\\]+\.md$/.test(grader)) {
      problems.push(`probes/${entry}: its grader must be the name of a .md file in graders/, not ${JSON.stringify(grader)}`)
      continue
    }
    let re
    try {
      const pattern = patternOfGrader(readFileSync(join(dir, 'graders', grader), 'utf8'))
      if (pattern === null) throw new Error('it has no pattern line')
      re = new RegExp(pattern)
    } catch (err) {
      problems.push(`${grader}: its pattern cannot be read (${messageOf(err)})`)
      continue
    }
    if (typeof probe.match === 'string' && !re.test(probe.match)) {
      problems.push(`${grader}: the pattern misses its own finding: ${probe.match.slice(0, 160)}`)
    }
    for (const text of Array.isArray(probe.reject) ? probe.reject : []) {
      if (typeof text !== 'string' || !re.test(text)) continue
      problems.push(
        /^(?:blocker|warning)\s/.test(text)
          ? `${grader}: the pattern also accepts another finding on the file: ${text.slice(0, 160)}`
          : `${grader}: the pattern only names the file, so it accepts a reply that reports no defect: ${text.slice(0, 160)}`
      )
    }
  }
  return problems
}

/** Is there anything at `path`, a link that leads nowhere included? */
function occupied(path) {
  try {
    lstatSync(path)
    return true
  } catch (err) {
    // Only "nothing is there" is free. A path that cannot be read is treated as occupied.
    return !(err && (err.code === 'ENOENT' || err.code === 'ENOTDIR'))
  }
}

/**
 * The planned destinations that are already taken under `target`, relative to it: a file capture would
 * write, and a directory it would write into (an existing `probes/` is read whole by `probeProblems`,
 * so files left in it would be taken for the draft's). `[]` when every destination is free.
 */
function collisions(target, files) {
  const taken = new Set()
  for (const file of files) {
    const top = file.path.split(/[\\/]/)[0]
    if (top !== file.path && occupied(join(target, top))) taken.add(`${top}/`)
    else if (occupied(join(target, file.path))) taken.add(file.path)
  }
  return [...taken].sort()
}

/**
 * Draft a reviewer-replay case into a directory the caller named. Refuses, writing nothing and creating
 * no directory, on every cause the trajectory draft does and on an unreadable findings file, a commit
 * the repository does not hold, or nothing kept.
 *
 * @param {string} root repository root
 * @param {{review: string, base: string, head: string, outDir?: string, git?: Function, readStdin?: Function}} opts
 */
export function captureReview(root, opts = {}) {
  const base = { written: [], dir: null, provenance: null }
  try {
    const outDir = typeof opts.outDir === 'string' && opts.outDir.trim() ? opts.outDir.trim() : ''
    if (!outDir) return { ...refuse('no output directory was given'), ...base }
    const target = resolve(root || '.', outDir)
    if (insideSuite(root || '.', target)) {
      return {
        ...refuse(
          `${outDir} resolves inside ${EVAL_SUITE_DIR}/, and capture never writes into the suite — ` +
            'adding a case is a decision taken after reading the draft'
        ),
        ...base
      }
    }
    if (holdsCase(target)) return { ...refuse(`${outDir} already holds a case; capture refuses rather than overwrite one`), ...base }

    let input
    try {
      const raw = opts.review === '-' ? opts.readStdin() : readFileSync(resolve(root || '.', opts.review), 'utf8')
      input = JSON.parse(raw)
    } catch (err) {
      return { ...refuse(`the findings file ${opts.review} could not be read: ${messageOf(err)}`), ...base }
    }
    // A posted record (`settle answer-cut`) has a review record's shape and holds claims nobody
    // adjudicated: a grader drafted from one would pin a claim as a finding.
    if (input?.source === 'posted') {
      return { ...refuse(`the findings file ${opts.review} is a posted review's record: it holds claims nobody adjudicated, so no case is drafted from it`), ...base }
    }

    const draft = buildReviewDraft({
      input,
      findingsPath: opts.review === '-' ? '(stdin)' : opts.review,
      base: opts.base,
      head: opts.head,
      git: opts.git || gitIn(root || '.')
    })
    if (!draft.ok) return { ...draft, ...base }

    // Every destination is checked before the first write, so a refusal leaves the directory as it was.
    const taken = collisions(target, draft.files)
    if (taken.length) {
      return {
        ...refuse(`${outDir} already holds ${taken.join(', ')}; capture refuses rather than overwrite or mix with them, and wrote nothing`, taken),
        ...base
      }
    }

    const written = []
    for (const file of draft.files) {
      const path = join(target, file.path)
      mkdirSync(join(path, '..'), { recursive: true })
      writeFileSync(path, file.contents)
      if (file.mode) chmodSync(path, file.mode)
      written.push(path)
    }
    return { ok: true, reason: null, problems: [], written, dir: target, provenance: draft.provenance, notes: draft.notes }
  } catch (err) {
    return { ...refuse(`the draft could not be written: ${messageOf(err)}`), ...base }
  }
}

/**
 * The verb's flag handling, called by `cli/interlock`: which draft a set of flags asks for, and what it
 * needs. Returns `{ error }` for a flag problem (the CLI dies with it), else `{ result, text }`.
 *
 * @param {string} root repository root
 * @param {Record<string, string|boolean>} flags
 * @param {{stateHome?: () => string, readStdin?: Function, git?: Function}} io
 */
export function evalsCapture(root, flags, io = {}) {
  const word = key => (typeof flags[key] === 'string' ? flags[key] : '')
  const outDir = word('out')
  if (flags.review !== undefined && flags.run !== undefined) {
    return { error: 'evals capture: --review and --run are separate drafts; give one' }
  }
  let result
  if (flags.review !== undefined) {
    if (!word('review')) return { error: 'evals capture --review requires a findings file' }
    if (!outDir) return { error: 'evals capture requires --out <dir>' }
    if (!word('base') || !word('head')) return { error: 'evals capture --review requires --base <commit> and --head <commit>' }
    result = captureReview(root, { review: word('review'), base: word('base'), head: word('head'), outDir, git: io.git, readStdin: io.readStdin })
  } else {
    if (flags.base !== undefined || flags.head !== undefined) {
      return { error: 'evals capture: --base and --head belong to --review <file>; a --run draft reads neither' }
    }
    if (!word('run')) return { error: 'evals capture requires --run <runId>' }
    if (!outDir) return { error: 'evals capture requires --out <dir>' }
    result = captureCase(root, { stateHome: io.stateHome && io.stateHome(), runId: word('run'), taskId: word('task') || undefined, outDir })
  }
  return { result, text: formatCapture(result) }
}
