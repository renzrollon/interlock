// The plan of the settle tester: the `capture` section of the test profile, the steps, the recipes,
// the banner and the linked pull requests. Pure: it reads no file and starts nothing, and every
// fact about the machine is handed in.
//
// - Commands come from the profile of the working copy and from the verification planner, and from
//   nowhere else. Nothing in a pull request's document becomes a command; a branch name reaches a
//   fetch line as one quoted word.
// - The working copy is often the pull request's own branch, whose profile its author wrote. So
//   only the target branch's profile can take a step out of the sandbox, and each command that
//   leaves it is printed whole. A fetch leaves it too, and git runs what the clone's own
//   configuration names, so only that profile can name a linked clone. A pull request can also
//   commit a directory that git reads as a bare repository, so a fetch line refuses one.
// - A malformed `capture` section is judged here alone, so it stops no verification plan.

import { basename, isAbsolute, join, posix } from 'node:path'

import { shellQuote } from './session-env.mjs'
import { ENV_SECTIONS, isEnvName, testEnv } from './test-env.mjs'
import { planVerification, VERIFY_KINDS } from './verify.mjs'

export const BRIEF_SCHEMA = 'interlock.proof-brief/1'

/** The corrections a `document` recipe may declare, each with what the comment says of it. */
export const CORRECTIONS = {
  'one-slide-copies': 'Quick Look reuses fill images across slides of one deck, so each slide was rendered from a copy that lists that slide alone',
  'colour-profile': 'Quick Look tags the sRGB values with a gamma 1.8 profile, so every fill reads lighter; the profile was replaced by its alternate colour space',
  'text-insets': 'for middle-anchored text Quick Look adds the insets outside the box, so they were taken out of its width and height',
  bullets: 'Quick Look offsets a bullet twice and paints it black, so each bullet was set at one offset with the colour of its text'
}

/**
 * The corrections a capture script may apply: those the recipe declares, which `proof-run` hands its
 * steps, because the comment discloses those and no other. All of them when a person runs a script.
 */
export function declaredCorrections({ INTERLOCK_PROOF_CORRECTIONS: declared }) {
  return declared === undefined ? Object.keys(CORRECTIONS) : declared.split(',').filter(Boolean)
}

const RECIPE_KINDS = ['web', 'document', 'terminal', 'server', 'image-build']
const NON_BLOCKING = ['lint', 'e2e', 'coverage']
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/
const COMMIT = /^[0-9a-f]{7,64}$/i
const NEEDS_SHOWN = 40

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)
const isText = v => typeof v === 'string' && v.trim() !== ''
const allowance = v => (Number.isSafeInteger(v) && v > 0 ? v : null)
const leaves = path => isAbsolute(path) || posix.normalize(path).split('/')[0] === '..'

// --- validation -------------------------------------------------------------

function listProblem(value, at, each) {
  if (value === undefined) return null
  if (!Array.isArray(value)) return `${at} must be an array`
  for (const [i, item] of value.entries()) {
    const problem = each(item, `${at}[${i}]`)
    if (problem) return problem
  }
  return null
}

const textItem = (item, at) => (isText(item) ? null : `${at} must be a non-empty string`)
const portItem = (item, at) => (Number.isInteger(item) && item > 0 && item <= 65535 ? null : `${at} must be a port number`)
const texts = (value, at) => listProblem(value, at, textItem)

function commandProblem(entry, at) {
  if (!isObject(entry)) return `${at} must be an object`
  if (!isText(entry.command)) return `${at}.command must be a non-empty string`
  if (entry.cwd !== undefined && (!isText(entry.cwd) || leaves(entry.cwd))) return `${at}.cwd must be a path inside the tree`
  if (entry.timeout_ms !== undefined && allowance(entry.timeout_ms) === null) return `${at}.timeout_ms must be a positive integer`
  if (entry.unsandboxed !== undefined && typeof entry.unsandboxed !== 'boolean') return `${at}.unsandboxed must be a boolean`
  return null
}

