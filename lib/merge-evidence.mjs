// The merge-confidence gather and the run's evidence file.
//
// `lib/merge-confidence.mjs` is pure: it takes one plain object and never reads
// a file. Something has to assemble that object, and it used to be assembled
// inline by `interlock merge-confidence`. A ship run's close needs the same
// object, and two assemblers of one shape drift — the drift would show as two
// verdicts for one change. So the assembly lives here, once, and both callers
// reach it (design D1 of complete-and-record-the-merge-verdict).
//
// WHAT IT READS. From the working tree: the change and its artifacts, the
// decision ledger, the delta checklist, drift (unarchived changes and broken
// citations only — the aging tier costs one `git log` per spec and no signal
// reads it), the living list and, when no base is named, the living text. From
// the base: the review policy, the living text the list is built from, and the
// living specs the diff changed. Git is reached ONLY through `deps`
// (`diffShape`, `nameStatus`, `listFiles`, `readAtRef`, and `gitText` for the
// one batched read of every living spec the cited selection scans), each taking the root
// first, so the module is testable without a repository and a caller with no
// git still gets an answer.
//
// DEGRADATION IS SPOKEN. A `deps` function that is absent, or that throws, never
// ends the gather: the fact that needed it stays null — which the signal reads
// as unobserved, never green — and one note per function says what could not be
// read and why. The caller speaks the notes: the command on standard error, the
// close in its degradation block.
//
// THE EVIDENCE FILE. What only a run observed (the adjudicated review, the final
// verdict, the handoff counts, the coverage figures, the run record) is written
// by the close to `.claude/ship/merge-confidence.json` and read back by
// `interlock merge-confidence --run`. It is evidence about the commit that run
// made and about nothing else (design D9), so `readRunEvidence` refuses a file
// for another commit, another change, or a run that made no commit. It is also
// evidence about one DIFF: a run reviews from its start commit to the commit it
// made, so when the caller names the base under assessment the file is used only
// when that is where the run started (design D8 of
// label-and-harden-the-merge-verdict). The assessment recorded beside the
// evidence is for a reader of the file and is never returned as an input.

import { existsSync, readFileSync, statSync } from 'node:fs'
import { join, relative } from 'node:path'
import { inspectChange, readLivingSpecs, resolveChange } from './artifacts.mjs'
import { buildChecklist, buildLivingChecklist } from './conformance.mjs'
import { detectStaleSpecs, detectUnarchived, livingSpecEdges, readGraphAt } from './drift.mjs'
import { readLedger, summarize as summarizeLedger } from './ledger.mjs'
import { LIMITS } from './limits.mjs'
import { addedNames, classifyDependencyPath } from './manifest-diff.mjs'
import { assembleDomainContext, citedSelectionInputs, selectDomainCapabilities } from './prompts/domain-context.mjs'
import { REVIEW_POLICY_FILE, composePolicy, parseReviewPolicy, readReviewPolicy, sectionOfProblem } from './review-core.mjs'
import { PINNED_DIFF } from './review-scope.mjs'
import { canonicalizePath, isTestPath } from './risk.mjs'
import { checkEvidence } from './run-evidence.mjs'
import { specCoverageFacts } from './spec-coverage.mjs'
import { capabilityOf } from './spec-text.mjs'
import { isFixturePath, parseTestDiff } from './test-diff.mjs'

/** The identifier a run's evidence file carries. A reader refuses any other. */
export const RUN_EVIDENCE_SCHEMA = 'interlock.merge-evidence/1'

/** The inputs only a caller can hand in, in the order the input object lists them. */
const SUPPLIED_KEYS = Object.freeze(['review', 'verify', 'handoff', 'pipeline', 'coverage', 'run', 'probe', 'proof'])

/** The evidence a run's file carries: the supplied inputs a run can observe (never the pipeline). */
const RUN_EVIDENCE_KEYS = Object.freeze(['review', 'verify', 'handoff', 'coverage', 'run'])

/** The run-evidence entries that describe one tree, and so are not carried to a descendant head. */
const TREE_BOUND_KEYS = Object.freeze(['review', 'verify', 'handoff', 'coverage'])

/** Where a repository's graph lives when the caller names no other. */
const GRAPH_FILE = join('.claude', 'graph', 'graph.json')

/** A living spec, on the canonical path form. Only these are read as specs. */
const LIVING_SPEC_PATH = /^openspec\/specs\/.+\/spec\.md$/

const livingSpecPathOf = capability => `openspec/specs/${capability}/spec.md`

const isObject = value => !!value && typeof value === 'object' && !Array.isArray(value)
const strings = value => (Array.isArray(value) ? value.filter(v => typeof v === 'string' && v) : [])
const messageOf = err => (err && err.message) || String(err)

/**
 * What each git function is needed for, as a note names it. One note per
 * function however many reads failed: three unreadable files at one unreachable
 * base are one fact, not three.
 */
