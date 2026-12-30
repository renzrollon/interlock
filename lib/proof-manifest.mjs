// The records of the settle tester (design "2" and "5", change settle-tester-proof): the
// session's look, the manifest (`interlock.proof/1`), the gate's state, the halt record and the
// strings the comment shows. Pure: it reads no file, and hashes and sizes are handed in.
//
// The manifest keeps its strings as given: it is a local file, and the next verbs open the paths
// in it. They are cleaned where they are shown.

import { identityOf } from './capture-recipes.mjs'
import { LIMITS } from './limits.mjs'
import { cleanShown } from './proof-scan.mjs'

export const PROOF_SCHEMA = 'interlock.proof/1'
export const HALT_SCHEMA = 'interlock.proof-halt/1'

const IMAGE = /\.(?:png|jpe?g|gif|webp)$/i
const TRANSCRIPT = /\.(?:txt|log)$/i
const RAW = /\.raw\.[^./]+$/i
// The types `scanFile` has no rule for, so they are not uploaded.
const NO_RULE = /\.(?:zip|key|gif|webp)$/i
const SEVERITIES = ['blocker', 'suggestion']
// What can end a line. The pull request's code chooses the name, and an upload line holds it.
const CONTROL = /[\p{Cc}\p{Zl}\p{Zp}]/u

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isText = v => typeof v === 'string' && v.trim() !== ''
const byPath = (a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
const list = v => (Array.isArray(v) ? v : [])

export function classOf(path) {
  return IMAGE.test(path) ? 'image' : TRANSCRIPT.test(path) ? 'transcript' : 'file'
}

/**
 * The images to look at, in path order, and those nobody will: past the bound, or with a name no
 * line can hold.
 */
export function lookList(artefacts) {
  const images = artefacts.filter(a => a.regular !== false && classOf(a.path) === 'image').sort(byPath)
  const look = images.filter(a => !CONTROL.test(a.path)).slice(0, LIMITS.maxProofLooks)
  return { look, notLooked: images.filter(a => !look.includes(a)) }
}

/** What is wrong with the session's record, one line each; none when it accounts for every image. */
export function checkFindings({ record, artefacts }) {
  if (!isObject(record)) return ['the record is not a JSON object']
  const problems = []
  for (const key of ['looked', 'unseen', 'checks', 'findings', 'owed']) {
    if (record[key] !== undefined && !Array.isArray(record[key])) problems.push(`${key} is not a list`)
  }
  const paths = new Set(artefacts.map(a => a.path))
  const accounted = new Set([...list(record.looked), ...list(record.unseen)])
  for (const { path } of lookList(artefacts).look) {
    if (!accounted.has(path)) problems.push(`${path} is in neither looked nor unseen`)
  }
  for (const path of list(record.looked)) if (list(record.unseen).includes(path)) problems.push(`${path} is in both looked and unseen`)
  for (const key of ['looked', 'unseen']) {
    for (const path of list(record[key])) if (!paths.has(path)) problems.push(`${key} names ${path}, which is no artefact`)
  }
  const rows = { checks: ['check', 'result'], findings: ['where', 'what', 'evidence'], owed: ['before', 'what'] }
  for (const [name, keys] of Object.entries(rows)) {
    list(record[name]).forEach((row, i) => {
      const wrong = []
      if (name === 'findings' && !SEVERITIES.includes(row?.severity)) wrong.push(`severity is not ${SEVERITIES.join(' or ')}`)
      for (const key of keys) if (!isText(row?.[key])) wrong.push(`${key} is empty`)
      if (wrong.length) problems.push(`${name}[${i}]: ${wrong.join(', ')}`)
    })
  }
  return problems
}

/** What says the tree record or a step's record belongs to another brief, one line each. */
export function checkRecords({ brief, trees, exec }) {
  const problems = []
  if (trees?.scratch !== brief.scratch) problems.push('the tree record is for another scratch directory')
  else if (trees.main?.head !== brief.head) problems.push('the tree record is for another head')
  for (const step of brief.steps) {
    const last = exec?.[step.id]?.at(-1)
    if (last && last.command !== step.command) problems.push(`the record of step ${step.id} is for another command`)
  }
  return problems
}

// ---------------------------------------------------------------------------
// The manifest
// ---------------------------------------------------------------------------

const lastOf = (exec, step) => exec?.[step.id]?.at(-1) ?? null

/** The directory a step ran in, as a reader knows it: under its tree, after a linked repository. */
function whereOf(step, brief) {
  const linked = /^l(\d+)-/.exec(step.id)
  const row = linked && list(brief.linked).find(l => l.n === Number(linked[1]))
  const base = row ? row.dir : brief.tree
  const cwd = String(step.cwd ?? '')
  const inside = base && cwd.startsWith(`${base}/`) ? cwd.slice(base.length + 1) : ''
  if (row) return inside ? `${row.repo}: ${inside}` : row.repo
  return inside || '.'
}

function gateRow(step, brief, exec) {
  const last = lastOf(exec, step)
  return {
    id: step.id,
    phase: step.phase,
    where: whereOf(step, brief),
    command: step.command,
    exitCode: last?.exitCode ?? null,
    durationMs: last?.durationMs ?? null,
    runs: exec?.[step.id]?.length ?? 0,
    state: !last ? 'not run' : last.exitCode === 0 ? 'passed' : 'failed',
    blocking: step.blocking === true,
    timedOut: last?.timedOut === true
  }
}

function gateStateOf(gate) {
  const blocking = gate.filter(g => g.blocking)
  if (blocking.some(g => g.state === 'failed')) return 'red'
  const passed = blocking.filter(g => g.state === 'passed').length
  if (!passed) return 'not run'
  return passed === blocking.length ? 'green' : 'incomplete'
}

function recipeState(recipe, brief, exec) {
  const row = { id: recipe.id, kind: recipe.kind, state: recipe.state, reason: recipe.reason ?? null, corrections: recipe.corrections ?? [] }
  if (recipe.state !== 'planned') return row
  for (const step of brief.steps.filter(s => s.phase === 'capture' && s.recipe === recipe.id)) {
    const last = lastOf(exec, step)
    if (last?.exitCode === 0) continue
    return { ...row, state: 'failed', reason: last ? `step ${step.id} exit ${last.exitCode}` : `step ${step.id} not run` }
  }
  return { ...row, state: 'captured' }
}

/** Why an artefact is not uploaded, or null. A transcript is shown and never uploaded. */
function leftOutOf(a, kind, { looked, recipe }) {
  if (a.regular === false) return 'not a regular file'
  if (a.leftOut) return a.leftOut
  if (kind === 'transcript') return a.utf8 === false ? 'not UTF-8 text' : null
  if (CONTROL.test(a.path)) return 'its name holds a control character'
  if (a.bytes > LIMITS.maxProofFileBytes) return `larger than the file bound (${a.bytes} bytes)`
  if (NO_RULE.test(a.path)) return 'the scan cannot read this type'
  if (kind === 'image' && !looked.has(a.path)) return 'nobody looked at it'
  if (recipe && recipe.state !== 'captured') return 'its recipe did not succeed'
  return null
}

function testCaseRow(tc, recipes, artefacts, looked) {
  const own = tc.recipe ? artefacts.filter(a => a.recipe === tc.recipe) : []
  const regular = own.filter(a => a.regular !== false)
  const row = { id: tc.id, title: tc.title, recipe: tc.recipe ?? null, artefacts: regular.map(a => a.id) }
  const recipe = recipes.find(r => r.id === tc.recipe)
  const unseen = regular.filter(a => a.class === 'image' && !looked.has(a.path)).length
  const reason = !tc.recipe
    ? 'the plan names no recipe for it'
    : !recipe
      ? `the profile has no recipe ${tc.recipe}`
      : recipe.state !== 'captured'
        ? (recipe.reason ?? `recipe ${recipe.id} ${recipe.state}`)
        : !regular.length
          ? 'its recipe left no artefact'
          : unseen
            ? `${unseen} image(s) nobody looked at`
            : regular.every(a => a.leftOut)
              ? `every file it left was left out: ${[...new Set(regular.map(a => a.leftOut))].join('; ')}`
              : recipe.corrections.length && !regular.some(a => a.class === 'image' && a.raw)
                ? 'no uncorrected render was kept'
                : null
  return { ...row, state: reason ? 'owed' : 'captured', reason }
}

/** The manifest (`interlock.proof/1`) of one pass, from records `checkRecords` accepted. */
export function buildManifest({ brief, trees, exec, artefacts, record, notChecked = [], at }) {
  const { look } = lookList(artefacts)
  const recorded = new Set(list(record.looked))
  const looked = new Set(look.map(a => a.path).filter(path => recorded.has(path)))
  const images = artefacts.filter(a => a.regular !== false && classOf(a.path) === 'image').length

  const recipes = list(brief.recipes).map(recipe => recipeState(recipe, brief, exec))
  const rows = [...artefacts].sort(byPath).map((a, i) => {
    const kind = classOf(a.path)
    const leftOut = leftOutOf(a, kind, { looked, recipe: recipes.find(r => r.id === a.recipe) })
    const upload = !leftOut && kind !== 'transcript'
    return {
      id: `a${i + 1}`,
      recipe: a.recipe,
      path: a.path,
      class: kind,
      raw: RAW.test(a.path),
      sha256: a.sha256 ?? null,
      bytes: a.bytes ?? null,
      upload,
      embed: upload && kind === 'image',
      leftOut,
      ...(a.regular === false ? { regular: false } : {})
    }
  })

  const gate = brief.steps.filter(s => s.phase === 'gate' || s.phase === 'linked-gate').map(s => gateRow(s, brief, exec))
  const tcs = list(brief.tcs).map(tc => testCaseRow(tc, recipes, rows, looked))
  const counts = { blocker: 0, suggestion: 0 }
  const main = trees.main

  return {
    schema: PROOF_SCHEMA,
    at,
    change: brief.change,
    platform: brief.platform,
    pr: brief.pr,
    head: brief.head,
    target: brief.target,
    baseSha: main.baseSha,
    mergeTree: main.mergeTree,
    sameAsHead: main.sameAsHead,
    behind: main.behind,
    // Where the records lay before a step ran: the platform's answers are redirected there.
    real: brief.real ?? null,
    linked: list(brief.linked).map(row => {
      const tree = list(trees.linked).find(t => t.n === row.n)
      return {
        url: row.url,
        repo: row.repo,
        head: row.head,
        target: row.target ?? null,
        baseSha: tree?.baseSha ?? null,
        mergeTree: tree?.mergeTree ?? null,
        state: tree?.state === 'tested' ? 'tested' : 'not tested',
        // Merged with no gate of its own and no mount, nothing ran in it.
        gated: Boolean(row.mount) || brief.steps.some(s => s.phase === 'linked-gate' && s.id.startsWith(`l${row.n}-`)),
        reason: tree?.reason ?? row.reason ?? null
      }
    }),
    gate,
    gateState: gateStateOf(gate),
    recipes,
    tcs,
    artefacts: rows,
    looked: looked.size,
    notLooked: images - looked.size,
    checks: list(record.checks).map(({ check, result }) => ({ check, result })),
    findings: list(record.findings).map(({ severity, where, what, evidence }) => ({
      id: `${severity === 'blocker' ? 'B' : 'S'}${++counts[severity]}`,
      severity,
      where,
      what,
      evidence
    })),
    // The session's rows come first, so each keeps its place in the record.
    owed: [
      ...list(record.owed).map(({ before, what }) => ({ before, what, source: 'session' })),
      ...tcs.filter(tc => tc.state === 'owed').map(tc => ({ before: 'merging', what: `${tc.id} ${tc.title} — ${tc.reason}`, source: 'capture', tc: tc.id }))
    ],
    notRun: list(brief.notRun),
    privacy: {
      scanned: rows.filter(a => a.regular !== false && a.class !== 'transcript' && !NO_RULE.test(a.path)).length,
      hits: 0,
      notChecked: [...notChecked]
    },
    comment: null
  }
}

/** The record a verb leaves when it halts the tester. The line is posted later, so it is cleaned. */
export function haltRecord({ brief, by, line, home, at }) {
  const { change, platform, pr, head, target } = brief
  return { schema: HALT_SCHEMA, at, change, platform, pr, head, target, by, line: cleanShown(line, { home }).text }
}

// ---------------------------------------------------------------------------
// What the comment shows
// ---------------------------------------------------------------------------

/**
 * Takes the repositories of the pull requests this manifest names out of a text, before the git user
 * name is looked for in it. The comment shows where each pull request is, and its owner's name is
 * often the user name of whoever runs the tester.
 */
export function withoutRepositories(manifest) {
  const idOf = pr => (pr?.host && pr.project ? `${pr.host}/${pr.project}` : null)
  const named = list(manifest.notRun).map(row => identityOf(row.what)).filter(found => found && found.number !== null)
  const ids = [idOf(manifest.pr), ...list(manifest.linked).flatMap(l => [l.repo, idOf(identityOf(l.url))]), ...named.map(idOf)].filter(isText)
  if (!ids.length) return text => text
  // The longest first, so that one project whose path begins with another's goes whole.
  const spelled = [...new Set(ids)].sort((a, b) => b.length - a.length).map(id => id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const pattern = new RegExp(`(?:${spelled.join('|')})(?![\\p{L}\\p{N}_-])`, 'giu')
  return text => text.replace(pattern, '/')
}

/**
 * `[{ place, text }]` of every string the comment shows that the CLI did not compute, the pull
 * requests' own URLs apart. A place is where the string stands in the manifest.
 */
export function shownStrings(manifest, transcripts = {}) {
  const own = new Set([manifest.pr?.url, ...list(manifest.linked).map(l => l.url)])
  const shown = []
  const add = (place, text) => {
    if (isText(text) && !own.has(text)) shown.push({ place, text })
  }
  add('change', manifest.change)
  add('target', manifest.target)
  const rows = {
    linked: ['repo', 'target', 'reason'],
    gate: ['where', 'command'],
    recipes: ['id', 'reason'],
    tcs: ['id', 'title', 'recipe', 'reason'],
    artefacts: ['path', 'leftOut'],
    checks: ['check', 'result'],
    findings: ['where', 'what', 'evidence'],
    owed: ['before', 'what'],
    notRun: ['what', 'why']
  }
  for (const [name, keys] of Object.entries(rows)) {
    list(manifest[name]).forEach((row, i) => {
      for (const key of keys) add(`${name}[${i}].${key}`, row[key])
    })
  }
  list(manifest.artefacts).forEach((a, i) => add(`artefacts[${i}] transcript`, transcripts[a.id]))
  return shown
}
