// The facts the change tier is read from (change record-the-tier-and-lane-a-change-would-take,
// design section 4). This module gathers; it holds no rule and writes nothing. The rule is
// `lib/change-tier.mjs`, which reads the object this returns.
//
// A facts object:
//   { basis, width, capabilities, tasks, sourceLines, sourceFiles, devopsPaths, humanPaths,
//     riskClass, paths, reasons }
// `width` is what `inspectChange` measured, or null. Every count is a number or null: a null
// is unknown and never 0, and `reasons` maps each unknown fact to why, in a sentence.
//
// Two bases. `planned` reads the paths `tasks.md` names (the shared spec-text rule, plus the
// root-level and extensionless infrastructure files that rule cannot see), with the review policy
// as committed at HEAD, before any diff exists. `diff` reads a gathered merge input. Both read the size of
// the source class and the always-human prefix test through the two helpers the merge
// signals read, so a tier and a verdict never count one diff two ways.
//
// Both functions catch everything: a fact that could not be read is null with a reason.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { inspectChange, resolveChange } from './artifacts.mjs'
import { sourceCountOf, touchedHumanPaths } from './merge-confidence.mjs'
import { readPolicyAt } from './merge-evidence.mjs'
import { canonicalizePath, classifyRisk } from './risk.mjs'
import { specMentionedPaths } from './spec-text.mjs'
import { classifySurface } from './surface.mjs'

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
const messageOf = err => (err && err.message) || String(err)

/** The ref the planned reading takes the review policy from (design D24). */
const PLANNED_POLICY_REF = 'HEAD'

const emptyFacts = basis => ({
  basis,
  width: null,
  capabilities: null,
  tasks: null,
  sourceLines: null,
  sourceFiles: null,
  devopsPaths: null,
  humanPaths: null,
  riskClass: null,
  paths: null,
  reasons: {
    width: null,
    sourceLines: null,
    sourceFiles: null,
    devopsPaths: null,
    humanPaths: null
  }
})

/** Each path once, on the canonical form, a path that cannot name a repository file left out. */
function canonicalOnce(paths) {
  const seen = new Set()
  const out = []
  for (const entry of Array.isArray(paths) ? paths : []) {
    const path = canonicalizePath(entry)
    if (!path || seen.has(path)) continue
    seen.add(path)
    out.push(path)
  }
  return out
}