const DEP_WHAT = Object.freeze({
  diffShape: () => 'the diff against the base',
  nameStatus: () => 'spec coverage: the files the diff adds, edits and deletes',
  listFiles: () => 'spec coverage: the tracked files at the head',
  // Each use names its side. A use that names none is read at the base; the
  // dependency manifests are read at the head too, and say which (B9).
  readAtRef: uses =>
    `files at a commit (${[...uses].map(u => (/ at the (?:base|head)$/.test(u) ? u : `${u} at the base`)).join(', ')})`,
  // Only reads made through `call` reach here: the test diff (flag-weakened-tests-at-merge,
  // D26). The living-spec reader takes `raw('gitText')` and says its own failures.
  gitText: uses => [...uses].join(', ')
})

/**
 * Calls into `deps` that never throw, and the notes for the ones that could not
 * answer. `call(name, use, ...args)` returns `{ value }` or `{ failed: true }`.
 */
function gitThrough(deps) {
  const source = isObject(deps) ? deps : {}
  /** dep name -> { reason, uses } for every function that was absent or threw. */
  const failures = new Map()
  /** What a reader that handles its own failures could not read, said after the dep notes. */
  const own = []
  const fail = (name, use, reason) => {
    if (!failures.has(name)) failures.set(name, { reason, uses: new Set() })
    failures.get(name).uses.add(use)
    return { failed: true }
  }
  const through = (name, use, args, bounded) => {
    if (typeof source[name] !== 'function') {
      return fail(name, use, `no ${name} function was supplied, so this caller has no means of reading it`)
    }
    try {
      return { value: source[name](...args) }
    } catch (err) {
      // A read its caller bounded, stopped at that bound, is an answer and not a failure.
      if (bounded && err && err.code === 'ENOBUFS') return { over: true }
      return fail(name, use, messageOf(err))
    }
  }
  return {
    call: (name, use, ...args) => through(name, use, args, false),
    /** As `call`, for a read given a byte bound in its last argument: `{ over: true }` when the dep stopped there. */
    bounded: (name, use, ...args) => through(name, use, args, true),
    /** The dep itself, or undefined, for a reader that catches and says its own failures. */
    raw: name => (typeof source[name] === 'function' ? source[name] : undefined),
    note: (what, reason) => own.push({ what, reason }),
    /** The reason the first failed call of a dep gave. */
    reasonOf: name => (failures.has(name) ? failures.get(name).reason : ''),
    notes() {
      const out = []
      for (const name of Object.keys(DEP_WHAT)) {
        const failure = failures.get(name)
        if (failure) out.push({ what: DEP_WHAT[name](failure.uses), reason: failure.reason })
      }
      return [...out, ...own]
    }
  }
}

/** One working-tree file: `{ text }`, `{ absent: true }` or `{ error }`; never throws. */
function readWorking(root, relative) {
  const path = join(root, relative)
  try {
    if (!existsSync(path)) return { absent: true }
    return { text: readFileSync(path, 'utf8') }
  } catch (err) {
    return { error: messageOf(err) }
  }
}

/**
 * Where a resolved change is read from: `inspectChange`'s options. An active
 * change takes the default `openspec/changes/<name>`; an archived one its
 * archived directory, so its files are read from there.
 */
const locationOf = resolved =>
  resolved && resolved.archived ? { dir: resolved.dir, archived: true } : {}

/** A change's artifacts as text, keyed as `lib/risk.mjs` and the checklist read them. */
function readChangeArtifacts(root, change, at = {}) {
  const info = inspectChange(root, change, at)
  const artifacts = {}
  for (const name of info.present) artifacts[name] = readFileSync(join(info.path, name), 'utf8')
  for (const rel of info.specFiles) {
    const path = join(info.path, 'specs', rel)
    if (existsSync(path)) artifacts[join('specs', rel)] = readFileSync(path, 'utf8')
  }
  return artifacts
}

/**
 * A change's capabilities: the capability each delta spec belongs to, through
 * `capabilityOf`, the one derivation domain selection and the spec audit share.
 */
function capabilitiesOf(root, change, at = {}) {
  return inspectChange(root, change, at).specFiles.map(rel => capabilityOf(rel)).filter(Boolean)
}

/** The working tree's `REVIEW.md` as text plus its parsed policy, or null when absent. */
function workingPolicyCopy(root) {
  const path = join(root, REVIEW_POLICY_FILE)
  if (!existsSync(path)) return null
  let text = ''
  try {
    if (statSync(path).size <= LIMITS.maxReviewPolicyBytes) text = readFileSync(path, 'utf8')
  } catch {
    // `readReviewPolicy` reports an unreadable file as a problem.
  }
  return { text, policy: readReviewPolicy(root) }
}