function gateProblem(gate) {
  if (gate === undefined) return null
  if (!isObject(gate)) return 'capture.gate must be an object'
  return (
    listProblem(gate.unsandboxed, 'capture.gate.unsandboxed', (kind, at) =>
      VERIFY_KINDS.includes(kind) ? null : `${at} must be one of ${VERIFY_KINDS.join(', ')}`
    ) ||
    texts(gate.hosts, 'capture.gate.hosts') ||
    listProblem(gate.ports, 'capture.gate.ports', portItem)
  )
}

function recipeProblem(recipe, at, seen) {
  if (!isObject(recipe)) return `${at} must be an object`
  // The id names a directory and a step, so it is one plain word.
  if (typeof recipe.id !== 'string' || !ID.test(recipe.id)) return `${at}.id must be a name of letters, digits, ".", "_" and "-"`
  if (seen.has(recipe.id.toLowerCase())) return `${at}.id repeats "${recipe.id}"`
  seen.add(recipe.id.toLowerCase())
  if (!RECIPE_KINDS.includes(recipe.kind)) return `${at}.kind must be one of ${RECIPE_KINDS.join(', ')}`
  if (!Array.isArray(recipe.steps) || !recipe.steps.length) return `${at}.steps must hold at least one step`
  for (const [i, step] of recipe.steps.entries()) {
    const problem = commandProblem(step, `${at}.steps[${i}]`)
    if (problem) return problem
  }
  if (recipe.always !== undefined && typeof recipe.always !== 'boolean') return `${at}.always must be a boolean`
  if (recipe.corrections !== undefined && recipe.kind !== 'document') return `${at}.corrections is allowed only on a document recipe`
  return (
    texts(recipe.requires, `${at}.requires`) ||
    texts(recipe.hosts, `${at}.hosts`) ||
    listProblem(recipe.ports, `${at}.ports`, portItem) ||
    listProblem(recipe.corrections, `${at}.corrections`, (id, where) =>
      Object.hasOwn(CORRECTIONS, id) ? null : `${where} "${id}" is no known correction (${Object.keys(CORRECTIONS).join(', ')})`
    )
  )
}

function linkedProblem(entry, at) {
  if (!isObject(entry)) return `${at} must be an object`
  if (!identityOf(entry.repo)) return `${at}.repo must name a host and a project path`
  if (!isText(entry.clone)) return `${at}.clone must be a non-empty string`
  if (entry.mount !== undefined && (!isText(entry.mount) || leaves(entry.mount) || posix.normalize(entry.mount) === '.' || posix.normalize(entry.mount) === './')) {
    return `${at}.mount must be a directory inside the tree`
  }
  return listProblem(entry.gate, `${at}.gate`, (step, where) => {
    const problem = commandProblem(step, where)
    if (problem) return problem
    return step.kind === undefined || VERIFY_KINDS.includes(step.kind) ? null : `${where}.kind must be one of ${VERIFY_KINDS.join(', ')}`
  })
}

/** The first thing wrong with a `capture` section, naming its field, or null. */
export function validateCapture(section) {
  if (section === undefined || section === null) return null
  if (!isObject(section)) return 'capture must be an object'
  const seen = new Set()
  const { privacy } = section
  if (privacy !== undefined && !isObject(privacy)) return 'capture.privacy must be an object'
  return (
    listProblem(section.prepare, 'capture.prepare', commandProblem) ||
    listProblem(section.env, 'capture.env', (name, at) => (typeof name === 'string' && isEnvName(name) ? null : `${at} must be the name of a variable`)) ||
    gateProblem(section.gate) ||
    listProblem(section.recipes, 'capture.recipes', (recipe, at) => recipeProblem(recipe, at, seen)) ||
    listProblem(section.linked, 'capture.linked', linkedProblem) ||
    texts(privacy?.allow, 'capture.privacy.allow') ||
    texts(privacy?.deny, 'capture.privacy.deny')
  )
}

// --- reading a URL and a test plan ------------------------------------------

/**
 * The one reading of a pull request URL, on either platform, and of a `repo` value (whose number is null).
 * -> { host, project, number } | null
 */
