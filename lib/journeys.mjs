// Journeys: requirements of a `journeys` capability whose scenarios list numbered
// steps, each step citing the living requirements that govern it. Pure: text in,
// plain structures out. It reads requirement blocks, sections and RENAMED pairs
// from `parseSpec` and adds only the step and cite lines inside each scenario.
// Change `check-journeys-against-living-requirements`, design sections 2 to 6.

import { parseSpec, requirementKey } from './spec-text.mjs'

const DISPLAY_BOUND = 200
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]+/g
/** One line of text with control characters and backticks removed. */
const clean = text => String(text ?? '').replace(CONTROL, ' ').replace(/`/g, '').replace(/\s+/g, ' ').trim()
const cut = text => (text.length > DISPLAY_BOUND ? `${text.slice(0, DISPLAY_BOUND - 1).trimEnd()}…` : text)
const show = text => cut(clean(text))

const FENCE = /^\s*(```|~~~)/
const STEP = /^\s*\d+[.)]\s+/
const CITE = /^\s*[-*+]\s+\*\*Cites:\*\*\s*(.*?)\s*$/
const SEPARATOR = /(?:^|\s)(?:›|>)(?=\s|$)/

/**
 * True for the capability `journeys` and for one under `journeys/`.
 * @param {unknown} capability
 * @returns {boolean}
 */
export function isJourneyCapability(capability) {
  return typeof capability === 'string' && (capability === 'journeys' || (capability.startsWith('journeys/') && capability.length > 'journeys/'.length))
}

/** Split a cite's text at its first separator, or say why it cannot be. */
function splitCite(rest) {
  const m = SEPARATOR.exec(rest)
  if (!m) return { reason: 'no separator' }
  const capability = rest.slice(0, m.index).trim()
  const heading = rest.slice(m.index + m[0].length).trim()
  if (!capability || !heading) return { reason: 'empty side' }
  return { capability, heading }
}

/**
 * Read a living or delta spec's journeys.
 *
 * @param {string} text
 * @returns {{
 *   journeys: Array<{ heading: string, key: string, section: string|null, line: number,
 *     paths: Array<{ title: string, line: number,
 *       steps: Array<{ step: number, line: number,
 *         cites: Array<{ capability: string, heading: string, key: string, line: number }> }> }> }>,
 *   renamed: Array<{ from: string, to: string }>,
 *   malformed: Array<{ line: number, reason: string, journey: string }>
 * }}
 */
export function parseJourneys(text) {
  const spec = parseSpec(text)
  const malformed = []
  const journeys = spec.requirements.map(req => {
    const scenarioAt = new Map(req.scenarios.map(s => [s.line, s.title]))
    const paths = []
    let path = null
    let step = null
    let inFence = false
    const lines = req.text.split('\n')
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const lineNo = req.line + i
      if (FENCE.test(line)) {
        inFence = !inFence
        continue
      }
      if (inFence) continue
      if (!inFence && scenarioAt.has(lineNo)) {
        path = { title: scenarioAt.get(lineNo), line: lineNo, steps: [] }
        paths.push(path)
        step = null
        continue
      }
      const cite = line.match(CITE)
      if (cite) {
        if (!path) {
          malformed.push({ line: lineNo, reason: 'outside every path', journey: req.heading })
        } else if (!step) {
          malformed.push({ line: lineNo, reason: 'no step above it', journey: req.heading })
        } else {
          const parts = splitCite(cite[1])
          if (parts.reason) malformed.push({ line: lineNo, reason: parts.reason, journey: req.heading })
          else step.cites.push({ capability: parts.capability, heading: parts.heading, key: requirementKey(parts.heading), line: lineNo })
        }
        continue
      }
      if (path && STEP.test(line)) {
        step = { step: path.steps.length + 1, line: lineNo, cites: [] }
        path.steps.push(step)
      }
    }
    return { heading: req.heading, key: req.key, section: req.section, line: req.line, paths }
  })
  return { journeys, renamed: spec.renamed, malformed }
}

/**
 * The sorted, unique capabilities the cites of these spec texts name.
 * @param {string[]} texts
 * @returns {string[]}
 */
export function citedCapabilities(texts) {
  const out = new Set()
  for (const text of texts ?? []) {
    for (const j of parseJourneys(text).journeys) {
      for (const p of j.paths) for (const s of p.steps) for (const c of s.cites) out.add(c.capability)
    }
  }
  return [...out].sort()
}

/**
 * The cites of the journeys in force, resolved against the living specs or
 * against a change.
 *
 * @param {{
 *   journeys: Array<{ capability: string, file: string, text: string }>,
 *   specs: Record<string, string|null>,
 *   others: Array<{ change: string, capability: string, text: string|null }>,
 *   unread: Array<{ file: string, reason: string }>,
 *   change: null | { name: string, deltas: Array<{ capability: string, file: string, text: string }> }
 * }} input
 * @returns {{ block: object, problems: string[] }}
 */