/**
 * The always-human-review list, read from the base as a hosting platform reads
 * CODEOWNERS from the base branch, with the working copy compared against it.
 * Null when the base copy could not be reached at all: an unread policy is
 * unobserved, never an empty list.
 */
function reviewPolicyAtBase(root, base, git) {
  const read = git.call('readAtRef', REVIEW_POLICY_FILE, root, base, REVIEW_POLICY_FILE, {
    maxBytes: LIMITS.maxReviewPolicyBytes
  })
  if (read.failed) return null
  const at = isObject(read.value) ? read.value : {}
  let committed = null
  // The problem raised here when the base copy was not parsed at all: no list
  // in it can be trusted, the counts-as-source list included.
  const unparsed = []
  if (typeof at.text === 'string') {
    committed = { text: at.text, policy: parseReviewPolicy(at.text) }
  } else if (!at.absent) {
    const policy = parseReviewPolicy('')
    unparsed.push(
      at.tooLarge
        ? `${REVIEW_POLICY_FILE} is ${at.size} bytes, over the ${LIMITS.maxReviewPolicyBytes}-byte scan ` +
            `cap — not parsed; review proceeds under default policy`
        : `${REVIEW_POLICY_FILE} at ${base} could not be read: the reader returned nothing`
    )
    policy.problems.push(...unparsed)
    committed = { text: '', policy }
  }
  const policy = composePolicy({ working: workingPolicyCopy(root), base: committed, ref: base })
  // Only the base copy's problems, told apart by the section that produced
  // them: an unreadable committed always-human-review section is what the
  // human-paths signal names; a Do Not Report slip is not its business, a
  // Counts as Source problem is the size signal's alone, and an artifact-section
  // problem is the artifact gate's advice, never a merge signal (D27).
  const baseProblems = committed ? committed.policy.problems : []
  const problems = baseProblems.filter(p => {
    const section = sectionOfProblem(p)
    return section !== 'exclusions' && section !== 'source' && section !== 'artifact'
  })
  const sourceProblems = [...baseProblems.filter(p => sectionOfProblem(p) === 'source'), ...unparsed]
  return {
    ref: base,
    humanPaths: policy.humanPaths,
    problems,
    sourcePaths: policy.sourcePaths,
    sourceProblems,
    differsFromBase: policy.differsFromBase
  }
}

/**
 * The review policy as committed at `ref`, through the reader the gather uses and no
 * other: `{ policy, reason }`. The policy is the one `gatherMergeEvidence` puts on its
 * input (the lists are the base copy's; a working copy is not read for them), and
 * `reason` is null. When the file at `ref` could not be reached at all, `policy` is null
 * and `reason` says why: an unread policy is unknown, never an empty list. A commit with
 * no `REVIEW.md` is the empty policy. Never throws.
 *
 * @param {string} root
 * @param {string} ref
 * @param {{ readAtRef?: Function }} [deps]
 * @returns {{ policy: object | null, reason: string | null }}
 */
export function readPolicyAt(root, ref, deps) {
  const git = gitThrough(deps)
  let policy = null
  try {
    policy = reviewPolicyAtBase(root, ref, git)
  } catch (err) {
    return { policy: null, reason: `${REVIEW_POLICY_FILE} at ${ref} could not be read: ${messageOf(err)}` }
  }
  if (policy) return { policy, reason: null }
  const note = git.notes()[0]
  return { policy: null, reason: `${REVIEW_POLICY_FILE} at ${ref} could not be read${note ? `: ${note.reason}` : ''}` }
}

/**
 * The living list (design D5): the selection and bounded text the `domain`
 * reviewer is given, turned into locations by `buildLivingChecklist`. The living
 * text is read from the base when one is named and from the working tree
 * otherwise. Null when a base read it needed could not be made — a list built
 * from half the text would count the wrong denominator.
 */