export function identityOf(text) {
  if (typeof text !== 'string') return null
  const bare = text
    .trim()
    .replace(/[?#].*$/, '')
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .replace(/^[^/@]*@/, '')
    .toLowerCase()
  const [host, ...path] = bare.split('/').filter(Boolean)
  const at = path.findIndex((part, i) => (part === 'pull' || part === 'merge_requests') && /^\d+$/.test(path[i + 1] ?? ''))
  const project = at === -1 ? path : path.slice(0, at)
  if (project.at(-1) === '-') project.pop()
  if (project.length) project[project.length - 1] = project.at(-1).replace(/\.git$/, '')
  if (!host || project.length < 2 || /\s/.test(bare)) return null
  return { host, project: project.join('/'), number: at === -1 ? null : Number(path[at + 1]) }
}

/** The test cases of a manual test plan: `### TC-<nn> — <title>`, each with its `Capture:` line. */
export function parseTestCases(text) {
  const cases = []
  let current = null
  // The run that opened a fence. Only one of its kind, at least as long and alone on its line, ends it.
  let fence = null
  for (const line of String(text ?? '').split(/\r?\n/)) {
    const [, run, rest] = /^\s*(`{3,}|~{3,})(.*)$/.exec(line) ?? []
    if (fence) {
      if (run?.startsWith(fence) && !rest.trim()) fence = null
      continue
    }
    // Backticks with another one after them on the line are a code span, not a fence.
    if (run && !(run[0] === '`' && rest.includes('`'))) {
      fence = run
      continue
    }
    const heading = /^#{1,3}\s+(.*)$/.exec(line)
    if (heading) {
      const found = /^(TC-\d+)\b\s*(?:[—–:-]\s*)?(.*)$/.exec(heading[1].trim())
      current = found ? { id: found[1], title: found[2].trim(), recipe: null } : null
      if (current) cases.push(current)
      continue
    }
    const capture = /^\s*(?:[-*]\s+)?(?:\*\*)?Capture:(?:\*\*)?\s*`?([A-Za-z0-9][A-Za-z0-9._-]*)/.exec(line)
    if (capture && current && !current.recipe) current.recipe = capture[1].replace(/\.$/, '')
  }
  return cases
}

// --- the plan ---------------------------------------------------------------

function documentOf(doc) {
  const gitlab = isObject(doc) && isText(doc.web_url)
  const url = gitlab ? doc.web_url : doc?.url
  const head = gitlab ? doc.sha : doc?.headRefOid
  const target = gitlab ? doc.target_branch : doc?.baseRefName
  if (typeof head !== 'string' || !COMMIT.test(head)) {
    throw new Error(`the document of ${isText(url) ? url : 'the pull request'} names no head commit`)
  }
  const identity = identityOf(url)
  if (!identity) throw new Error('the document names no pull request URL')
  if (!isText(target) || target.startsWith('-') || /[\0-\x1f\x7f]/.test(target)) {
    throw new Error(`the document of ${url} names no target branch`)
  }
  const number = (gitlab ? doc.iid : doc.number) ?? identity.number
  if (!Number.isSafeInteger(number) || number <= 0) throw new Error(`the document of ${url} names no number`)
  return {
    platform: gitlab ? 'gitlab' : 'github',
    url,
    head,
    target,
    identity: { ...identity, number },
    description: String((gitlab ? doc.description : doc.body) ?? ''),
    headRef: gitlab ? `refs/merge-requests/${number}/head` : `refs/pull/${number}/head`
  }
}

const sameProject = (a, b) => a.host === b.host && a.project === b.project
const samePull = (a, b) => sameProject(a, b) && a.number === b.number
const fetchLine = (clone, refspec) => `git -C ${shellQuote(clone)} -c safe.bareRepository=explicit fetch origin ${shellQuote(refspec)}`
const shown = command => {
  const line = command.replace(/\s+/g, ' ').trim()
  return line.length > NEEDS_SHOWN ? `${line.slice(0, NEEDS_SHOWN)}…` : line
}

/** The whole command on one line, with whatever would not show, or would break the line, spelled out. */
const whole = command => command.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, c => `\\u{${c.codePointAt(0).toString(16)}}`)

// `of` is what else the mark is bound to: a gate step's `env`, a linked gate's repository.
const markOf = (phase, command, cwd, of = '') => JSON.stringify([phase, command, posix.normalize(cwd || '.'), of])
const repoOf = ({ host, project }) => `${host}/${project}`

/** The variables a profile gives a gate step of this kind. They decide what its command does as much as its words do. */
const gateEnv = (profile, kind) => {
  const { set, missing, notApplied } = testEnv(profile, kind, {})
  return JSON.stringify([Object.entries(set).sort(), missing.sort(), notApplied])
}

const finalPlan = (profile, changed) => planVerification(profile ?? null, { context: 'final', changed, e2e: true, coverage: false })

/** The gate steps the planner makes of a profile; none when it refuses the profile. */
function gateSteps(profile, changed) {
  try {
    return finalPlan(profile, changed).steps
  } catch {
    return []
  }
}

/** The commands a profile gives the gate and its `capture` section, as `markOf` spells them; none when it cannot be read. */
function commandsOf(profile, changed) {
  const gate = gateSteps(profile, changed).map(s => markOf('gate', s.command, s.cwd))
  const section = profile?.capture
  if (!isObject(section) || validateCapture(section)) return new Set(gate)
  const spelled = (phase, entries, of) => (entries ?? []).map(e => markOf(phase, e.command, e.cwd, of))
  return new Set([
    ...gate,
    ...spelled('prepare', section.prepare),
    ...(section.linked ?? []).flatMap(entry => spelled('linked-gate', entry.gate, repoOf(identityOf(entry.repo)))),
    ...(section.recipes ?? []).flatMap(recipe => spelled('capture', recipe.steps))
  ])
}

/** The commands a profile marks `unsandboxed`, as `markOf` spells them; none when it cannot be read. */
function marksOf(profile, changed) {
  const section = profile?.capture
  if (!isObject(section) || validateCapture(section)) return new Set()
  const marked = (phase, entries, of) => (entries ?? []).filter(e => e.unsandboxed === true).map(e => markOf(phase, e.command, e.cwd, of))
  const gate = gateSteps(profile, changed).filter(s => section.gate?.unsandboxed?.includes(s.kind))
  return new Set([
    ...marked('prepare', section.prepare),
    ...gate.map(s => markOf('gate', s.command, s.cwd, gateEnv(profile, s.kind))),
    ...(section.linked ?? []).flatMap(entry => marked('linked-gate', entry.gate, repoOf(identityOf(entry.repo)))),
    ...(section.recipes ?? []).flatMap(recipe => marked('capture', recipe.steps))
  ])
}

/**
 * What the scan lets through and refuses, as `{ allow, deny, lines }`. What the target branch denies
 * stays denied. A value it does not allow still counts, because a pull request that adds a fixture
 * may have to add one, and each is printed for the person whose word it is.
 */
function privacyOf(section, baseProfile, target) {
  const own = { allow: [...(section.privacy?.allow ?? [])], deny: [...(section.privacy?.deny ?? [])] }
  if (baseProfile === undefined) return { ...own, lines: [] }
  const base = isObject(baseProfile?.capture) && !validateCapture(baseProfile.capture) ? (baseProfile.capture.privacy ?? {}) : {}
  const restored = (base.deny ?? []).filter(text => !own.deny.includes(text))
  return {
    allow: own.allow,
    deny: [...own.deny, ...restored],
    lines: [
      ...own.allow.filter(text => !(base.allow ?? []).includes(text)).map(text => `PRIVACY ALLOW ADDED: "${whole(text)}" may be published, and the test profile on origin/${target} does not allow it`),
      ...(restored.length ? [`PRIVACY DENY RESTORED: ${restored.length} text(s) the test profile on origin/${target} denies and this one does not`] : [])
    ]
  }
}

/**
 * The variables a step is given although they read as a secret or as more than a command needs, as
 * `{ every, gate, lines }`: those `capture.env` names, and for a gate step also those the profile's
 * own test environment names. A pull request can add none, because what a step reads it can publish.
 */
function passedEnv(profile, baseProfile, target) {
  const listed = p => (isObject(p?.capture) && !validateCapture(p.capture) ? (p.capture.env ?? []) : [])
  const tested = p => ENV_SECTIONS.flatMap(name => (isObject(p?.[name]?.env) ? Object.keys(p[name].env).filter(isEnvName) : []))
  const [every, gate] = [listed(profile), tested(profile)]
  if (baseProfile === undefined) return { every, gate, lines: [] }
  const [baseEvery, baseGate] = [listed(baseProfile), tested(baseProfile)]
  return {
    every: every.filter(name => baseEvery.includes(name)),
    gate: gate.filter(name => baseGate.includes(name)),
    lines: every
      .filter(name => !baseEvery.includes(name))
      .map(name => `STEP VARIABLE NOT PASSED: ${name} — capture.env of the test profile on origin/${target} does not name it`)
  }
}

/** The hosts a profile's gate and recipes name; none when it cannot be read. */
function hostsOf(profile) {
  const section = profile?.capture
  if (!isObject(section) || validateCapture(section)) return []
  return [section.gate, ...(section.recipes ?? [])].flatMap(entry => entry?.hosts ?? [])
}

/**
 * The project path an `origin` URL names, or null for one that names none, such as a path on this
 * machine. The host is left out: an ssh host is often an alias out of the person's own configuration.
 */
function projectOfOrigin(url) {
  const path = /^[a-z][a-z0-9+.-]*:\/\/[^/]+\/(.+)$/i.exec(url)?.[1] ?? /^[^/:]{2,}:(?!\/\/)(.+)$/.exec(url)?.[1]
  return path ? path.trim().replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '').toLowerCase() : null
}

/** What is said when the profile a pull request is held to is not the one on its default-branch target. */
function trustLines(defaultBranch, target) {
  if (defaultBranch === null) {
    return [`DEFAULT BRANCH NOT KNOWN: the test profile is held to the one on origin/${target}, which whoever pushes that branch can write ("git remote set-head origin --auto" tells git the default branch)`]
  }
  if (defaultBranch === undefined || defaultBranch === target) return []
  return [`TARGET NOT THE DEFAULT BRANCH: the pull request targets ${target}, and the test profile is held to the one on origin/${defaultBranch}`]
}

const ENV_FILES_SHOWN = 10
const envLine = files => {
  const more = files.length > ENV_FILES_SHOWN ? `, and ${files.length - ENV_FILES_SHOWN} more` : ''
  return `ENV FILES IN REACH: ${files.slice(0, ENV_FILES_SHOWN).map(whole).join(', ')}${more} — a step can read them, and the scan does not know what they hold`
}

/** Whether a profile names this clone for this project. One that cannot be read names none. */
function namesClone(profile, { repo, clone }) {
  const section = profile?.capture
  if (!isObject(section) || validateCapture(section)) return false
  return (section.linked ?? []).some(e => e.clone === clone && sameProject(identityOf(e.repo), identityOf(repo)))
}

/** A step's directory, which has to stay under its tree. */
function within(tree, cwd) {
  const path = join(tree, cwd || '.')
  if (path !== tree && !path.startsWith(`${tree}/`)) throw new Error(`the step directory "${cwd}" leaves the tree`)
  return path
}

/**
 * The brief (`interlock.proof-brief/1`) of one tester pass. Throws on an input it cannot plan from.
 * `baseProfile` is the profile on `defaultBranch`, or on the target branch when that is null because
 * git does not know it. It is null when the branch has none, and left out for a person's own profile,
 * which no step can have written. A step the profile marks `unsandboxed` and that
 * one does not is planned with `refused`, so that `proof-run` starts it nowhere. A clone that one
 * does not name is not fetched in, and its pull request reads `not tested`. `origins` holds each
 * clone's `origin` URL, null when it has none, and `envFiles` the untracked `.env` files a step can read.
 */
export function planProof({
  profile,
  profilePath,
  baseProfile,
  defaultBranch,
  pr,
  linked = [],
  tcs = [],
  planReason = null,
  changed,
  scratch,
  root,
  captureDir,
  stepTimeoutMs,
  headPresent,
  clones = {},
  origins = {},
  envFiles = [],
  has
} = {}) {
  const section = profile?.capture ?? {}
  const problem = validateCapture(profile?.capture)
  if (problem) throw new Error(problem)

  const own = documentOf(pr)
  const tree = join(scratch, 'tree')
  const out = join(scratch, 'out')
  const work = join(scratch, 'work')
  const steps = []
  const notRun = []
  const degraded = { refused: [], added: [], hosts: [], unavailable: [], linked: [], plan: [], cases: [] }
  const trusted = defaultBranch ?? own.target
  const privacy = privacyOf(section, baseProfile, trusted)
  const variables = passedEnv(profile, baseProfile, trusted)
  const fetch = []
  // `linked` is the linked pull request a line fetches for, null for this one.
  const addFetch = (line, linked = null) => fetch.push({ id: `f${fetch.length + 1}`, linked, line })

  const marks = baseProfile === undefined ? null : marksOf(baseProfile, changed)
  const held = baseProfile === undefined ? null : commandsOf(baseProfile, changed)
  const add = (id, phase, kind, { recipe = null, repo = '', command, cwd, base, timeoutMs, blocking, unsandboxed }) => {
    const mark = markOf(phase, command, cwd, phase === 'gate' ? gateEnv(profile, kind) : repo)
    const refused =
      unsandboxed === true && marks && !marks.has(mark)
        ? `the test profile on origin/${trusted} does not mark this command unsandboxed${phase === 'gate' ? ' with the same env' : ''}`
        : null
    if (refused) {
      degraded.refused.push(`UNSANDBOXED STEP REFUSED: ${id} — ${refused}: ${whole(command)}`)
      notRun.push({ what: `step ${id}`, why: refused })
    } else if (held && !held.has(phase === 'gate' ? markOf(phase, command, cwd) : mark)) {
      degraded.added.push(`STEP COMMAND ADDED: ${id} — the test profile on origin/${trusted} does not hold it: ${whole(command)}`)
    }
    steps.push({
      id,
      phase,
      kind,
      recipe,
      command,
      cwd: within(base, cwd),
      timeoutMs: allowance(timeoutMs) ?? allowance(profile?.unit?.timeout_ms) ?? stepTimeoutMs,
      blocking,
      unsandboxed: unsandboxed === true && !refused,
      ...(refused ? { refused } : {}),
      record: join(root, '.claude', 'ship', 'proof', 'exec', `${id}.jsonl`)
    })
  }
  const addOwn = (id, phase, kind, entry, base, extra) =>
    add(id, phase, kind, {
      ...extra,
      command: entry.command,
      cwd: entry.cwd,
      base,
      timeoutMs: entry.timeout_ms,
      unsandboxed: entry.unsandboxed
    })

  if (!headPresent) addFetch(fetchLine(root, own.headRef))

  for (const [i, entry] of (section.prepare ?? []).entries()) {
    addOwn(`p${i + 1}`, 'prepare', 'prepare', entry, tree, { blocking: true })
  }

  const planned = finalPlan(profile, changed)
  for (const [i, step] of planned.steps.entries()) {
    add(`g${i + 1}`, 'gate', step.kind, {
      command: step.command,
      cwd: step.cwd,
      base: tree,
      timeoutMs: step.timeoutMs ?? profile?.[step.kind]?.timeout_ms,
      blocking: step.blocking,
      unsandboxed: (section.gate?.unsandboxed ?? []).includes(step.kind)
    })
  }
  for (const skip of planned.skipped) notRun.push({ what: skip.kind, why: skip.detail ? `${skip.reason}: ${skip.detail}` : skip.reason })

  const notTested = (url, why) => {
    degraded.linked.push(`LINKED PR NOT TESTED: ${url} — ${why}`)
    notRun.push({ what: url, why })
  }

  const passed = linked.map(documentOf)
  // A tree placed at a mount replaces what is there, so two of them never overlap. A file system
  // may ignore case, so the comparison does.
  const mounted = []
  const overlapping = dir => {
    const at = `${dir.toLowerCase()}/`
    return mounted.find(other => at.startsWith(other.at) || other.at.startsWith(at))
  }
  const linkedRows = passed.map((doc, i) => {
    const n = i + 1
    const entry = (section.linked ?? []).find(e => sameProject(identityOf(e.repo), doc.identity))
    const row = { n, url: doc.url, repo: `${doc.identity.host}/${doc.identity.project}`, head: doc.head, target: doc.target }
    const mount = entry?.mount ? within(tree, entry.mount).replace(/\/+$/, '') : null
    const taken = mount && overlapping(mount)
    const origin = origins[entry?.clone] ? projectOfOrigin(origins[entry.clone]) : null
    const why = !entry
      ? 'the profile names no clone for it'
      : baseProfile !== undefined && !namesClone(baseProfile, entry)
        ? `the test profile on origin/${trusted} does not name the clone ${entry.clone} for it`
        : clones[entry.clone] !== true
          ? `the clone ${entry.clone} is not a git repository`
          : origin && origin !== doc.identity.project
            ? `the origin of the clone ${entry.clone} is the project ${whole(origin)}`
            : taken
              ? `its mount ${entry.mount} overlaps the one of ${taken.url}`
              : null
    if (why) {
      notTested(doc.url, why)
      return { ...row, clone: entry?.clone ?? null, mount: null, dir: null, state: 'not tested', reason: why }
    }
    if (!origin && entry.clone in origins) {
      degraded.linked.push(`LINKED CLONE NOT CHECKED: ${entry.clone} — its origin names no project to compare with ${doc.url}`)
    }
    const dir = mount ?? join(scratch, 'linked', String(n))
    if (mount) mounted.push({ at: `${mount.toLowerCase()}/`, url: doc.url })
    addFetch(fetchLine(entry.clone, `+refs/heads/${doc.target}:refs/remotes/origin/${doc.target}`), n)
    addFetch(fetchLine(entry.clone, doc.headRef), n)
    for (const [j, step] of (entry.gate ?? []).entries()) {
      const kind = step.kind ?? 'unit'
      addOwn(`l${n}-${j + 1}`, 'linked-gate', kind, step, dir, { repo: row.repo, blocking: !NON_BLOCKING.includes(kind) })
    }
    // Mounted, its code is in this pull request's tree and runs under this one's gate.
    if (!entry.gate?.length && !mount) {
      const why = 'merged only: the profile gives it no gate command and no mount, so nothing runs in it'
      degraded.linked.push(`LINKED PR NOT GATED: ${doc.url} — ${why}`)
      notRun.push({ what: doc.url, why })
    }
    return { ...row, clone: entry.clone, mount: entry.mount ?? null, dir, state: 'planned', reason: null }
  })

  const named = [own.identity, ...passed.map(d => d.identity)]
  for (const [found] of own.description.matchAll(/https?:\/\/[^\s<>()[\]"'`|]+/gi)) {
    const url = found.replace(/[.,;:!?*_]+$/, '')
    const identity = identityOf(url)
    if (!identity || identity.number === null || named.some(other => samePull(other, identity))) continue
    named.push(identity)
    notTested(url, 'named in the description and not passed with --with')
  }

  // A host is given to a sandboxed step, so a pull request that names a new one gets a way out for its code.
  const known = baseProfile === undefined ? null : hostsOf(baseProfile)
  const hosts = new Set()
  const addHost = host => {
    if (hosts.has(host)) return
    if (!known || known.includes(host)) hosts.add(host)
    else degraded.hosts.push(`HOST NOT ALLOWED: ${whole(host)} — the test profile on origin/${trusted} does not name it`)
  }
  for (const host of section.gate?.hosts ?? []) addHost(host)
  const ports = new Set(section.gate?.ports ?? [])
  const unavailable = new Map()
  const recipes = (section.recipes ?? []).map(recipe => {
    const cases = tcs.filter(tc => tc.recipe === recipe.id).map(tc => tc.id)
    const row = {
      id: recipe.id,
      kind: recipe.kind,
      state: 'not named',
      reason: null,
      corrections: (recipe.corrections ?? []).map(id => ({ id, text: CORRECTIONS[id] })),
      tcs: cases
    }
    if (!cases.length && recipe.always !== true) return row
    const missing = (recipe.requires ?? []).find(name => !has(name))
    if (missing) {
      const reason = `needs ${missing}`
      unavailable.set(recipe.id, reason)
      degraded.unavailable.push(`CAPTURE UNAVAILABLE: ${recipe.kind} — ${recipe.id} ${reason}`)
      notRun.push({ what: `recipe ${recipe.id}`, why: reason })
      return { ...row, state: 'unavailable', reason }
    }
    for (const [i, step] of recipe.steps.entries()) {
      addOwn(`c-${recipe.id}-${i + 1}`, 'capture', recipe.kind, step, tree, { recipe: recipe.id, blocking: false })
    }
    for (const host of recipe.hosts ?? []) addHost(host)
    for (const port of recipe.ports ?? []) ports.add(port)
    return { ...row, state: 'planned' }
  })

  if (planReason === 'not given') degraded.plan.push('TEST PLAN NOT GIVEN: only recipes marked always are captured')
  else if (planReason) degraded.plan.push(`TEST PLAN NOT READ: ${planReason}`)
  else if (!tcs.length) degraded.plan.push('TEST PLAN HOLDS NO TEST CASE: only recipes marked always are captured')

  const recipeIds = new Set(recipes.map(r => r.id))
  for (const tc of tcs) {
    const why = !tc.recipe
      ? 'the plan names no recipe for it'
      : !recipeIds.has(tc.recipe)
        ? `the profile has no recipe ${tc.recipe}`
        : unavailable.has(tc.recipe)
          ? `recipe ${tc.recipe} ${unavailable.get(tc.recipe)}`
          : null
    if (why) degraded.cases.push(`TEST CASE NOT CAPTURED: ${tc.id} — ${why}`)
  }

  const off = steps.filter(s => s.unsandboxed)
  const needs = { unsandboxed: [...fetch.map(f => f.id), ...off.map(s => s.id)], hosts: [...hosts], ports: [...ports] }
  const banner = []
  if (needs.unsandboxed.length) {
    const names = [
      ...(fetch.length ? [fetch.length === 1 ? 'fetch' : `fetch ×${fetch.length}`] : []),
      ...off.map(s => `${s.id} (${shown(s.command)})`)
    ]
    banner.push(`TESTER NEEDS: ${needs.unsandboxed.length} line(s) with the sandbox off: ${names.join(', ')}`)
  }
  if (needs.hosts.length) banner.push(`TESTER NEEDS: hosts: ${needs.hosts.join(', ')}`)
  if (needs.ports.length) banner.push(`TESTER NEEDS: ports: ${needs.ports.join(', ')}`)
  if (!banner.length) banner.push("TESTER NEEDS: nothing outside the sandbox but the platform's own calls")

  const configured = (section.recipes ?? []).length > 0
  const lines = [
    ...banner,
    ...(off.length ? ["The pull request's own code can run in each of these, outside the sandbox, with all you can do:"] : []),
    ...off.map(s => `sandbox off: ${s.id}: ${whole(s.command)}`),
    ...(baseProfile === undefined ? [] : trustLines(defaultBranch, own.target)),
    ...(baseProfile === null && profile?.capture
      ? [`TEST PROFILE NOT YOUR OWN: ${whole(String(profilePath))} lies where a step can write, and origin/${trusted} holds none to compare it with, so what it adds is refused or printed (keep it outside the working copy and pass it with --profile)`]
      : []),
    ...degraded.refused,
    ...degraded.added,
    ...variables.lines,
    ...new Set(degraded.hosts),
    ...(envFiles.length ? [envLine(envFiles)] : []),
    ...privacy.lines,
    ...(configured ? [] : ['CAPTURE NOT CONFIGURED: the test profile names no capture recipe']),
    ...degraded.unavailable,
    ...degraded.linked,
    ...degraded.plan,
    ...degraded.cases,
    ...fetch.map(f => `fetch: ${f.line}`)
  ]

  return {
    schema: BRIEF_SCHEMA,
    change: null,
    platform: own.platform,
    pr: { url: own.url, number: own.identity.number, host: own.identity.host, project: own.identity.project },
    head: own.head,
    target: own.target,
    base: `origin/${own.target}`,
    root,
    profile: profilePath ?? null,
    scratch,
    scratchId: basename(scratch),
    tree,
    out,
    work,
    captureDir,
    fetch,
    linked: linkedRows,
    steps,
    recipes,
    tcs: tcs.map(({ id, title, recipe }) => ({ id, title, recipe })),
    needs,
    notRun,
    privacy: { allow: privacy.allow, deny: privacy.deny },
    passEnv: { every: variables.every, gate: variables.gate },
    lines
  }
}