// What `specMentionedPaths` leaves out. It reads `dir/name.ext` and nothing else, so a file at the
// repository root (`package.json`) and an extensionless one (`Dockerfile`, `services/api/Dockerfile`)
// were never counted, and a change naming them read as touching no infrastructure. A bare word is
// only a path when something says so, and here that is `classifySurface`'s infra verdict, the one
// list the devops signal already reads: no second list of file names lives in this module. The
// verdict alone would also take `docker-compose` (a command) and `dockerfiles` (a plural), so a
// name with no extension is taken only when it is exactly the container file's own name.
const BARE_NAME_RE = /(?:^|[\s`"'(\[])((?:[\w.@-]+\/)*[\w.@-]+)(?![\w.@/\\-])/gm
const EXTENSIONLESS_NAME = /^dockerfile$/i

/**
 * The infrastructure files `text` names that the shared path rule cannot see: a root-level file,
 * and a `Dockerfile` or a dotfile (`.env`) at any depth. First-seen order, a leading `./` stripped, a sentence's closing
 * full stop dropped. Ordinary prose words are never returned: each name must be one
 * `classifySurface` marks infrastructure.
 *
 * @param {unknown} text
 * @returns {string[]}
 */
export function infraNamesIn(text) {
  if (typeof text !== 'string' || !text) return []
  const out = []
  const re = new RegExp(BARE_NAME_RE.source, BARE_NAME_RE.flags)
  let m
  while ((m = re.exec(text))) {
    const path = m[1].replace(/^(\.\/)+/, '').replace(/\.+$/, '')
    if (!path || path.split('/').includes('..')) continue
    const name = path.slice(path.lastIndexOf('/') + 1)
    const nested = name !== path
    const dotfile = name.startsWith('.') && name.lastIndexOf('.') === 0 && name.length > 1
    const dotted = dotfile || name.lastIndexOf('.') > 0
    // `dir/name.ext` is the shared rule's to read; this adds only what it cannot (`config/.env`).
    if (nested && dotted && !dotfile) continue
    if (!dotted && !EXTENSIONLESS_NAME.test(name)) continue
    if (classifySurface([path]).files[0]?.infra !== true) continue
    out.push(path)
  }
  return out
}

/** Width, capabilities and tasks from an inspection that found the change; otherwise width null with why. */
function setWidth(facts, inspection, missing) {
  if (!inspection || inspection.exists === false) {
    facts.reasons.width = missing || 'the change directory does not exist, so there is no change to measure'
    return
  }
  facts.width = inspection.width
  facts.capabilities = inspection.width.capabilities
  facts.tasks = inspection.width.tasks
}

/** The paths-only risk class, or null when there is no path to classify. */
function riskOf(paths) {
  if (!paths || !paths.length) return null
  try {
    const result = classifyRisk({ changedPaths: paths }, { pathsOnly: true })
    return typeof result.riskClass === 'string' ? result.riskClass : null
  } catch {
    return null
  }
}

/** Devops paths: how many of `paths` `classifySurface` marks infrastructure. */
function setDevops(facts, paths, noPathReason) {
  if (!paths || !paths.length) {
    facts.reasons.devopsPaths = noPathReason
    return
  }
  facts.devopsPaths = classifySurface(paths).files.filter(f => f.infra).length
}

/**
 * Always-human paths: the prefix test the policy signal uses. Not established when there is no
 * path or no policy, and when the policy holds a problem and no path matched a prefix that was
 * read (the unread part of the list could have matched).
 */
function setHuman(facts, policy, policyReason, paths, noPathReason) {
  if (!paths || !paths.length) {
    facts.reasons.humanPaths = noPathReason
    return
  }
  if (!isObject(policy)) {
    facts.reasons.humanPaths = policyReason || 'the review policy could not be read'
    return
  }
  const hits = touchedHumanPaths(policy, paths).length
  const problems = (Array.isArray(policy.problems) ? policy.problems : []).filter(p => typeof p === 'string' && p)
  if (hits === 0 && problems.length) {
    facts.reasons.humanPaths = `the review policy holds a problem and no path matched a prefix that was read: ${problems.join('; ')}`
    return
  }
  facts.humanPaths = hits
}

/**
 * The reading taken before any diff exists (basis `planned`): the width of the change, the
 * paths its `tasks.md` names, and the review policy committed at HEAD. Source lines are not
 * established; source files are the named paths that are in the source class, so a test file
 * or a doc named as a pin does not count.
 *
 * @param {string} root
 * @param {string} name
 * @param {{ readAtRef?: Function }} [deps] the git reader the caller already holds
 */
export function factsFromChange(root, name, deps) {
  const facts = emptyFacts('planned')
  try {
    facts.reasons.sourceLines = 'a planned reading has no diff to count lines in'
    const inspection = typeof name === 'string' && name ? inspectChange(root, name) : null
    setWidth(facts, inspection, typeof name === 'string' && name ? null : 'no change is named')
    if (!facts.width) {
      const why = facts.reasons.width
      facts.reasons.sourceFiles = why
      facts.reasons.devopsPaths = why
      facts.reasons.humanPaths = why
      return facts
    }

    let tasksText = ''
    try {
      tasksText = readFileSync(join(inspection.path, 'tasks.md'), 'utf8')
    } catch (err) {
      tasksText = ''
      facts.reasons.devopsPaths = `tasks.md could not be read: ${messageOf(err)}`
    }
    const paths = canonicalOnce([...specMentionedPaths(tasksText), ...infraNamesIn(tasksText)])
    const noPath = facts.reasons.devopsPaths || 'tasks.md names no path'
    if (!paths.length) {
      facts.reasons.sourceFiles = noPath
      facts.reasons.devopsPaths = noPath
      facts.reasons.humanPaths = noPath
      return facts
    }
    facts.paths = paths
    facts.reasons.devopsPaths = null
    facts.riskClass = riskOf(paths)

    setDevops(facts, paths, noPath)
    const { policy, reason } = readPolicyAt(root, PLANNED_POLICY_REF, deps)
    setHuman(facts, policy, reason, paths, noPath)

    // The source class is told apart by the same helper the diff-shape signal reads, over
    // the named paths as rows with no line count.
    const counted = sourceCountOf({ files: paths.map(path => ({ path, lines: 0 })) }, policy)
    // With no policy the reader's own reason wins: the helper's names a base, and a planned reading has none.
    if (counted.files === null) facts.reasons.sourceFiles = (!policy && reason) || counted.reason || 'the source class cannot be told apart'
    else facts.sourceFiles = counted.files
  } catch (err) {
    facts.reasons.sourceFiles ||= `the reading failed: ${messageOf(err)}`
  }
  return facts
}

/**
 * The reading taken from a gathered merge input (basis `diff`): the diff, the review policy
 * and the changed paths, as the merge verdict reads them. The width comes from the change
 * itself, an archived one resolved as `interlock note match` resolves it, and is absent when
 * the name resolves to none.
 *
 * @param {string} root
 * @param {string | null} name
 * @param {object | undefined} input the object `gatherMergeEvidence` returns as `input`
 */
export function factsFromMergeInput(root, name, input) {
  const facts = emptyFacts('diff')
  try {
    if (typeof name !== 'string' || !name) {
      setWidth(facts, null, 'no change is named')
    } else {
      const resolved = resolveChange(root, name, { archived: true })
      if (resolved.error) setWidth(facts, null, resolved.error)
      else setWidth(facts, inspectChange(root, resolved.name, { dir: resolved.dir, archived: resolved.archived }))
    }

    const from = isObject(input) ? input : {}
    const diff = isObject(from.diff) ? from.diff : null
    const policy = isObject(from.reviewPolicy) ? from.reviewPolicy : null
    const policyReason = 'no review policy was read at the base'
    const given = Array.isArray(from.changedPaths) ? from.changedPaths : null
    const paths = given ? canonicalOnce(given) : null
    // The gather returns an empty list for a diff git could not read, so the list alone never
    // says that the diff is empty.
    const noPath = !given
      ? 'the merge input names no changed path'
      : !diff
        ? 'there is no diff to take the changed paths from'
        : typeof diff.nothingToDiff === 'string'
          ? diff.nothingToDiff
          : 'the diff changes no path'
    if (paths && paths.length) facts.paths = paths
    facts.riskClass = riskOf(paths)

    setDevops(facts, paths, noPath)
    setHuman(facts, policy, policyReason, paths, noPath)

    if (!diff) {
      facts.reasons.sourceLines = facts.reasons.sourceFiles = 'there is no diff to count'
    } else if (typeof diff.nothingToDiff === 'string') {
      facts.reasons.sourceLines = facts.reasons.sourceFiles = diff.nothingToDiff
    } else {
      const counted = sourceCountOf(diff, policy)
      if (counted.lines === null) facts.reasons.sourceLines = facts.reasons.sourceFiles = counted.reason
      else {
        facts.sourceLines = counted.lines
        facts.sourceFiles = counted.files
      }
    }
  } catch (err) {
    facts.reasons.sourceFiles ||= `the reading failed: ${messageOf(err)}`
  }
  return facts
}