function gatherLiving(root, { name, dir, changedPaths, base, graphPath, git }) {
  const readLiving = capability => {
    const relative = livingSpecPathOf(capability)
    if (!base) return readWorking(root, relative)
    const read = git.call('readAtRef', 'the living requirements', root, base, relative)
    if (read.failed) return { failed: true }
    return isObject(read.value) ? read.value : { error: 'the reader returned nothing' }
  }

  const graph = readGraphAt(graphPath || join(root, GRAPH_FILE))
  const edges = Array.isArray(graph.links) ? livingSpecEdges(graph) : null

  // Declared: a capability the change's delta specs modify that has a living spec.
  const living = {}
  const declared = []
  let specFiles = []
  if (name) {
    try {
      specFiles = inspectChange(root, name, dir ? { dir } : {}).specFiles
    } catch {
      // A change that cannot be inspected declares nothing.
    }
  }
  for (const rel of specFiles) {
    const capability = capabilityOf(rel)
    if (!capability || declared.includes(capability)) continue
    const read = readLiving(capability)
    if (read.failed) return null
    if (typeof read.text === 'string') {
      living[capability] = read.text
      declared.push(capability)
    }
  }

  // A changed source file the graph does not hold selects the capability whose
  // living spec cites it (design D6), as the CLI verb and the run select. Every
  // living spec is read in one pass at the base (two git calls, not three per spec).
  const cited = edges
    ? citedSelectionInputs({
        graph,
        changedPaths,
        readAll: () => readLivingSpecs(root, base, { gitText: git.raw('gitText') })
      })
    : {}
  const selection = selectDomainCapabilities({ changedPaths, edges, graphReason: graph.reason, declared, ...cited })
  if (selection.citedUnread) git.note('the living specs the domain selection scans for citations', selection.citedUnread)
  const source = base ? `base ${base}` : 'the working tree'
  if (!selection.capabilities.length) return buildLivingChecklist({ selection, assembled: { source } })

  const deltas = {}
  for (const { capability } of selection.capabilities) {
    if (!(capability in living)) {
      const read = readLiving(capability)
      if (read.failed) return null
      if (typeof read.text === 'string') living[capability] = read.text
    }
    if (name) {
      const delta = readWorking(root, `${dir || `openspec/changes/${name}`}/specs/${capability}/spec.md`)
      if (typeof delta.text === 'string') deltas[capability] = delta.text
    }
  }
  const assembled = assembleDomainContext({ capabilities: selection.capabilities, living, deltas, ref: base })
  return buildLivingChecklist({ selection, assembled })
}

/**
 * The spec-coverage facts (design D7, D8), from text alone: the diff's added,
 * edited and deleted paths, the tracked files at the head, every living spec as
 * the working tree has it, the base text of each living spec the diff changed or
 * deleted (an untouched spec mentions the same paths on both sides), and the
 * change's own delta specs. Null when any of them could not be read.
 */
function gatherSpecCoverage(root, { name, dir, artifacts, base, headSha, git }) {
  const status = git.call('nameStatus', 'spec coverage', root, base, headSha)
  const listed = git.call('listFiles', 'spec coverage', root, headSha || 'HEAD')
  if (status.failed || listed.failed) return null
  const changed = isObject(status.value) ? status.value : {}
  const sourceFiles = strings(listed.value)

  const livingAtHead = []
  for (const tracked of sourceFiles) {
    const path = canonicalizePath(tracked)
    if (!path || !LIVING_SPEC_PATH.test(path)) continue
    const read = readWorking(root, path)
    if (typeof read.text === 'string') livingAtHead.push({ path, text: read.text })
  }

  const changedSpecsAtBase = []
  const seen = new Set()
  for (const entry of [...strings(changed.modified), ...strings(changed.deleted)]) {
    const path = canonicalizePath(entry)
    if (!path || seen.has(path) || !LIVING_SPEC_PATH.test(path)) continue
    seen.add(path)
    const read = git.call('readAtRef', 'the living specs the diff changed', root, base, path)
    if (read.failed) return null
    if (isObject(read.value) && typeof read.value.text === 'string') {
      changedSpecsAtBase.push({ path, text: read.value.text })
    }
  }

  const deltaSpecs = []
  if (name) {
    for (const [key, text] of Object.entries(artifacts)) {
      const relative = key.replace(/\\/g, '/')
      if (relative.startsWith('specs/')) deltaSpecs.push({ path: `${dir || `openspec/changes/${name}`}/${relative}`, text })
    }
  }

  return specCoverageFacts({
    added: strings(changed.added),
    modified: strings(changed.modified),
    sourceFiles,
    livingAtHead,
    changedSpecsAtBase,
    deltaSpecs
  })
}

/**
 * The living list on its own, for `interlock conformance --living` (design D5):
 * the same selection, text and bound the merge gather uses, so the list a person
 * prints by hand and the one the verdict counts cannot differ for one change,
 * base and graph. `living` is null when a base read it needed could not be made,
 * and `notes` then says why.
 *
 * @param {string} root
 * @param {{ change?: string|null, changedPaths?: string[], base?: string|null, graphPath?: string,
 *   deps?: { readAtRef?: Function } }} given
 * @returns {{ living: object|null, notes: { what: string, reason: string }[] }}
 */
export function gatherLivingList(root = '.', { change, changedPaths, base: baseRef, graphPath, deps } = {}) {
  const base = typeof baseRef === 'string' && baseRef ? baseRef : null
  const git = gitThrough(deps)
  const living = gatherLiving(root, {
    name: typeof change === 'string' && change ? change : null,
    changedPaths: [...new Set(strings(changedPaths))],
    base,
    graphPath,
    git
  })
  return { living, notes: git.notes() }
}