export function checkJourneys(input) {
  const journeysIn = input?.journeys ?? []
  const specs = input?.specs ?? {}
  const others = input?.others ?? []
  const unread = (input?.unread ?? []).map(u => ({ ...u }))
  const change = input?.change ?? null
  const deltas = change?.deltas ?? []

  // The journeys in force -------------------------------------------------
  /** @type {Array<{ capability: string, file: string, j: any, written: boolean, edited: string|null, malformed: any[] }>} */
  let force = []
  for (const src of journeysIn) {
    const p = parseJourneys(src.text)
    for (const j of p.journeys) {
      force.push({
        capability: src.capability,
        file: src.file,
        j,
        written: false,
        edited: null,
        malformed: p.malformed.filter(m => m.journey === j.heading).map(m => ({ file: src.file, line: m.line, reason: m.reason }))
      })
    }
  }
  const removed = []
  const journeyDeltas = deltas.filter(d => isJourneyCapability(d.capability))
  for (const d of journeyDeltas) {
    const p = parseJourneys(d.text)
    const own = (j, section) => ({
      capability: d.capability,
      file: d.file,
      j,
      written: true,
      edited: section,
      malformed: p.malformed.filter(m => m.journey === j.heading).map(m => ({ file: d.file, line: m.line, reason: m.reason }))
    })
    for (const pair of p.renamed) {
      const e = force.find(x => x.capability === d.capability && x.j.key === pair.from)
      if (e) {
        e.j = { ...e.j, heading: pair.to, key: pair.to }
        e.edited = 'renamed'
      }
    }
    for (const j of p.journeys.filter(x => x.section === 'REMOVED')) {
      const at = force.findIndex(x => x.capability === d.capability && x.j.key === j.key)
      if (at >= 0) {
        removed.push({ capability: d.capability, journey: force[at].j.heading })
        force.splice(at, 1)
      }
    }
    for (const j of p.journeys.filter(x => x.section === 'MODIFIED')) {
      const at = force.findIndex(x => x.capability === d.capability && x.j.key === j.key)
      if (at >= 0) {
        const prior = force[at].edited
        force[at] = { ...own(j, prior ?? 'modified'), edited: prior ?? 'modified' }
      } else force.push(own(j, 'modified'))
    }
    for (const j of p.journeys.filter(x => x.section === 'ADDED')) force.push(own(j, 'added'))
  }

  const present =
    journeysIn.length > 0 ||
    journeyDeltas.length > 0 ||
    unread.some(u => isJourneyCapability(capabilityFromFile(u.file)))

  const block = {
    checked: true,
    reason: null,
    present,
    count: 0,
    cites: 0,
    uncited: 0,
    rows: [],
    touched: [],
    malformed: [],
    unread: [],
    lines: []
  }
  if (!present) return { block, problems: [] }

  // Resolution ------------------------------------------------------------
  const parsed = new Map()
  const specOf = text => {
    if (!parsed.has(text)) parsed.set(text, parseSpec(text))
    return parsed.get(text)
  }
  const heldLiving = (capability, key) => {
    const text = specs[capability]
    return typeof text === 'string' && specOf(text).requirements.some(r => r.key === key)
  }
  const addsOf = (text, key) => {
    const s = specOf(text)
    return s.requirements.some(r => r.section === 'ADDED' && r.key === key) || s.renamed.some(r => r.to === key)
  }
  const deltaOf = capability => deltas.filter(d => d.capability === capability).map(d => specOf(d.text))

  /** `null` withholds the row. */
  const resolve = cite => {
    const { capability, key } = cite
    if (Object.hasOwn(specs, capability) && specs[capability] === null) return null
    const held = heldLiving(capability, key)
    if (change) {
      const ds = deltaOf(capability)
      if (held) {
        if (ds.some(s => s.requirements.some(r => r.section === 'REMOVED' && r.key === key))) return { status: 'orphaned', to: null, changes: [] }
        const rn = ds.flatMap(s => s.renamed).find(r => r.from === key)
        if (rn) return { status: 'renamed', to: rn.to, changes: [] }
        if (ds.some(s => s.requirements.some(r => r.section === 'MODIFIED' && r.key === key))) return { status: 'modified', to: null, changes: [] }
        return { status: 'ok', to: null, changes: [] }
      }
      if (ds.some(s => s.requirements.some(r => r.section === 'ADDED' && r.key === key) || s.renamed.some(r => r.to === key))) {
        return { status: 'ok', to: null, changes: [] }
      }
    } else if (held) return { status: 'ok', to: null, changes: [] }
    const adding = others.filter(o => o.capability === capability && typeof o.text === 'string' && addsOf(o.text, key)).map(o => o.change)
    if (adding.length) return { status: 'pending', to: null, changes: [...new Set(adding)] }
    if (others.some(o => o.capability === capability && o.text === null)) return null
    return { status: 'broken', to: null, changes: [] }
  }

  const rows = []
  const entries = [] // problem entries with their place, to order them
  const touched = []
  let elsewhere = 0
  for (const e of force) {
    block.count++
    const touchedSteps = []
    let malformedHere = e.malformed
    for (const path of e.j.paths) {
      for (const step of path.steps) {
        if (step.cites.length === 0) block.uncited++
        for (const cite of step.cites) {
          block.cites++
          const r = resolve(cite)
          if (!r || r.status === 'ok') continue
          const problem = change !== null && (r.status === 'orphaned' || r.status === 'renamed' || (r.status === 'broken' && e.written))
          const row = {
            capability: e.capability,
            journey: e.j.heading,
            path: path.title,
            step: step.step,
            file: e.file,
            line: cite.line,
            cites: { capability: cite.capability, heading: cite.heading },
            status: r.status,
            to: r.status === 'renamed' ? r.to : null,
            changes: r.changes,
            problem
          }
          rows.push(row)
          if (problem) entries.push({ file: e.file, line: cite.line, text: `journey cite ${r.status}: ${place(row)}${r.status === 'renamed' ? `, now ${show(r.to)}` : ''}` })
          if (change && ['modified', 'orphaned', 'renamed'].includes(r.status)) {
            if (!touchedSteps.some(t => t.path === path.title && t.step === step.step)) touchedSteps.push({ path: path.title, step: step.step })
          }
          if (change && r.status === 'broken' && !e.written) elsewhere++
        }
      }
    }
    block.malformed.push(...malformedHere)
    if (change) {
      if (e.written) for (const m of malformedHere) entries.push({ file: m.file, line: m.line, text: `journey cite malformed: ${show(m.reason)}` })
      else elsewhere += malformedHere.length
      if (e.edited || touchedSteps.length) {
        touched.push({ capability: e.capability, journey: e.j.heading, edited: e.edited, steps: touchedSteps })
      }
    }
  }
  if (change) for (const r of removed) touched.push({ ...r, edited: 'removed', steps: [] })

  const byPlace = (a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line)
  rows.sort(byPlace)
  entries.sort(byPlace)
  block.rows = rows
  block.touched = touched
  block.unread = unread
  const problems = entries.map(e => `${e.text} — ${e.file}:${e.line}`)

  // Lines -----------------------------------------------------------------
  const lines = []
  for (const t of touched) {
    const parts = []
    if (t.edited) parts.push(`${t.edited} by this change`)
    const byPath = new Map()
    for (const s of t.steps) byPath.set(s.path, [...(byPath.get(s.path) ?? []), s.step])
    for (const [p, steps] of byPath) parts.push(`${show(p)}, step${steps.length > 1 ? 's' : ''} ${steps.join(', ')}`)
    lines.push(`JOURNEY TOUCHED: ${show(t.capability)} › ${show(t.journey)}: ${parts.join('; ')}`)
  }
  for (const r of rows.filter(x => x.status === 'pending')) {
    lines.push(`JOURNEY PENDING: ${place(r)} waits for ${r.changes.map(show).join(', ')} — ${show(r.file)}:${r.line}`)
  }
  if (change) {
    if (elsewhere > 0) {
      lines.push(`JOURNEY BROKEN: ${elsewhere} broken or malformed cite(s) in journeys this change does not write; run interlock drift`)
    }
  } else {
    for (const r of rows.filter(x => x.status === 'broken')) lines.push(`JOURNEY BROKEN: ${place(r)} — ${show(r.file)}:${r.line}`)
    for (const m of block.malformed) lines.push(`JOURNEY MALFORMED: ${show(m.reason)} — ${show(m.file)}:${m.line}`)
  }
  for (const u of unread) lines.push(`JOURNEY UNREAD: ${show(u.file)} (${show(u.reason)}); its cites were not checked`)
  block.lines = lines

  return { block, problems }
}

/** `<journey capability> › <journey> (<path>, step <n>) cites <capability> › <heading>` */
function place(r) {
  return `${show(r.capability)} › ${show(r.journey)} (${show(r.path)}, step ${r.step}) cites ${show(r.cites.capability)} › ${show(r.cites.heading)}`
}

/** The capability a spec file path belongs to, read off `.../specs/<cap>/spec.md`. */
function capabilityFromFile(file) {
  const m = String(file ?? '').replace(/\\/g, '/').match(/(?:^|\/)specs\/(.+)\/spec\.md$/)
  return m ? m[1] : null
}