/**
 * The dependency manifests the diff touched, each read at the base and at the
 * head (design §2 of declare-new-dependencies-in-the-design). Only the diff's
 * own `paths` are classified, never the caller's list: a manifest edited only in
 * the working tree is unchanged at HEAD, and reading it there would say "no name
 * was added" about an edit nobody compared. Null when there is no diff to read,
 * or when a read could not be made (the gather's `readAtRef` note says so).
 */
function gatherDependencies(root, { base, headSha, diff, git }) {
  if (!base || !isObject(diff) || diff.nothingToDiff || !Array.isArray(diff.paths)) return null
  // A manifest under a test or fixture path is the test's project, not the
  // change's: the signal counts it and reads it from neither side (B4).
  const manifestFormat = path => {
    const kind = classifyDependencyPath(path)
    return kind && kind.kind === 'manifest' && !isTestPath(path) ? kind.format : null
  }
  // A rename pairs its destination with its source, so moving a manifest reads
  // the new path's head against the old path's base, not every name as added (M14).
  const from = Array.isArray(diff.renamedFrom) ? diff.renamedFrom : []
  const to = Array.isArray(diff.renamedTo) ? diff.renamedTo : []
  const renamedFrom = new Map()
  for (let i = 0; i < from.length && i < to.length; i++) {
    const format = manifestFormat(to[i])
    if (format && typeof from[i] === 'string' && manifestFormat(from[i]) === format) renamedFrom.set(to[i], from[i])
  }
  const paired = new Set(renamedFrom.values())
  const found = []
  for (const path of strings(diff.paths)) {
    const format = manifestFormat(path)
    if (format && !paired.has(path)) found.push({ path, format })
  }
  if (found.length > LIMITS.maxManifestsRead) return { base, manifests: [], overBound: found.length }
  // The base side at the merge base the diff runs from, not the --base tip,
  // which can have moved since the fork (M13); the ref when no merge base was given.
  const baseAt = typeof diff.mergeBase === 'string' && diff.mergeBase ? diff.mergeBase : base
  const head = headSha || 'HEAD'
  const manifests = []
  for (const { path, format } of found) {
    const source = renamedFrom.get(path)
    const where = source ? { path, from: source, format } : { path, format }
    const baseRead = git.call('readAtRef', 'the dependency manifests at the base', root, baseAt, source || path, {
      maxBytes: LIMITS.maxManifestBytes
    })
    if (baseRead.failed) return null
    const headRead = git.call('readAtRef', 'the dependency manifests at the head', root, head, path, {
      maxBytes: LIMITS.maxManifestBytes
    })
    if (headRead.failed) return null
    const at = isObject(baseRead.value) ? baseRead.value : {}
    const now = isObject(headRead.value) ? headRead.value : {}
    if (now.absent) {
      manifests.push({ ...where, state: 'deleted', added: [] })
    } else if (now.tooLarge || at.tooLarge) {
      manifests.push({ ...where, state: 'too-large', added: [] })
    } else if (typeof now.text !== 'string' || (!at.absent && typeof at.text !== 'string')) {
      manifests.push({ ...where, state: 'unparsed', added: [], reason: 'the reader returned no text' })
    } else {
      const result = addedNames(format, at.absent ? null : at.text, now.text)
      manifests.push(
        result.ok
          ? { ...where, state: 'read', added: result.added }
          : { ...where, state: 'unparsed', added: [], reason: result.reason, side: result.side }
      )
    }
  }
  return { base, manifests, overBound: null }
}

/**
 * The patch of the changed test paths, base to head, parsed into facts per file
 * (design §2 of flag-weakened-tests-at-merge). Null when there is no diff to
 * read, or when the read failed (the gather's `gitText` note says why).
 * `{ files: [], read: false }` when no judged test path changed, with no git
 * call made. Over `LIMITS.maxTestPatchBytes` it parses nothing and records the
 * size: the read itself is stopped at the bound, so a larger patch is never held,
 * and its size is then recorded as the least it can be (`overBoundAtLeast`).
 * Fixtures are left out of the read unless they are one side of a rename
 * with a judged side, because git pairs a rename only when both paths are named.
 */
function gatherTestDiff(root, { base, headSha, diff, git }) {
  if (!base || !isObject(diff) || diff.nothingToDiff || !Array.isArray(diff.paths)) return null
  const candidate = path => typeof path === 'string' && !!path && isTestPath(path) && !isFixturePath(path)
  const paths = []
  const seen = new Set()
  const add = path => {
    if (typeof path === 'string' && path && !seen.has(path)) {
      seen.add(path)
      paths.push(path)
    }
  }
  for (const path of strings(diff.paths)) if (candidate(path)) add(path)
  const from = Array.isArray(diff.renamedFrom) ? diff.renamedFrom : []
  const to = Array.isArray(diff.renamedTo) ? diff.renamedTo : []
  for (let i = 0; i < from.length && i < to.length; i++) {
    if (candidate(from[i]) || candidate(to[i])) {
      add(from[i])
      add(to[i])
    }
  }
  if (paths.length === 0) return { base, files: [], overBound: null, read: false }
  // The base side at the merge base the diff runs from, as gatherDependencies reads it.
  const baseAt = typeof diff.mergeBase === 'string' && diff.mergeBase ? diff.mergeBase : base
  const head = headSha || 'HEAD'
  // --literal-pathspecs: a leading `:` is pathspec magic and `[*?` are globs otherwise (D34).
  // -M explicit: a repository with diff.renames=false still pairs moves.
  const argv = ['-c', 'core.quotePath=false', '--literal-pathspecs', 'diff', ...PINNED_DIFF, '-M', baseAt, head, '--', ...paths]
  const cap = LIMITS.maxTestPatchBytes
  const read = git.bounded('gitText', 'the test diff', root, argv, { maxBuffer: cap })
  if (read.failed) return null
  if (read.over) return { base, files: [], overBound: cap + 1, overBoundAtLeast: true, read: true }
  // A dep that takes no bound hands back the whole text, and it is measured here.
  const text = typeof read.value === 'string' ? read.value : String(read.value ?? '')
  const bytes = new TextEncoder().encode(text).length
  if (bytes > cap) return { base, files: [], overBound: bytes, read: true }
  return {
    base,
    ...parseTestDiff(text, { maxListed: LIMITS.maxRemovedTestLinesListed, lineChars: LIMITS.removedTestLineChars }),
    overBound: null,
    read: true
  }
}

/**
 * What `interlock evidence check` prints for the head assessed and this base,
 * read from git objects alone (carry-run-evidence-to-the-merge, design section 7):
 * the working tree and the caller's `--changed` list move nothing. The check reads
 * through the gather's own `gitText`, so a git read that fails is the one note that
 * function already gets, and the result keeps its `checked: false`; a check that
 * could not run for another reason is a note too, so a failure is not silence. A
 * caller with no `gitText` has no result.
 */
function gatherRunEvidence(root, { base, headSha, git }) {
  const use = 'the run evidence records'
  if (!git.raw('gitText')) {
    git.call('gitText', use, root, [])
    return null
  }
  let gitFailed = false
  const gitText = (at, argv) => {
    const read = git.call('gitText', use, at, argv)
    if (read.failed) {
      gitFailed = true
      throw new Error(git.reasonOf('gitText'))
    }
    return read.value
  }
  const result = checkEvidence({ root, base, head: headSha || 'HEAD', gitText })
  if (!result.checked && !gitFailed) git.note('run evidence: the records this diff brings', result.reason || 'the check could not run')
  return result
}

/**
 * Gather the input `assessMergeConfidence` takes (design D1).
 *
 * @param {string} root
 * @param {object} given
 * @param {string|null} [given.change]  the requested change name; resolved from the repository when omitted
 * @param {string[]} [given.changedPaths]  the caller's changed paths; git's own list is added when a base is named
 * @param {string|null} [given.base]  the ref the diff, the review policy and the living text are read against
 * @param {string|null} [given.headSha]
 * @param {object} [given.supplied]  what only a caller can hand in: review, verify, handoff, pipeline, coverage, run, probe, proof
 * @param {object} [given.deps]  git, root first: diffShape(root, base, headSha), nameStatus(root, base, headSha),
 *   listFiles(root, ref), readAtRef(root, ref, path, { maxBytes }), gitText(root, argv)
 * @param {string} [given.graphPath]  the graph to select living requirements from; the root's own when omitted
 * @returns {{ input: object, notes: { what: string, reason: string }[] }}
 */
export function gatherMergeEvidence(
  root = '.',
  { change: requested, changedPaths: given, base: baseRef, headSha: head, supplied, deps, graphPath } = {}
) {
  const base = typeof baseRef === 'string' && baseRef ? baseRef : null
  const headSha = typeof head === 'string' && head ? head : null
  const git = gitThrough(deps)
  const notes = []

  // With a base, git's own file list is a changed-path source: a path the
  // caller left out still reaches risk, conformance and drift.
  let changedPaths = [...new Set(strings(given))]
  let diff = null
  if (base) {
    const shape = git.call('diffShape', 'the diff', root, base, headSha)
    if (!shape.failed && isObject(shape.value)) {
      diff = shape.value
      const named = new Set(changedPaths)
      changedPaths = [...changedPaths, ...strings(diff.paths).filter(p => !named.has(p))]
      changedPaths = [...new Set(changedPaths)]
    }
  }

  // What the repository itself says.
  const name = typeof requested === 'string' && requested.trim() ? requested.trim() : undefined
  // Read path: a change archived in the pull request resolves, read-only, and
  // every artifact and ledger read below is made from its archived directory.
  const resolved = resolveChange(root, name, { archived: true })
  const changeName = resolved.error ? null : resolved.name
  const at = changeName ? locationOf(resolved) : {}
  const archivedDir = at.archived ? resolved.dir.split('\\').join('/') : null
  if (!changeName) {
    notes.push({
      what: 'no change under assessment',
      reason: `${resolved.error} — its ledger, artifacts and scenarios are not read`
    })
  }
  // `archived` and `dir` are present only for an archived read, so a caller can
  // print `CHANGE READ FROM ARCHIVE: <dir>`; an active change's entry is as before.
  const change = changeName
    ? {
        name: changeName,
        capabilities: capabilitiesOf(root, changeName, at),
        ...(archivedDir ? { archived: true, dir: archivedDir } : {})
      }
    : null
  const artifacts = changeName ? readChangeArtifacts(root, changeName, at) : {}
  let ledger = null
  if (changeName) {
    // `readLedger` places a change under `openspec/changes/`, so an archived one
    // is named by its path below it; the change name stays the requested one.
    const parsed = archivedDir
      ? { ...readLedger(root, relative(join('openspec', 'changes'), resolved.dir)), change: changeName }
      : readLedger(root, changeName)
    ledger = {
      ...summarizeLedger(parsed),
      rows: parsed.rows.map(r => ({ id: r.id, question: r.question, class: r.class, valid: r.valid }))
    }
  }
  const checklist = buildChecklist(root, changeName || name, { changed: changedPaths })

  // Drift, for what the signal reads and no more: complete, unarchived changes
  // (each with its capabilities, so the overlap can be read) and broken
  // citations. A `lastCommit` that knows nothing skips the per-spec `git log`
  // the aging tier needs, and the aging tier is left out rather than reported
  // empty.
  const { aging: _notAsked, ...stale } = detectStaleSpecs(root, { lastCommit: () => null })
  const drift = {
    unarchived: detectUnarchived(root).map(u => ({ ...u, capabilities: capabilitiesOf(root, u.change) })),
    stale
  }

  const reviewPolicy = base ? reviewPolicyAtBase(root, base, git) : null
  const living = gatherLiving(root, { name: changeName, dir: archivedDir, changedPaths, base, graphPath, git })
  // A diff that is empty by construction has no added or edited file to judge.
  const specCoverage =
    base && !(diff && typeof diff.nothingToDiff === 'string')
      ? gatherSpecCoverage(root, { name: changeName, dir: archivedDir, artifacts, base, headSha, git })
      : null

  const dependencies = gatherDependencies(root, { base, headSha, diff, git })
  const testDiff = gatherTestDiff(root, { base, headSha, diff, git })
  const runEvidence = base ? gatherRunEvidence(root, { base, headSha, git }) : null

  // Passed through as given, and null when not given: a signal reads null as unobserved.
  const fromCaller = isObject(supplied) ? supplied : {}
  const handed = Object.fromEntries(SUPPLIED_KEYS.map(key => [key, fromCaller[key] ?? null]))

  return {
    input: {
      change,
      changedPaths,
      headSha,
      artifacts,
      review: handed.review,
      verify: handed.verify,
      checklist,
      handoff: handed.handoff,
      pipeline: handed.pipeline,
      coverage: handed.coverage,
      diff,
      ledger,
      drift,
      reviewPolicy,
      run: handed.run,
      living,
      specCoverage,
      dependencies,
      testDiff,
      probe: handed.probe,
      proof: handed.proof,
      runEvidence
    },
    notes: [...notes, ...git.notes()]
  }
}

/**
 * The object a run's close writes to `.claude/ship/merge-confidence.json`
 * (design D9). The five evidence entries are always present, null for what the
 * run did not observe; `result` is the assessment, for a reader of the file.
 */
export function buildRunEvidence({ change, runId, base, headSha, committed, evidence, result } = {}) {
  const observed = isObject(evidence) ? evidence : {}
  return {
    schema: RUN_EVIDENCE_SCHEMA,
    change: change ?? null,
    runId: runId ?? null,
    base: base ?? null,
    headSha: headSha ?? null,
    committed: committed === true,
    evidence: Object.fromEntries(RUN_EVIDENCE_KEYS.map(key => [key, observed[key] ?? null])),
    result: result ?? null
  }
}

/**
 * Whether a run's evidence file may be used for the commit under assessment
 * (design D9), and what it supplies when it may. Usable only when the file
 * carries the published schema identifier, names the change under assessment,
 * says the run committed, and records as that commit the head. Otherwise nothing
 * is taken from it and `reason` names the condition that failed. The recorded
 * assessment is never returned. Never throws and never mutates the file.
 *
 * `base` adds one condition, applied after those four and only when it is given
 * (design D8 of label-and-harden-the-merge-verdict). A run reviewed the diff
 * from the commit it started on to the commit it made, and the file ends at the
 * same head whatever lies under it: a pull request of five commits whose last
 * came from a reviewed run is not a reviewed pull request. So `{ sha }`, the
 * merge base of the base under assessment and the head, must equal the base the
 * file records; `{ unreadable: true }` (git gave no merge base, as in a shallow
 * clone) refuses the file. Left `undefined`, nothing changes: no base is ever
 * taken from the file, so the signals that need one stay unobserved.
 *
 * `descendsFromRecordedHead` (`true | false | null`, handed in; this module
 * never reads git) is consulted only when the head is not the recorded commit
 * (design D8 of close-the-merge-request-loop). `true` with a base whose merge
 * base equals the file's base keeps only the run record: `evidence` carries
 * `run` with the four tree-bound entries null, `dropped` names each of them
 * with its reason, and `carriedFrom` is the recorded commit. `true` with no base
 * refuses naming the base; `null` refuses as undecided, not as another commit;
 * `false` keeps the "another commit" refusal.
 *
 * @param {unknown} file  the parsed file
 * @param {{ change?: string|null, headSha?: string|null,
 *   base?: { sha: string } | { unreadable: true },
 *   descendsFromRecordedHead?: boolean|null }} against
 * @returns {{ usable: true, evidence: object, dropped: Array<{key: string, reason: string}>, carriedFrom?: string }
 *   | { usable: false, reason: string }}
 */
export function readRunEvidence(file, { change, headSha, base, descendsFromRecordedHead } = {}) {
  const refuse = reason => ({ usable: false, reason })
  if (!isObject(file)) return refuse('it does not hold a JSON object')
  if (file.schema !== RUN_EVIDENCE_SCHEMA) {
    return refuse(
      `its schema identifier is ${JSON.stringify(file.schema ?? null)}, not ${JSON.stringify(RUN_EVIDENCE_SCHEMA)}`
    )
  }
  if (!isObject(file.evidence)) return refuse(`it carries the schema identifier ${RUN_EVIDENCE_SCHEMA} and no evidence`)
  if (typeof change !== 'string' || !change || file.change !== change) {
    return refuse(
      `it names the change ${JSON.stringify(file.change ?? null)}, not the change under assessment ` +
        `(${JSON.stringify(change ?? null)})`
    )
  }
  if (file.committed !== true) {
    return refuse('the run that wrote it made no commit, so it describes a working tree no later command can name')
  }
  if (typeof headSha !== 'string' || !headSha) {
    return refuse(`the head commit could not be read, so the commit it records (${file.headSha}) matches nothing`)
  }
  const exactHead = file.headSha === headSha
  if (!exactHead) {
    // Three-valued: only `true` carries the run record to a descendant. `null`
    // is an ancestry git could not decide, and says so rather than telling the
    // reader the file names another commit.
    if (descendsFromRecordedHead === null) {
      return refuse(
        `it records ${file.headSha}, and git could not decide whether the head ${headSha} descends from it ` +
          `(a shallow clone may lack that commit: raise the fetch depth)`
      )
    }
    if (descendsFromRecordedHead !== true) {
      return refuse(`it describes another commit: it records ${file.headSha}, and the head is ${headSha}`)
    }
    if (base === undefined || base === null) {
      return refuse(
        `the head ${headSha} descends from the commit it records (${file.headSha}), but no base was named, ` +
          `so the run's diff cannot be compared with the one under assessment (pass --base)`
      )
    }
  }
  if (base !== undefined && base !== null) {
    const reviewedFrom = typeof file.base === 'string' && file.base ? file.base : null
    const reviewed = `the run reviewed the diff from ${reviewedFrom ?? 'a base it did not record'} to ${file.headSha}`
    const mergeBase = isObject(base) && typeof base.sha === 'string' && base.sha ? base.sha : null
    if (!mergeBase) {
      return refuse(
        `${reviewed}, and the merge base of the base under assessment and the head could not be read, ` +
          `so the two diffs cannot be compared (a shallow clone lacks it: raise the fetch depth)`
      )
    }
    if (reviewedFrom !== mergeBase) {
      return refuse(`${reviewed}, and the diff under assessment runs from the merge base ${mergeBase} to ${headSha}`)
    }
  }
  if (exactHead) {
    return {
      usable: true,
      evidence: Object.fromEntries(RUN_EVIDENCE_KEYS.map(key => [key, file.evidence[key] ?? null])),
      dropped: []
    }
  }
  // A descendant on the run's own merge base: the run record is about what the
  // run did and survives a later commit; the tree-bound entries do not.
  return {
    usable: true,
    evidence: Object.fromEntries(RUN_EVIDENCE_KEYS.map(key => [key, key === 'run' ? file.evidence.run ?? null : null])),
    dropped: TREE_BOUND_KEYS.map(key => ({
      key,
      reason: `it describes the tree at the recorded commit ${file.headSha}, and the head is ${headSha}`
    })),
    carriedFrom: file.headSha
  }
}
