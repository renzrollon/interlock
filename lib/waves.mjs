// Deterministic wave planner.
//
// Turns a classified task list into an execution plan: which tasks run in which
// wave, in which parallel batch, on which model. Classification itself is a
// judgement call and stays with the model; everything downstream of it is
// mechanical and lives here.
//
// Two rules exist specifically to stop the classifier from harming the run:
//
//   1. Model clamp. Classifiers reliably over-assign `opus` to anything that
//      touches several files. The clamp keeps a task's recorded model at haiku
//      or sonnet below tier 5, and opus only on a true tier-5 task, so the
//      model cannot escalate itself. That clamped model is what a single-task
//      lane dispatches on. A lane of two or more tasks dispatches on opus only
//      when its hardest tier clears `LANE_CAPS.opusMinTier` (or every task
//      already carries opus, as in solo); otherwise it runs on sonnet. Every
//      clamp is reported.
//
//   2. Fan-out cap. A wave is a set of independent tasks, so the temptation is
//      to spawn all of them at once. The original implementation did exactly
//      that, which meant a classifier that put 30 tasks in group 1 spawned 30
//      parallel agents. Waves are chunked into batches of at most maxParallel.
//
//   3. Singleton fold. A classifier that mints a group per sequential slice of
//      one file turns 22 tasks into 15 waves, and each of those waves still
//      buys a record ping and — until the cap — an inter-wave verify. A 1-task
//      wave is ordering, not a checkpoint, so it is folded onto the previous
//      implementation wave as a later batch. Order survives; the checkpoint
//      does not. Every fold is reported.
//
//   4. Dependency edges. A group is a barrier and a path collision is a lane,
//      which left the classifier with no way to say "B needs A's output" when A
//      and B edit different files — so it minted a whole new section, dragging
//      every task independent of A along with it. `dependsOn` is that missing
//      signal: a task names the earlier tasks whose output it needs, and the
//      group is split into dependency LAYERS, each of which is a wave. The
//      singleton fold below then reclaims the checkpoint, so a precise edge
//      costs a later batch rather than an extra inter-wave verify. An edge is
//      additive — it can only push a task later than the section model already
//      put it — and a plan with no edges is planned exactly as it was before
//      this existed.
//
//   5. Lanes. A batch holds LANES, not tasks: a lane is an ordered task list
//      one agent executes start to finish. Tasks a path collision already
//      forced to run one after another gain nothing from separate agents —
//      isolating a task from the other edits to the file it is about to edit is
//      not isolation — and each separate agent pays its own spawn prefix. So
//      colliding tasks become one lane. Lanes in a batch are path-disjoint and
//      run in parallel; `LANE_CAPS.byTier` bounds how much one interruption can
//      discard, and a uniform override of 1 reproduces one agent per task.
//      Inside a layer a lane is a collision or a cohesion fold. A chain (rule 8)
//      is formed later, from batches, and does not change how those two are built.
//
//   6. Cohesion. Collision alone made every path-disjoint task its own agent,
//      however small: seven tasks each writing one `evals/*/case.yaml` were
//      seven spawns that then had to be told, by a hand-written eighth task,
//      what convention to agree on. So after collision components form, the
//      LOW-TIER ones in a layer pack greedily into shared lanes — next-fit,
//      hardest component first, bounded by that lane's per-tier cap. Tier 4 and
//      5 work is excluded on purpose: cross-file pattern-following is where a
//      fresh context per task still pays for itself. Every fold is reported.
//      Cohesion stays inside one dependency layer of one section.
//
//   7. Solo. A small change may be planned as ONE lane — every implementation
//      task in section, layer and id order, then every test task — run by one
//      opus agent inside the same verify-and-commit loop. The decision is made
//      inside a published envelope (`SOLO.maxTasks`): a flag wins, then the
//      classifier's recommendation if the change fits, then waves. The mode,
//      its source and its reason are on the plan, because a run that silently
//      changed its own shape is the failure the plan preview exists to remove.
//      A solo plan is not chain-fused. One agent for the whole change is already
//      what solo is.
//
//   8. Chain fusion. After the singleton fold, and inside the trailing test
//      wave, every run of consecutive batches that each hold exactly one lane
//      becomes one chain lane, packed next-fit under the same per-tier cap. A
//      batch of two or more lanes is left alone, so work that was going to run
//      concurrently still does. Fusion never crosses a wave. A chain runs in
//      the batch order it was fused from, never re-sorted by task id. Its model
//      follows `laneModel` — opus only when the hardest tier clears the
//      published floor, otherwise sonnet.
//
// The second half of this file *executes* that plan — as a state machine, not a
// runner. The orchestration is moving into a dynamic-workflow script, which can
// import nothing and has no filesystem, shell or agent access of its own; only
// the agents it spawns do work. So the engine below never spawns an agent,
// never runs a command and never touches fs. It is handed the run state plus
// the result of whatever just happened, and answers one question: what next.
//
// Every transition returns a NEW state and leaves its input untouched. That is
// not stylistic. A resumed run is replayed through the same transitions from
// cached agent results, so an engine that mutated in place would answer
// differently on the replay than it did on the first pass. The returned state is
// deep-frozen and JSON-safe so the property stays honest rather than aspirational.
//
// The caps are not restated here — they are read from `lib/limits.mjs`, because
// a cap written down twice is a cap that drifts. What the failure policy in
// `skills/ship/SKILL.md` describes in prose, this file decides.
//
// Pure: no fs, no agent, no I/O, no clock.
// Exposed to skills as `interlock waves --classified <file>`.

import { randomUUID } from 'node:crypto'

import { LIMITS, LANE_CAPS, SOLO, clampParallel } from './limits.mjs'
import { dependsOnIds, laneEffort, laneLabel, laneModel, laneTier, laneTitle } from './lane.mjs'
import { diffIndex, locatorPath } from './locators.mjs'
import { canonicalizePath, isDocsPath } from './risk.mjs'

/** Skip reason when a completed wave claimed only documentation paths. */
export const SKIP_VERIFY_DOCS = 'docs-only-wave'
/** Skip reason when LIMITS.interWaveVerifications checkpoints are already spent. */
export const SKIP_VERIFY_CAP = 'verify-cap-reached'
/**
 * Skip reason for the leading failing-test wave of a TDD change.
 *
 * The suite is SUPPOSED to be failing at that point, so the ordinary check
 * would spend `LIMITS.interWaveFixAttempts` trying to repair tests that were
 * just written on purpose, and then halt the run. The next wave's check is the
 * real gate: by then the implementation exists, and a still-red suite is a
 * genuine failure that correctly burns those attempts.
 */
export const SKIP_VERIFY_RED = 'red-wave-expected-failing'
/**
 * Skip reason for a wave's check that waits for implementation a failing-test
 * wave is owed. Until a later implementation wave has run, the suite is red
 * because the planned code does not exist, so a check could only report that.
 * The check after the last implementation wave is the gate and keeps its whole
 * fix budget. A wait is a skipped verification, never an unresolved failure.
 */
export const SKIP_VERIFY_RED_OWED = 'red-suite-implementation-owed'

export const DEFAULT_MAX_PARALLEL = 8

/** A lane whose tasks were joined by a canonical-path collision. */
export const LANE_COLLISION = 'collision'
/** A lane packing several path-disjoint low-tier components from one layer. */
export const LANE_COHESION = 'cohesion'
/** The single lane of a solo plan: the whole change, in order, on one agent. */
export const LANE_SOLO = 'solo'
/** A lane fused from consecutive single-lane batches of one wave. */
export const LANE_CHAIN = 'chain'

/** The two plan shapes. `auto` is not one — it is the absence of an override. */
export const MODE_WAVES = 'waves'
export const MODE_SOLO = 'solo'

const MODES = new Set([MODE_WAVES, MODE_SOLO])

const MODELS = new Set(['haiku', 'sonnet', 'opus'])

function fail(message) {
  const err = new Error(message)
  err.userFacing = true
  throw err
}

// Apply the clamp to one task, returning a clamp record when it changed.
function clampModel(task) {
  const before = task.model
  if (task.tier < 5 || task.model !== 'opus') {
    task.model = task.model === 'haiku' ? 'haiku' : 'sonnet'
  }
  if (task.model === before) return null
  return { id: task.id, from: before, to: task.model, tier: task.tier }
}

/**
 * One task's predicted paths, as canonical identities paired with the spelling
 * its author wrote.
 *
 * THIS IS THE ONLY READER of `task.paths` in this module. The collision key,
 * the changed-file dedup and the docs-only test all go through it, because the
 * defect it closes was never "the collision map used the wrong key" — it was
 * "three readers of one value each did their own thing, and two of them were
 * never looked at". Fixing the reported call site while its siblings stay on
 * the raw form is how the original bug survives its own fix.
 *
 * A path that cannot be placed inside the repository (absolute, or escaping the
 * root) yields `canonical: null`. It is reported, and it never becomes a key:
 * an identity we cannot compute is not an identity that matches nothing.
 *
 * @param {object} task
 * @returns {Array<{authored: string, canonical: string|null}>}
 */
function predictedPaths(task) {
  const raw = task && Array.isArray(task.paths) ? task.paths : []
  const out = []
  for (const authored of raw) {
    if (typeof authored !== 'string' || !authored.trim()) continue
    out.push({ authored, canonical: canonicalizePath(authored) })
  }
  return out
}

/** Every predicted path in a task list that cannot be used as an identity. */
function unusablePaths(tasks) {
  const out = []
  for (const t of tasks) {
    for (const p of predictedPaths(t)) {
      if (p.canonical === null) out.push({ id: t.id, path: p.authored })
    }
  }
  return out
}

function chunk(items, size) {
  const out = []
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size))
  return out
}

/**
 * Hardest first, within a group.
 *
 * Tasks in a group are independent and run in parallel, so this changes nothing
 * until the group is wider than `maxParallel` and gets split into batches. Then
 * it decides which tasks go in batch one — and the tier-5 task is the one whose
 * failure means the design was wrong. Discovering that in the first batch is
 * cheaper than discovering it in the third, after the wave's budget is spent.
 * This is the Boehm/spiral "riskiest first" ordering, applied inside a wave
 * rather than across a release.
 *
 * Tie-break on id so the plan is deterministic: the same classified input must
 * produce the same batches on every run, or nothing downstream is reproducible.
 */
function byHardestFirst(a, b) {
  if (b.tier !== a.tier) return b.tier - a.tier
  return String(a.id).localeCompare(String(b.id))
}

// Per-task shape only. The dependency check is a SEPARATE call because it needs
// the resolved red wave, and the red wave can only be resolved once the tasks
// are known to be well-formed — so the two cannot happen in one pass.
function validateShape(input) {
  if (!input || typeof input !== 'object') fail('classified input must be a JSON object')
  if (!Array.isArray(input.tasks)) fail('classified input must have a "tasks" array')

  const seen = new Set()
  input.tasks.forEach((t, i) => {
    const at = `tasks[${i}]`
    if (!t || typeof t !== 'object') fail(`${at} must be an object`)
    if (typeof t.id !== 'string' || !t.id.trim()) fail(`${at}.id must be a non-empty string`)
    if (seen.has(t.id)) fail(`${at}.id "${t.id}" is duplicated`)
    seen.add(t.id)
    if (!Number.isInteger(t.group)) fail(`${at}.group must be an integer (task ${t.id})`)
    if (typeof t.description !== 'string' || !t.description.trim()) {
      fail(`${at}.description must be a non-empty string (task ${t.id})`)
    }
    if (!Number.isInteger(t.tier) || t.tier < 1 || t.tier > 5) {
      fail(`${at}.tier must be an integer 1-5 (task ${t.id})`)
    }
    if (!MODELS.has(t.model)) {
      fail(`${at}.model must be one of haiku|sonnet|opus (task ${t.id})`)
    }
    if (typeof t.isTestTask !== 'boolean') {
      fail(`${at}.isTestTask must be a boolean (task ${t.id})`)
    }
    // `paths` is optional by design. A classifier that cannot predict which
    // files a task will touch must be able to say nothing rather than guess —
    // an invented path would produce a re-group that costs a wave of
    // parallelism for no reason. Shape is checked; content never is.
    if (t.paths !== undefined) {
      if (!Array.isArray(t.paths) || t.paths.some(p => typeof p !== 'string')) {
        fail(`${at}.paths must be an array of strings when present (task ${t.id})`)
      }
    }
    // `dependsOn` is optional the way `paths` is optional — a classifier that
    // sees no dependency says nothing — but unlike `paths` it is a STRUCTURAL
    // claim, so its content is checked too (below). A wrong path costs a
    // needless serialization; a wrong edge is a task that runs before the work
    // it needed, which is the failure this planner exists to prevent.
    if (t.dependsOn !== undefined) {
      if (
        !Array.isArray(t.dependsOn) ||
        t.dependsOn.some(d => typeof d !== 'string' || !d.trim())
      ) {
        fail(`${at}.dependsOn must be an array of non-empty strings when present (task ${t.id})`)
      }
    }
  })
}

/**
 * Check the dependency edge set fail-closed: every reference resolves, no edge
 * points at work that runs later, and the graph is acyclic.
 *
 * Nothing here is repaired. Dropping an unresolved reference or breaking a
 * cycle would produce a plan that looks successful and runs in the wrong order,
 * which is strictly worse than a halt naming the cause — the same reason an
 * out-of-repo `paths` entry is reported rather than normalized into scope.
 *
 * Two rejections beyond "dangling or cyclic" exist because the planner cannot
 * honour those edges at all, and silently ignoring them is the degradation this
 * is here to refuse:
 *
 *   - An edge pointing at a LATER numbered section. Sections are a barrier the
 *     edge cannot override (a section-predecessor is always earlier), so such
 *     an edge asks for an order the section model already forbids.
 *   - An implementation task depending on a TEST task. Test tasks are deferred
 *     to a single trailing wave, so the dependency could never be satisfied.
 *     The ONE exception is a test task in the red wave of a TDD change: that
 *     one is not deferred, it runs first, and "make the failing suite pass" is
 *     exactly the dependency an author of such a change means.
 *   - A RED-WAVE task depending on anything outside the red wave. This
 *     rejection exists only because the exception above does: a deferred test
 *     task ran last, so any edge it declared was satisfiable and none was
 *     checked. A red-wave task runs FIRST, so the same edge now names work
 *     that has not happened yet.
 *
 * @param {Array} tasks
 * @param {number|null} redWave the group that runs as the leading failing-test
 *   wave, or null. Null is the whole of today's behaviour: `t.group === null`
 *   is never true for a validated task, so every branch below collapses to the
 *   rule it had before this parameter existed.
 */
function validateDependencies(tasks, redWave = null) {
  const byId = new Map(tasks.map(t => [t.id, t]))
  const inRedWave = task => redWave !== null && task.group === redWave

  for (const t of tasks) {
    for (const dep of dependsOnIds(t)) {
      if (!byId.has(dep)) {
        fail(`task ${t.id} depends on "${dep}", which is not a task in this plan`)
      }
      const target = byId.get(dep)
      if (!t.isTestTask && target.isTestTask && !inRedWave(target)) {
        fail(
          `task ${t.id} depends on test task ${dep}, which runs in the trailing test wave — ` +
            `a dependency can only name work that runs earlier`
        )
      }
      // The red wave runs first, so nothing it declares can point outward.
      // Unchecked before this existed and correct then: a deferred test task
      // ran after everything, so any edge it named had already happened.
      if (inRedWave(t) && !inRedWave(target)) {
        fail(
          `task ${t.id} runs in the red wave (section ${redWave}) and depends on ${dep}, which ` +
            `runs after it — a leading failing-test wave cannot depend on the work it pins`
        )
      }
      // No backward-edge check is needed for a red-wave TARGET, and that is a
      // consequence rather than an omission: `resolvePlanRedWave` only honours
      // a claim on the LOWEST group, so a red target is always in the first
      // section and no task can sit earlier than it. If that invariant is ever
      // relaxed, this is the check that has to come back.
      if (!t.isTestTask && !target.isTestTask && target.group > t.group) {
        fail(
          `task ${t.id} (section ${t.group}) depends on ${dep} (section ${target.group}), which ` +
            `runs in a later section — a dependency can only name work that runs earlier`
        )
      }
    }
  }

  // Depth-first, naming the ids on the cycle rather than reporting that one
  // exists: "there is a cycle" is not something an author can act on.
  const UNVISITED = 0
  const ON_STACK = 1
  const DONE = 2
  const marks = new Map()
  const stack = []
  const walk = id => {
    const mark = marks.get(id) || UNVISITED
    if (mark === DONE) return
    if (mark === ON_STACK) {
      const from = stack.indexOf(id)
      fail(`dependency cycle: ${[...stack.slice(from), id].join(' → ')}`)
    }
    marks.set(id, ON_STACK)
    stack.push(id)
    for (const dep of dependsOnIds(byId.get(id))) walk(dep)
    stack.pop()
    marks.set(id, DONE)
  }
  for (const t of tasks) walk(t.id)
}

/**
 * Split one task set into dependency layers: everything with no dependency
 * inside the set, then everything that depended only on that, and so on.
 *
 * The layer index IS the topological depth over the set's own edges, so layer 0
 * runs first and a task is always in a strictly later layer than everything it
 * depends on. Edges leaving the set are ignored HERE and satisfied elsewhere:
 * a set is either one numbered section (whose predecessors are whole earlier
 * waves) or the trailing test wave (which runs after every implementation
 * wave), so an outbound edge is already ordered by the wave sequence.
 *
 * Order inside a layer is the caller's order, untouched. Re-sorting would be
 * invisible until it changed which tasks share a batch in an edge-free plan,
 * which is exactly the byte-identical guarantee this must not spend.
 *
 * With no edges every task is depth 0, so this returns `[tasks]` — one layer,
 * in the order it was handed, and every caller behaves as it did before.
 */
function layerByDependencies(tasks) {
  const inSet = new Map(tasks.map(t => [t.id, t]))
  const depth = new Map()
  const onStack = new Set()

  const depthOf = id => {
    if (depth.has(id)) return depth.get(id)
    // `validate` rejects cycles before any plan is built, but `makeWave` lanes a
    // replan whose tasks never went through it. A cycle there is a halt, not an
    // infinite descent.
    if (onStack.has(id)) fail(`dependency cycle through task ${id}`)
    onStack.add(id)
    let d = 0
    for (const dep of dependsOnIds(inSet.get(id))) {
      if (!inSet.has(dep)) continue
      d = Math.max(d, depthOf(dep) + 1)
    }
    onStack.delete(id)
    depth.set(id, d)
    return d
  }

  const layers = []
  for (const t of tasks) {
    const d = depthOf(t.id)
    while (layers.length <= d) layers.push([])
    layers[d].push(t)
  }
  return layers
}

/**
 * Ascending task id, natural order, so `1.9` sorts before `1.10`.
 *
 * This is the order tasks run in inside a lane. It is authored order, not tier
 * order: sequential same-file work is ordered work, and a tier is a statement
 * about difficulty, never about what depends on what.
 */
function byTaskId(a, b) {
  return String(a.id).localeCompare(String(b.id), 'en', { numeric: true })
}

/**
 * Where a planned lane or collision sits, for a report. A null group is the
 * trailing test wave, which has no group number — naming it "wave null" would
 * be a worse report than naming it what it is.
 */
function laneWhere(group) {
  return group === null || group === undefined ? 'the test wave' : `wave ${group}`
}

/** Every canonical path a lane's tasks claim, deduplicated. */
function laneCanonicalPaths(lane) {
  const out = new Set()
  for (const t of lane) {
    for (const p of predictedPaths(t)) if (p.canonical !== null) out.add(p.canonical)
  }
  return out
}

/**
 * The effective per-tier lane cap table for one plan: the published table with a
 * uniform override applied as a CEILING over every tier.
 *
 * A ceiling rather than a replacement, because the override's documented purpose
 * is rollback: an override of 1 must reproduce one agent per task exactly, for
 * cohesion lanes as well as collision lanes. Raising a tier's cap above the
 * published table is deliberately not possible — the table is where a cap is
 * stated, and a caller that could exceed it would be a second statement.
 *
 * @param {number} [override] uniform ceiling; ignored unless a positive integer
 * @returns {Record<number, number>} tier → cap, a fresh object every call
 */
export function effectiveLaneCaps(override) {
  const ceiling = Number.isInteger(override) && override > 0 ? override : null
  const out = {}
  for (const [tier, cap] of Object.entries(LANE_CAPS.byTier)) {
    out[tier] = ceiling === null ? cap : Math.min(cap, ceiling)
  }
  return out
}

/**
 * The cap that bounds a lane of `tier`, read off an effective table.
 *
 * Tier 0 — a lane whose tasks carry no readable tier — uses the tier-1 entry.
 * That is the same fallback `laneEffort` makes for an unreadable tier, and it
 * errs toward the most permissive cap on the least demanding work.
 */
function capForTier(caps, tier) {
  const table = caps && typeof caps === 'object' ? caps : LANE_CAPS.byTier
  const cap = table[tier] ?? table[1] ?? LANE_CAPS.byTier[1]
  return Number.isInteger(cap) && cap > 0 ? cap : 1
}

// The lane rule — tier, label, title, model, effort — lives in `lib/lane.mjs`,
// a module the engine can load (draw-wave-plan-and-handoff-graph-from-the-cli
// design D3). Re-exported so every importer of it from here is unchanged.
export { laneEffort, laneGist, laneLabel, laneModel, laneName, laneTier, laneTitle, TITLE_SEPARATOR } from './lane.mjs'

/**
 * Group a group's tasks into lanes: connected components over canonical-path
 * collisions, ordered by task id, split at the lane cap.
 *
 * Two tasks join when they claim a common canonical path, directly or through
 * another task — component membership, not pairwise chaining. With tasks
 * A[x,y], B[x] and C[y], pairwise chaining would put B and C in different
 * lanes that both run beside A's writes.
 *
 * The key is the CANONICAL path, never the authored spelling. Keyed on raw
 * text, `src/a.ts` and `./src/a.ts` are two identities for one file, so the
 * two tasks claiming them would run concurrently and one would silently
 * overwrite the other. The spelling the author wrote is still what gets
 * reported — a report naming a path the task author does not recognize is a
 * worse report.
 *
 * A path that cannot be canonicalized joins nothing: an identity we could not
 * compute is not an identity that matches everything, and the plan reports it
 * rather than normalizing it into scope.
 *
 * WHAT THIS DOES NOT DO. `paths` is a model's prediction, so a task that edits
 * a file it never named is still unguarded. This narrows the race; it does not
 * close it.
 */
function buildLanes(tasks, serialized, group, laneCaps) {
  // Components are built in task-id order so the first claimant of a path is
  // the earliest task, which is both what a lane runs first and what the
  // collision report should name as the holder.
  const ordered = tasks.slice().sort(byTaskId)
  const parent = ordered.map((_, i) => i)
  const find = i => {
    while (parent[i] !== i) {
      parent[i] = parent[parent[i]]
      i = parent[i]
    }
    return i
  }
  const union = (a, b) => {
    const ra = find(a)
    const rb = find(b)
    if (ra === rb) return
    // Lower index wins so a component's root is its earliest task.
    if (ra < rb) parent[rb] = ra
    else parent[ra] = rb
  }

  const owner = new Map()
  ordered.forEach((t, i) => {
    let reported = false
    for (const p of predictedPaths(t)) {
      if (p.canonical === null) continue
      if (owner.has(p.canonical)) {
        const held = owner.get(p.canonical)
        if (!reported) {
          serialized.push({
            id: t.id,
            group,
            path: p.authored,
            conflictsWith: ordered[held].id
          })
          reported = true
        }
        union(held, i)
      } else {
        owner.set(p.canonical, i)
      }
    }
  })

  const components = new Map()
  ordered.forEach((t, i) => {
    const root = find(i)
    if (!components.has(root)) components.set(root, [])
    components.get(root).push(t)
  })

  // Hardest component first, for the same reason tasks used to sort that way:
  // when the group is wider than maxParallel, the component whose failure means
  // the design was wrong should be in the first batch, not the third. Split
  // lanes of one component are emitted in order right after each other, so the
  // packer below can only ever push a later sibling into a later batch.
  //
  // The order is also what makes cohesion's cap safe: eligible components are a
  // suffix of this ranking (eligibility is `tier <= cohesionMaxTier`, and the
  // ranking is by descending tier), so the FIRST component to join an open
  // cohesion lane is its hardest, and the lane's cap is fixed from that moment.
  // A cap can never shrink under a lane that already filled it.
  const ranked = [...components.values()].sort((a, b) => {
    const ta = laneTier(a)
    const tb = laneTier(b)
    if (tb !== ta) return tb - ta
    return byTaskId(a[0], b[0])
  })

  const lanes = []
  // One open lane, walked in ranked order — next-fit, not first-fit. First-fit
  // packs marginally tighter but lets a later small component slip into an
  // earlier lane whose tier it does not share, which makes "which agent got this
  // task" harder to read off the plan. Next-fit is one open lane, one rule, one
  // line in the preview.
  let open = null
  const close = () => {
    if (!open) return
    // Sorted by id exactly as a collision lane is: two components merged by
    // cohesion may interleave, which is authored order and runs inside one
    // agent, so no concurrency guarantee is spent on it.
    if (open.parts > 1) open.tasks.sort(byTaskId)
    lanes.push(open)
    open = null
  }

  for (const component of ranked) {
    const tier = laneTier(component)
    const cap = capForTier(laneCaps, tier)

    // Ineligible (tier above the cohesion ceiling), or too long to pack at all:
    // its own lane, or its own sequential lanes when it exceeds the cap. Closing
    // the open lane keeps next-fit's invariant honest — one open lane, appended
    // to in ranked order — rather than leaving a stale lane behind an emission.
    if (tier > LANE_CAPS.cohesionMaxTier || component.length > cap) {
      close()
      for (const part of chunk(component, cap)) {
        lanes.push({ tasks: part, kind: LANE_COLLISION, tier: laneTier(part), cap })
      }
      continue
    }

    if (open && open.tasks.length + component.length <= capForTier(laneCaps, Math.max(open.tier, tier))) {
      open.tasks.push(...component)
      open.parts += 1
      continue
    }
    close()
    open = { tasks: component.slice(), kind: LANE_COLLISION, tier, cap, parts: 1 }
  }
  close()

  // A lane holding more than one COMPONENT was joined by cohesion; a lane
  // holding one component (whole, or a cap-sized slice of it) was joined by a
  // collision. The distinction is not cosmetic — it is what the preview reports,
  // and it cannot be derived after the fact: the two halves of a split star
  // component are path-disjoint from each other, so a lane that re-derived its
  // kind from its own connectivity would call that split a cohesion fold.
  for (const lane of lanes) {
    if (lane.parts > 1) {
      lane.kind = LANE_COHESION
      lane.tier = laneTier(lane.tasks)
      lane.cap = capForTier(laneCaps, lane.tier)
    }
    delete lane.parts
  }
  return lanes
}

/**
 * Pack lanes into batches that never co-schedule two lanes claiming the same
 * path, and never exceed maxParallel lanes.
 *
 * Lanes from different components are path-disjoint by construction, so the
 * only collision the packer can see is between the split halves of a component
 * too long for the cap — which is exactly the pair that must stay sequential.
 *
 * The two deferral kinds are deliberately distinct. A lane pushed out because
 * the batch was full is path-disjoint from everything in it, so it waits for a
 * later batch; it is never folded into another lane's agent, which would
 * serialize work the planner deliberately parallelized.
 */
function packLanes(entries, maxParallel) {
  const remaining = entries.slice()
  // The lanes are already built, so each one's path set is immutable for the
  // life of this call. Computed once here rather than inside the loop: a lane
  // deferred across k batches would otherwise be re-walked k times.
  const pathSets = new Map(entries.map(e => [e, laneCanonicalPaths(e.tasks)]))
  const batches = []
  while (remaining.length) {
    const batch = []
    const claimed = new Set()
    const deferred = []
    for (const entry of remaining) {
      const paths = pathSets.get(entry)
      let clash = false
      for (const p of paths) {
        if (claimed.has(p)) {
          clash = true
          break
        }
      }
      if (clash || batch.length >= maxParallel) {
        deferred.push(entry)
        continue
      }
      batch.push(entry.tasks)
      for (const p of paths) claimed.add(p)
    }
    if (!batch.length) {
      batch.push(remaining[0].tasks)
      deferred.length = 0
      deferred.push(...remaining.slice(1))
    }
    batches.push(batch)
    remaining.length = 0
    remaining.push(...deferred)
  }
  return batches
}

/**
 * A group's tasks as batches of lanes, plus the lane entries that describe them.
 *
 * A batch is a list of lanes run in parallel; a lane is a list of tasks run in
 * order by one agent. Today's pre-lane behaviour is the case where every lane
 * holds exactly one task, which is what a uniform cap of 1 reproduces exactly.
 *
 * The entries are returned beside the batches rather than attached to them
 * because a lane IS a plain array of tasks — the shape every consumer, the run
 * state and `plan.json` already expect — and a property hung on an array does
 * not survive `JSON.stringify`. Each entry's `tasks` is the very array placed in
 * a batch, so the caller can report a lane's kind without re-deriving it.
 */
function collisionAwareChunk(tasks, maxParallel, serialized, group, laneCaps) {
  const entries = buildLanes(tasks, serialized, group, laneCaps)
  return { batches: packLanes(entries, maxParallel), entries }
}

/** Every task in a wave, in execution order, regardless of lane nesting. */
function waveTasks(wave) {
  const batches = wave && Array.isArray(wave.batches) ? wave.batches : []
  return batches.flat(2)
}

/** Every lane in a wave, in execution order. */
function waveLanes(wave) {
  const batches = wave && Array.isArray(wave.batches) ? wave.batches : []
  return batches.flat(1)
}

/**
 * Fold every 1-task implementation wave onto the wave before it.
 *
 * A wave boundary is a checkpoint: a record ping, and until the cap an
 * inter-wave verification. A wave holding a single task buys that checkpoint to
 * express one thing — that its task runs after the previous wave's. A later
 * *batch* of the previous wave expresses exactly the same ordering and costs
 * nothing, so that is where the task goes.
 *
 * What is deliberately not folded:
 *
 *   - A leading singleton. With no previous implementation wave there is
 *     nothing to fold onto, and inventing one would reorder the run.
 *   - Two waves that each hold two or more tasks. Their boundary is a real
 *     checkpoint between two sets of parallel work, not a staircase.
 *   - The trailing test wave, in either direction. It is deferred on purpose
 *     so a cross-cutting failure is diagnosed once, against finished work.
 *
 * The batches are appended as they were planned, which is what makes D3's
 * split-only `adoptWave` load-bearing: a folded task with a disjoint path has
 * no collision to keep it out of batch 0, so only the batch boundary the plan
 * recorded keeps it from running too early.
 *
 * @param {Array<{group: number, taskCount: number, batches: Array}>} planned
 * @returns {{waves: Array, folded: Array<{id: string, from: number, to: number}>}}
 */
function foldSingletonWaves(planned) {
  const waves = []
  const folded = []
  for (const wave of planned) {
    const previous = waves[waves.length - 1]
    // Never fold NON-RED work onto the red wave. Folding is "ordering, not a
    // checkpoint", which is true between two implementation waves and false
    // here: the red wave's whole content is a suite that is supposed to be
    // failing, so absorbing the work that makes it pass into the same wave
    // would erase the boundary the shape exists to draw — and hand the merged
    // wave the red wave's skipped verification. A red layer folding onto an
    // earlier red layer is still just ordering, and still folds.
    const ontoRed = previous && previous.red === true && wave.red !== true
    if (wave.taskCount === 1 && previous && !ontoRed) {
      const [task] = waveTasks(wave)
      previous.batches.push(...wave.batches)
      previous.taskCount += wave.taskCount
      folded.push({ id: task.id, from: wave.group, to: previous.group })
      continue
    }
    waves.push(wave)
  }
  return { waves, folded }
}

/**
 * Fuse consecutive single-lane batches of one wave into chain lanes.
 *
 * A batch of one lane buys no parallelism, so next-fit appends it to the open
 * chain while the chain stays within the cap for the hardest tier across the
 * chain and the lane being appended. A batch of two or more lanes closes the
 * open chain and is emitted untouched. A chain drawn from a single batch keeps
 * that batch's array identity; a chain drawn from two or more is one new lane,
 * in batch order, never re-sorted by task id.
 *
 * @param {Array<Array<Array>>} batches
 * @param {Record<number, number>} laneCaps
 * @returns {{batches: Array, chains: Array}}
 */
function fuseSerialBatches(batches, laneCaps) {
  const out = []
  const chains = []
  let open = null

  const emitOpen = () => {
    if (!open) return
    if (open.sources === 1) {
      out.push(open.batch)
    } else {
      const lane = open.tasks
      out.push([lane])
      chains.push({
        tasks: lane,
        ids: lane.map(t => t.id),
        fusedBatches: open.sources,
        tier: open.tier,
        cap: capForTier(laneCaps, open.tier)
      })
    }
    open = null
  }

  for (const batch of batches) {
    if (!Array.isArray(batch) || batch.length !== 1) {
      emitOpen()
      out.push(batch)
      continue
    }
    const lane = batch[0]
    const tier = laneTier(lane)
    if (open) {
      const hardest = Math.max(open.tier, tier)
      if (open.tasks.length + lane.length <= capForTier(laneCaps, hardest)) {
        open.tasks.push(...lane)
        open.tier = hardest
        open.sources += 1
        continue
      }
      emitOpen()
    }
    open = { tasks: lane.slice(), tier, sources: 1, batch }
  }
  emitOpen()
  return { batches: out, chains }
}

/**
 * Every claimed path on every task is documentation.
 *
 * Missing paths → not docs-only, and a path that could not be canonicalized →
 * not docs-only either. "We could not place this file in the repo" is unknown,
 * and unknown is never a reason to skip a verification checkpoint.
 */
export function isDocsOnlyWave(wave) {
  const tasks = waveTasks(wave)
  if (!tasks.length) return false
  for (const t of tasks) {
    const paths = predictedPaths(t)
    if (!paths.length) return false
    if (paths.some(p => p.canonical === null || !isDocsPath(p.canonical))) return false
  }
  return true
}

/**
 * The wave's changed-file set: deduplicated by canonical identity, reported in
 * the spelling each task's author wrote.
 *
 * This feeds `verify plan --changed`. Deduplicating on raw text let one file
 * spelled two ways inflate the changed set a verification is scoped to.
 */
function uniquePaths(wave) {
  const out = []
  const seen = new Set()
  for (const t of waveTasks(wave)) {
    for (const p of predictedPaths(t)) {
      // Prefixed with "./" because canonicalizePath never returns a leading
      // "./", so an unusable path can never collide with a real canonical
      // identity. (This used to be a literal NUL byte, which made the whole
      // module read as binary to grep.)
      const key = p.canonical === null ? `./unusable:${p.authored}` : p.canonical
      if (seen.has(key)) continue
      seen.add(key)
      out.push(p.authored)
    }
  }
  return out
}

/**
 * Which shape to plan in: flag, then the classifier inside the envelope, then
 * waves. Pure, and the only place the precedence is written down.
 *
 * A flag may exceed the envelope and is warned about; a classifier
 * recommendation may not, and its refusal is warned about too. Both directions
 * are spoken because the operator's question at a plan preview is always "why is
 * it doing it this way", and an unexplained mode is an unanswerable one.
 *
 * An absent, unrecognized or `waves` recommendation is waves with no warning, so
 * a `classified.json` written before this field existed plans exactly as before.
 *
 * @param {unknown} override `opts.mode`
 * @param {unknown} recommended `input.recommendedMode`
 * @param {unknown} reason `input.modeReason`
 * @param {number} taskCount every task the lane would hold
 */
function decideMode(override, recommended, reason, taskCount) {
  const warnings = []
  // Contradictory input is rejected before planning rather than resolved by
  // order: last-wins would silently pick one of two things the caller asked for.
  if (Array.isArray(override)) {
    const asked = [...new Set(override.map(m => String(m)))]
    fail(
      `contradictory mode overrides (${asked.join(' and ')}) — pass exactly one of ` +
        `${MODE_SOLO}|${MODE_WAVES}`
    )
  }
  if (override !== undefined && override !== null && !MODES.has(override)) {
    fail(`unknown mode override ${JSON.stringify(override)} — expected ${MODE_SOLO}|${MODE_WAVES}`)
  }

  // Carried verbatim but bounded by the handoff budget, so a runaway reason
  // cannot bloat every plan, every fingerprint and every preview that echoes it.
  const carried =
    typeof reason === 'string' && reason.trim()
      ? reason.trim().slice(0, LIMITS.maxHandoffChars)
      : null

  if (MODES.has(override)) {
    if (override === MODE_SOLO && taskCount > SOLO.maxTasks) {
      warnings.push(
        `solo forced by flag: ${taskCount} tasks exceeds the published envelope of ` +
          `${SOLO.maxTasks} — the whole change runs on one agent by explicit request`
      )
    }
    return { mode: override, modeSource: 'flag', modeReason: null, warnings }
  }

  if (recommended === MODE_SOLO) {
    if (taskCount <= SOLO.maxTasks) {
      return { mode: MODE_SOLO, modeSource: 'classifier', modeReason: carried, warnings }
    }
    warnings.push(
      `classifier recommended solo for ${taskCount} tasks; the envelope is ${SOLO.maxTasks}, ` +
        `planned as waves`
    )
  }
  return { mode: MODE_WAVES, modeSource: 'default', modeReason: null, warnings }
}

/**
 * Every task in solo order: implementation by (group, dependency layer, id),
 * then tests by (layer, id).
 *
 * The order is the whole ordering guarantee of a solo plan. There are no batch
 * boundaries left to express "after" with, so a section barrier and a
 * `dependsOn` edge are both honoured by sequence inside the one agent — which is
 * why layer beats id here, and why the edge report is still emitted.
 *
 * @returns {{lane: Array, deferred: Array}}
 */
function soloOrder(groups, byGroup, testTasks) {
  const lane = []
  const deferred = []
  const orderLayers = (tasks, group) => {
    const layers = layerByDependencies(tasks)
    layers.forEach((layer, depth) => {
      if (depth > 0) {
        const earlier = new Set(layers.slice(0, depth).flat().map(t => t.id))
        for (const t of layer) {
          deferred.push({ id: t.id, group, after: dependsOnIds(t).filter(d => earlier.has(d)) })
        }
      }
      lane.push(...layer.slice().sort(byTaskId))
    })
  }
  for (const group of groups) orderLayers(byGroup.get(group), group)
  if (testTasks.length) orderLayers(testTasks, null)
  return { lane, deferred }
}

/**
 * Adjudicate the caller's red-wave claim against the classified tasks.
 *
 * Two ways a claim is refused, both structural and both checkable here without
 * knowing anything about where the claim came from:
 *
 *   - The group holds no test task. Then there is no failing suite to run
 *     first, and honouring the claim would only skip that wave's verification.
 *   - The group is not the lowest one present. A failing-test section that runs
 *     after implementation is not a red wave; treating it as one would move
 *     tests earlier than the author put them, in a change they did not write
 *     for TDD.
 *
 * A non-integer is not a refusal, it is the absence of a claim — that is how
 * every non-TDD run arrives here.
 *
 * @returns {{group: number|null, refused: string|null}}
 */
function resolvePlanRedWave(requested, tasks) {
  if (!Number.isInteger(requested)) return { group: null, refused: null }
  const inGroup = tasks.filter(t => t.group === requested)
  if (!inGroup.length) {
    return { group: null, refused: `no task is classified in section ${requested}` }
  }
  if (!inGroup.some(t => t.isTestTask)) {
    return {
      group: null,
      refused: `section ${requested} holds no test task, so there is no failing suite to run first`
    }
  }
  const lowest = Math.min(...tasks.map(t => t.group))
  if (requested !== lowest) {
    return {
      group: null,
      refused:
        `section ${requested} is not the first section (section ${lowest} runs earlier), and a ` +
        `failing-test section that runs after implementation is not a red wave`
    }
  }
  return { group: requested, refused: null }
}

/**
 * @param {{tasks: Array, recommendedMode?: string, modeReason?: string}} input
 *   classified tasks, optionally carrying the classifier's mode recommendation
 * @param {{maxParallel?: number, maxTasksPerAgent?: number, mode?: string}} opts
 *   `maxTasksPerAgent` is a UNIFORM CEILING over every tier's published cap for
 *   this plan only; the caps themselves stay stated once in `LANE_CAPS.byTier`.
 *   It is an override because 1 is the documented rollback lever — it reproduces
 *   one agent per task exactly, cohesion included — and a lever nothing can pull
 *   is not a lever. `mode` forces `solo` or `waves`; absent, the classifier's
 *   recommendation is honoured inside the published envelope.
 *
 *   `redWave` is the group that runs as a LEADING failing-test wave instead of
 *   being deferred — the execution half of the TDD task shape. It is resolved by
 *   the caller (`resolveRedWave` in `lib/red-wave.mjs`) from the `tasks.md` marker or
 *   an explicit flag, never inferred here: this module is pure and cannot read
 *   the file the shape was written in. Absent — which is every change that is
 *   not authored for TDD — every branch it gates collapses to the behaviour this
 *   planner had before it existed.
 */
export function planWaves(input, opts = {}) {
  validateShape(input)

  const maxParallel = Number.isInteger(opts.maxParallel) && opts.maxParallel > 0
    ? opts.maxParallel
    : DEFAULT_MAX_PARALLEL
  const laneCaps = effectiveLaneCaps(opts.maxTasksPerAgent)

  // Copy so the caller's objects are never mutated by the clamp.
  const tasks = input.tasks.map(t => ({ ...t }))

  // Refused rather than honoured when it names nothing runnable: a red wave is
  // a claim about the task list, and a claim the task list contradicts must not
  // reorder the run. Refusing is a null here plus a warning below — never a
  // halt, because the change is still perfectly implementable in the ordinary
  // shape, and never silence, because a shape the operator asked for and did
  // not get is exactly the thing that has to be said out loud.
  const redWave = resolvePlanRedWave(opts.redWave, tasks)
  validateDependencies(tasks, redWave.group)

  const clamped = []
  for (const t of tasks) {
    const record = clampModel(t)
    if (record) clamped.push(record)
  }

  const decision = decideMode(opts.mode, input.recommendedMode, input.modeReason, tasks.length)

  // The red wave's test tasks are planned as an ordinary implementation wave —
  // they keep their group, and therefore their lanes, batches, cohesion folds
  // and model clamp, all unchanged. Everything else defers as it always has.
  //
  // With no red wave `t.group === null` is never true for a validated task, so
  // this is the same partition it was before, expression for expression.
  const implTasks = tasks.filter(t => !t.isTestTask || t.group === redWave.group)
  const testTasks = tasks.filter(t => t.isTestTask && t.group !== redWave.group)

  const byGroup = new Map()
  for (const t of implTasks) {
    if (!byGroup.has(t.group)) byGroup.set(t.group, [])
    byGroup.get(t.group).push(t)
  }

  // Waves are the distinct classified group numbers, ascending. Groups execute
  // in order; tasks inside a group that claim the same path become later
  // batches of that wave, not a new group.
  const groups = [...byGroup.keys()].filter(g => byGroup.get(g).length).sort((a, b) => a - b)

  const solo = decision.mode === MODE_SOLO

  const serialized = []
  const deferred = []
  const laneEntries = []
  const promoted = []
  const chains = []
  let planned = []
  let waves = []
  let folded = []
  let testWave = null
  let widest = 0
  // Post-fold, pre-fusion. Solo never fuses, and its lane count is 1, so the
  // serial warning's threshold is the same either way.
  let preFusionLaneCount = 0

  if (solo) {
    // Every task on one agent, so there is nothing to pack: `foldSingletonWaves`,
    // `packLanes` and the collision report are all answers to "what may run
    // beside what", and in a lane of one agent that question has no content.
    // What survives is the ORDER, which is the whole ordering guarantee here.
    //
    // Promotion happens after the clamp, not instead of it. The clamp's job is to
    // stop the CLASSIFIER escalating itself to opus; handing one agent the whole
    // change is the planner's own decision, so it is recorded as a promotion
    // rather than smuggled in as a classification.
    for (const t of tasks) {
      if (t.model === 'opus') continue
      promoted.push({ id: t.id, from: t.model, to: 'opus', tier: t.tier })
      t.model = 'opus'
    }

    const ordered = soloOrder(groups, byGroup, testTasks)
    deferred.push(...ordered.deferred)
    if (ordered.lane.length) {
      const group = groups.length ? groups[0] : Math.min(...tasks.map(t => t.group))
      const entry = {
        tasks: ordered.lane,
        kind: LANE_SOLO,
        tier: laneTier(ordered.lane),
        cap: null
      }
      laneEntries.push({ group, entry })
      waves = [{ group, taskCount: ordered.lane.length, batches: [[ordered.lane]] }]
      widest = ordered.lane.length
    }
  } else {
    // A group is split into dependency layers, each of which becomes a wave of
    // its own. With no edges a group is exactly one layer, so this loop emits the
    // same one-wave-per-group plan it always did; with edges, the dependent task
    // lands in a later layer, and the singleton fold below usually turns that
    // layer back into a later BATCH of the same wave rather than a new checkpoint.
    planned = []
    for (const group of groups) {
      const layers = layerByDependencies(byGroup.get(group))
      layers.forEach((layer, depth) => {
        if (depth > 0) {
          const earlier = new Set(layers.slice(0, depth).flat().map(t => t.id))
          for (const t of layer) {
            deferred.push({
              id: t.id,
              group,
              after: dependsOnIds(t).filter(d => earlier.has(d))
            })
          }
        }
        const layerTasks = layer.slice().sort(byHardestFirst)
        const { batches, entries } = collisionAwareChunk(
          layerTasks,
          maxParallel,
          serialized,
          group,
          laneCaps
        )
        for (const entry of entries) laneEntries.push({ group, entry })
        // `red` is spread in only when this IS the red wave, so a plan for an
        // ordinary change carries no new key and stays byte-comparable with the
        // plans every existing reader and fixture was written against.
        planned.push({
          group,
          taskCount: layerTasks.length,
          batches,
          ...(group === redWave.group ? { red: true } : {})
        })
      })
    }

    // The width warning describes what the classifier handed us — how wide a
    // single group was before anything was folded onto it. Measured after the
    // fold it would report a wave whose batches already fit the cap.
    widest = planned.reduce((m, w) => Math.max(m, w.taskCount), 0)

    const folding = foldSingletonWaves(planned)
    waves = folding.waves
    folded = folding.folded

    // Test tasks are deferred to a single trailing wave so that a cross-cutting
    // test failure is diagnosed once, against the finished implementation, rather
    // than repeatedly against half-built state.
    //
    // The wave is laned exactly as an implementation layer is. It used to be
    // chunked one task per lane on the reasoning that deferral had already bought
    // the parallelism a lane would spend — but sixteen tier-2 test tasks were
    // sixteen spawns for that, and two test tasks claiming one path were run side
    // by side, which is the collision the packer exists to prevent. The deferral
    // is about WHEN tests run, not about how many agents run them.
    //
    // Layered for the same reason a group is: two test tasks joined by an edge
    // would otherwise be chunked side by side into one concurrent batch. Layers
    // become later batches here rather than waves, because the test wave is one
    // wave by construction.
    if (testTasks.length) {
      const batches = []
      for (const layer of layerByDependencies(testTasks)) {
        const packed = collisionAwareChunk(
          layer.slice().sort(byHardestFirst),
          maxParallel,
          serialized,
          null,
          laneCaps
        )
        for (const entry of packed.entries) laneEntries.push({ group: null, entry })
        batches.push(...packed.batches)
      }
      testWave = { taskCount: testTasks.length, batches }
    }

    // Measured before fusion. A chain the planner is about to fuse is not a
    // shape the operator still has to fix, so the serial warning keeps the
    // post-fold count it had before this step existed.
    preFusionLaneCount = waves.reduce((n, w) => n + waveLanes(w).length, 0)
    const fusedWaves = []
    for (const wave of waves) {
      const fused = fuseSerialBatches(wave.batches, laneCaps)
      for (const chain of fused.chains) chains.push({ group: wave.group, ...chain })
      fusedWaves.push({ ...wave, batches: fused.batches })
    }
    waves = fusedWaves
    if (testWave) {
      const fused = fuseSerialBatches(testWave.batches, laneCaps)
      for (const chain of fused.chains) chains.push({ group: null, ...chain })
      testWave = { ...testWave, batches: fused.batches }
    }
  }

  const implCount = implTasks.length

  // Every dispatched lane holding more than one task, so a fold is visible
  // rather than inferred from a smaller agent bill. A lane of one is not a fold
  // and is not listed.
  //
  // Solo reads the build-time entries: there is one lane and its kind is a fact
  // about how it was built. Waves mode reads the lanes that will dispatch, after
  // fusion. A chain's kind cannot be recovered from its tasks, so it is taken
  // from the fusion record; a lane fusion left untouched keeps the array the
  // packer built, and its kind comes from that entry. The test wave's lanes are
  // listed too (with a null group).
  const listedLane = (group, tasks, kind, cap, extra) => ({
    group,
    kind,
    ids: tasks.map(t => t.id),
    tier: laneTier(tasks),
    cap,
    model: laneModel(tasks),
    effort: laneEffort(tasks),
    ...extra
  })
  const lanes = []
  if (solo) {
    for (const { group, entry } of laneEntries) {
      if (entry.tasks.length < 2) continue
      lanes.push(listedLane(group, entry.tasks, entry.kind, entry.cap))
    }
  } else {
    const chainByTasks = new Map(chains.map(c => [c.tasks, c]))
    const entryByTasks = new Map(laneEntries.map(({ entry }) => [entry.tasks, entry]))
    const consider = (group, wave) => {
      if (!wave) return
      for (const lane of waveLanes(wave)) {
        if (lane.length < 2) continue
        const chain = chainByTasks.get(lane)
        if (chain) {
          lanes.push(listedLane(group, lane, LANE_CHAIN, chain.cap, { fusedBatches: chain.fusedBatches }))
          continue
        }
        const entry = entryByTasks.get(lane)
        lanes.push(
          listedLane(
            group,
            lane,
            entry ? entry.kind : LANE_COLLISION,
            entry ? entry.cap : capForTier(laneCaps, laneTier(lane))
          )
        )
      }
    }
    for (const wave of waves) consider(wave.group, wave)
    if (testWave) consider(null, testWave)
  }
  const laneCount = waves.reduce((n, w) => n + waveLanes(w).length, 0)

  // One effort entry per listed lane, mirroring the clamp report. An inherited
  // effort (null) is either "by policy" (a lane whose tier the table holds as
  // null — none in the default table) or "by fallback" (a lane whose tier could
  // not be read, tier 0) — reported apart so an inherited effort is never
  // mistaken for no routing.
  const effort = lanes.map(l => ({
    ids: l.ids,
    tier: l.tier,
    effort: l.effort,
    inherited: l.effort !== null ? null : l.tier >= 1 && l.tier <= 5 ? 'policy' : 'fallback'
  }))

  const warnings = []
  warnings.push(...decision.warnings)
  // Both directions are spoken. A refused claim is the operator not getting the
  // shape they asked for; an honoured one changes what the run verifies and
  // when, which nobody should have to infer from a missing checkpoint.
  if (redWave.refused) {
    warnings.push(`red wave refused: ${redWave.refused} — planned in the ordinary shape instead`)
  }
  if (redWave.group !== null) {
    let lastImpl = -1
    waves.forEach((w, i) => {
      if (w.red !== true && !isDocsOnlyWave(w)) lastImpl = i
    })
    const gateText =
      lastImpl >= 0 && (lastImpl < waves.length - 1 || testWave)
        ? 'the check after the last implementation wave is the gate.'
        : 'no check follows the implementation, so the final verification is the gate.'
    warnings.push(
      `section ${redWave.group} is the red wave: its failing tests run FIRST rather than ` +
        `deferring to the trailing test wave, and its inter-wave check is skipped because the ` +
        `suite is expected to fail there — so this run cannot tell a genuinely failing suite ` +
        `from one that already passed. Checks between implementation waves wait until the ` +
        `implementation exists; ${gateText}`
    )
  }
  if (widest > maxParallel && !solo) {
    warnings.push(
      `widest wave has ${widest} tasks; splitting into batches of ${maxParallel}`
    )
  }
  // Measured on the post-fold, pre-fusion lane count. A chain the planner has
  // already fused is not a shape the operator still has to fix, and neither is
  // a staircase the singleton fold already removed.
  if (preFusionLaneCount >= 2 && waves.length > preFusionLaneCount * 0.5) {
    warnings.push(
      `effectively serial: ${waves.length} waves for ${preFusionLaneCount} implementation lane(s)`
    )
  }
  // Build-time warnings, phrased by KIND, from the entries the packer produced.
  // A cohesion fold that later became part of a chain is still named here. A
  // cohesion fold is not a collision: an operator reading "share a file" about
  // seven path-disjoint tasks would go looking for a file they do not share.
  for (const { group, entry } of laneEntries) {
    if (entry.tasks.length < 2) continue
    const ids = entry.tasks.map(t => t.id)
    const tier = laneTier(entry.tasks)
    if (entry.kind === LANE_SOLO) {
      warnings.push(
        `solo lane: tasks ${ids.join(', ')} run in that order on one opus agent — ` +
          `every section barrier and dependency edge is honoured by position in the lane`
      )
    } else if (entry.kind === LANE_COHESION) {
      warnings.push(
        `tasks ${ids.join(', ')} are path-disjoint tier-${tier} work in ` +
          `${laneWhere(group)}; packed into one cohesion lane run by a single agent in that ` +
          `order (tier-${tier} lane cap ${entry.cap})`
      )
    } else {
      warnings.push(
        `tasks ${ids.join(', ')} share a file in ${laneWhere(group)}; folded into one ` +
          `lane run by a single tier-${tier} agent in that order`
      )
    }
  }
  for (const chain of chains) {
    warnings.push(
      `tasks ${chain.ids.join(', ')} were ${chain.fusedBatches} consecutive single-lane batches in ` +
        `${laneWhere(chain.group)}; fused into one chain lane run by one ${laneModel(chain.tasks)} agent in that order ` +
        `(tier-${chain.tier} lane cap ${chain.cap})`
    )
  }
  for (const f of folded) {
    warnings.push(
      `task ${f.id} was a 1-task wave in group ${f.from}; folded into wave ${f.to} as a later ` +
        `batch — ordering is kept, the checkpoint is not`
    )
  }
  if (!implTasks.length) warnings.push('no implementation tasks — only test tasks were classified')

  // Reported at the boundary, never silently dropped: a predicted path that
  // cannot be placed in the repo is not compared against anything, so the task
  // claiming it is unguarded against a collision on that file and the plan has
  // to say so.
  const rejectedPaths = unusablePaths(tasks)
  for (const r of rejectedPaths) {
    warnings.push(
      `task ${r.id} predicted "${r.path}", which is absolute or escapes the repository root — ` +
        `it is not usable as a collision key and was not rewritten into scope`
    )
  }

  for (const m of serialized) {
    warnings.push(
      `task ${m.id} serialized in ${laneWhere(m.group)}: it claims ${m.path}, already claimed by ` +
        `${m.conflictsWith} — they run in one lane, in task-id order`
    )
  }

  // Named rather than left to be inferred from a batch boundary: an edge is the
  // one ordering signal in this planner an author wrote by hand, so an author
  // reading the plan has to be able to see it took effect. In solo mode the
  // batch boundary is gone and the edge is honoured by position in the lane, so
  // it matters even more that the plan says the edge was seen.
  for (const d of deferred) {
    warnings.push(
      solo
        ? `task ${d.id} declares dependsOn ${d.after.join(', ')}; it runs after them inside the ` +
          `solo lane rather than beside them`
        : `task ${d.id} declares dependsOn ${d.after.join(', ')}; it runs after them in ` +
          `${laneWhere(d.group)}, in a later batch, wave or lane position rather than beside them`
    )
  }

  return {
    maxParallel,
    mode: decision.mode,
    modeSource: decision.modeSource,
    modeReason: decision.modeReason,
    totalTasks: tasks.length,
    // The resolved group, not the requested one: a refused claim reads as no
    // red wave here, and the refusal is in `warnings` where a reader looks for
    // what the planner decided against.
    redWave: redWave.group,
    implCount,
    testCount: testTasks.length,
    waveCount: waves.length,
    laneCount,
    laneCaps,
    waves,
    testWave,
    clamped,
    promoted,
    serialized,
    deferred,
    lanes,
    effort,
    folded,
    rejectedPaths,
    warnings
  }
}

/**
 * A wave's tasks, one line each, with a lane header for anything folded.
 *
 * A single-task lane prints exactly the line it printed before lanes existed:
 * naming a "lane" for every task would bury the folds this is here to show.
 */
function formatBatches(wave) {
  const lines = []
  for (const batch of wave.batches) {
    for (const lane of batch) {
      if (lane.length > 1) {
        lines.push(
          `    lane [${laneModel(lane)}/T${laneTier(lane)}] ${lane.length} tasks, one agent, in order:`
        )
      }
      for (const t of lane) lines.push(`    - [${t.model}/T${t.tier}] ${t.id} ${t.description}`)
    }
  }
  return lines
}

/** Human-readable execution plan, for the skill to echo before it fans out. */
export function formatPlan(plan) {
  const lines = []
  // The mode opens the preview, before the shape it produced: an operator
  // looking at one lane for twelve tasks has to be told it was a decision, whose
  // decision it was, and why — at the top, not inferred from the absence of
  // batches further down.
  const source = plan.modeSource || 'default'
  lines.push(
    `mode: ${plan.mode || MODE_WAVES} (${source}${plan.modeReason ? `: ${plan.modeReason}` : ''})`
  )
  lines.push(
    `${plan.totalTasks} tasks → ${plan.waveCount} wave(s), ` +
      `${plan.implCount} impl + ${plan.testCount} test, max ${plan.maxParallel} parallel`
  )
  for (const [waveIdx, wave] of plan.waves.entries()) {
    const batchNote = wave.batches.length > 1 ? ` in ${wave.batches.length} batches` : ''
    // Named on the wave's own line rather than only in the warnings, because
    // this is the one wave whose failing check is not a problem — an operator
    // watching the run has to be able to see which one that is.
    const redNote =
      wave.red === true
        ? ' — RED: failing tests, check skipped'
        : checkAwaitsImplementation(plan, waveIdx)
          ? ' — check waits for implementation'
          : ''
    lines.push(`  Wave ${wave.group}: ${wave.taskCount} task(s)${batchNote}${redNote}`)
    for (const line of formatBatches(wave)) lines.push(line)
  }
  if (plan.testWave) {
    lines.push(`  Test wave: ${plan.testWave.taskCount} task(s)`)
    for (const line of formatBatches(plan.testWave)) lines.push(line)
  }
  for (const c of plan.clamped) {
    lines.push(`  clamped ${c.id}: ${c.from} → ${c.to} (tier ${c.tier})`)
  }
  // Beside the clamps, and phrased the same way, because they are the same kind
  // of fact read in opposite directions: the clamp is what the classifier was
  // not allowed to ask for, the promotion is what the planner decided anyway.
  for (const p of plan.promoted || []) {
    lines.push(`  promoted ${p.id}: ${p.from} → ${p.to} (tier ${p.tier}, solo lane)`)
  }
  for (const m of plan.serialized || []) {
    lines.push(
      `  serialized ${m.id}: same lane in ${laneWhere(m.group)} ` +
        `(${m.path} held by ${m.conflictsWith})`
    )
  }
  for (const d of plan.deferred || []) {
    lines.push(
      `  ordered ${d.id}: after ${d.after.join(', ')} in ${laneWhere(d.group)} (dependsOn)`
    )
  }
  // The over-split is still visible even though it no longer costs a
  // checkpoint — a plan that silently absorbed it would stop the authoring
  // problem from ever being fixed.
  for (const f of plan.folded || []) {
    lines.push(`  folded ${f.id}: 1-task wave ${f.from} → later batch of wave ${f.to}`)
  }
  // The fold that removed the spawns, named rather than left to be inferred
  // from an agent count that is smaller than the task count. Cohesion prints
  // under its own keyword and names the cap that bounded it, so an operator can
  // see both that the fold happened and what would have stopped it.
  for (const lane of plan.lanes || []) {
    if (lane.kind === LANE_SOLO) {
      lines.push(
        `  solo ${lane.ids.join(' → ')}: ${lane.ids.length} tasks, the whole change on one ` +
          `${lane.model}/T${lane.tier} agent`
      )
    } else if (lane.kind === LANE_COHESION) {
      lines.push(
        `  cohesion ${lane.ids.join(' → ')}: ${lane.ids.length} path-disjoint tasks in ` +
          `${laneWhere(lane.group)} on one ${lane.model}/T${lane.tier} agent (cap ${lane.cap})`
      )
    } else if (lane.kind === LANE_CHAIN) {
      lines.push(
        `  chain ${lane.ids.join(' → ')}: ${lane.ids.length} tasks in ` +
          `${laneWhere(lane.group)} on one ${lane.model}/T${lane.tier} agent ` +
          `(${lane.fusedBatches} batches, cap ${lane.cap})`
      )
    } else {
      lines.push(
        `  lane ${lane.ids.join(' → ')}: ${lane.ids.length} tasks in ${laneWhere(lane.group)} on ` +
          `one ${lane.model}/T${lane.tier} agent`
      )
    }
  }
  // The effort each listed lane routes at, named the way clamps are — an
  // inherited effort says which kind, so a tier the table holds as null
  // ("inherited (by policy)") reads differently from "tier unreadable →
  // inherited (fallback)".
  for (const e of plan.effort || []) {
    const chosen =
      e.effort === null
        ? `inherited (${e.inherited === 'fallback' ? 'tier unreadable' : 'by policy'})`
        : e.effort
    lines.push(`  effort ${e.ids.join(' → ')}: ${chosen} (tier ${e.tier})`)
  }
  const cost = projectedWaveLoopAgents(plan)
  lines.push(
    `projected agents: ${cost.total} ` +
      `(${cost.implementers} implementers + ${cost.recordPings} record + ${cost.verifyPings} verify)`
  )
  for (const w of plan.warnings) lines.push(`  warning: ${w}`)
  return lines.join('\n') + '\n'
}

/**
 * True when the check after the wave at `index` can only report a suite that is
 * red because planned implementation has not run: the run is test-first, the
 * wave is not itself the failing-test wave, and a later wave still holds
 * implementation (not a test wave, not red, not documentation-only, not emptied).
 *
 * Pure. Takes a run state (waves carry `kind`) or a plan (impl waves plus
 * `testWave`), indexed the way the run walks them.
 */
export function checkAwaitsImplementation(run, index) {
  if (!run || typeof run !== 'object') return false
  const isState = Array.isArray(run.waves) && run.waves.some(w => w && typeof w.kind === 'string')
  const waves = isState
    ? run.waves
    : [
        ...(Array.isArray(run.waves) ? run.waves.map(w => ({ ...w, kind: 'impl' })) : []),
        ...(run.testWave ? [{ ...run.testWave, kind: 'test' }] : [])
      ]
  const wave = waves[index]
  if (!wave || wave.red === true) return false
  const testFirst = Number.isInteger(run.redWave)
    ? true
    : waves.slice(0, index + 1).some(w => w && w.red === true)
  if (!testFirst) return false
  return waves.slice(index + 1).some(
    w => w && w.kind !== 'test' && w.red !== true && waveTasks(w).length > 0 && !isDocsOnlyWave(w)
  )
}

/** Wave-loop agent bill: implementers + one record ping per wave + capped verifies. */
export function projectedWaveLoopAgents(plan) {
  const implWaves = Array.isArray(plan.waves) ? plan.waves : []
  const testWaves = plan.testWave ? [plan.testWave] : []
  const allWaves = [...implWaves, ...testWaves]
  // One lane is one agent, however many tasks it carries. Billing this by task
  // is what made the fold invisible: the whole point of a lane is that four
  // tasks in it cost one spawn prefix, not four.
  const implementers = allWaves.reduce((n, w) => n + waveLanes(w).length, 0)
  const recordPings = allWaves.length
  let verifyEligible = 0
  for (let i = 0; i < allWaves.length - 1; i++) {
    if (allWaves[i].red === true) continue
    if (isDocsOnlyWave(allWaves[i])) continue
    if (checkAwaitsImplementation(plan, i)) continue
    verifyEligible += 1
  }
  const verifyPings = Math.min(LIMITS.interWaveVerifications, verifyEligible)
  return { implementers, recordPings, verifyPings, total: implementers + recordPings + verifyPings }
}

// ---------------------------------------------------------------------------
// Execution state machine
// ---------------------------------------------------------------------------
//
// The walk is: for each wave in order, run its batches one after another (the
// tasks inside a batch are what the caller fans out in parallel); when a wave
// ends and another wave follows, verify before starting it. Verification only
// ever runs *between* waves, because the one question it answers — "do these
// errors block the next wave?" — is meaningless when there is no next wave. The
// full suite after the trailing test wave is a separate step the caller owns.
// Its errors are handed to the next wave and never stop the run: the final
// verification is the gate that refuses a red suite.

/** Why a run stopped. Callers branch on these, so they are constants. */
export const HALT_TASK_FAILURES = 'task-failures'
// No longer emitted: unresolved inter-wave checks are carried forward. Kept so a
// state halted before that change still names a known kind.
export const HALT_INTER_WAVE_VERIFY = 'inter-wave-verify'

/** How much of a wave's unresolved errors the next wave's briefings carry. */
const CARRIED_CHECKS = Object.freeze({ errors: 10, chars: 300 })

// ---------------------------------------------------------------------------
// Wave handoff
// ---------------------------------------------------------------------------
//
// What one wave tells the next. Before this existed the next wave inferred it
// from `git log` plus a mutable state file, which is a reconstruction, not a
// report — and a reconstruction cannot be validated, bounded or refused.
//
// So it is a schema with a character cap, and it fails closed. A packet that is
// missing, malformed or over budget is REJECTED: it is never truncated and never
// passed through as prose for the next wave to interpret. Truncation is the
// exact silent degradation this replaces.
//
// What a rejection does to the task is decided by the task's own claim. A task
// that reported failure stays failed with its own reason. A task that reported
// success stays done: the packet's shape was never evidence of work, and the
// work is already in the tree. The rejection is recorded on its own
// (`rejectedReports`), never counted toward the task-failure halt, and the next
// wave is told the task filed no usable report.

/** Version tag on every stored packet, so a later shape change is detectable. */
export const HANDOFF_SCHEMA = 'interlock.wave-handoff/1'

const HANDOFF_STATUSES = new Set(['ok', 'blocked', 'partial'])

/** Evidence is a locator, not a file body: `path`, `path:12`, `path:12-40`. */
const EVIDENCE_LOCATOR = /^[^\s:]+(:\d+(-\d+)?)?$/
const MAX_EVIDENCE = 8

// An agent-supplied value quoted inside a rejection reason. The reason travels
// — to the banner, the run state, the next wave's briefing and the review — so
// the quote is a short single-line diagnostic: JSON-escaped, so a newline in it
// cannot break the line it is printed on, and clipped, so a pasted file body
// cannot ride along as "the reason".
const MAX_ECHO = 160

function echo(value) {
  const text = JSON.stringify(value) ?? String(value)
  return text.length > MAX_ECHO ? `${text.slice(0, MAX_ECHO - 1)}…` : text
}

function handoffError(reason) {
  return { ok: false, error: reason }
}

/**
 * Check one task's handoff packet. Pure — no state, no clock, no I/O.
 *
 * @param {string} taskId the id the packet must be reporting on
 * @param {unknown} packet
 * @returns {{ok: true, handoff: object} | {ok: false, error: string}}
 */
export function validateHandoff(taskId, packet) {
  if (!packet || typeof packet !== 'object' || Array.isArray(packet)) {
    return handoffError('handoff must be an object')
  }

  // `schema` is defaulted rather than demanded. A model that drops a constant
  // string it was shown verbatim has not told us anything about its work, and
  // failing the whole task over it would throw away a valid report. A *wrong*
  // version is different — that is a packet written against another contract.
  const schema = packet.schema === undefined ? HANDOFF_SCHEMA : packet.schema
  if (schema !== HANDOFF_SCHEMA) {
    return handoffError(`unknown handoff schema ${echo(String(schema))} (expected ${HANDOFF_SCHEMA})`)
  }

  if (typeof packet.taskId !== 'string' || packet.taskId !== taskId) {
    return handoffError(`taskId must be "${taskId}", got ${echo(packet.taskId)}`)
  }

  if (!HANDOFF_STATUSES.has(packet.status)) {
    return handoffError(
      `status must be one of ${[...HANDOFF_STATUSES].join('|')}, got ${echo(packet.status)}`
    )
  }

  if (typeof packet.summary !== 'string' || !packet.summary.trim()) {
    return handoffError('summary must be a non-empty string')
  }
  if (typeof packet.next !== 'string' || !packet.next.trim()) {
    return handoffError('next must be a non-empty string')
  }

  const blocker = packet.blocker === undefined ? null : packet.blocker
  if (packet.status === 'ok') {
    if (blocker !== null) return handoffError('status "ok" must have a null blocker')
  } else if (typeof blocker !== 'string' || !blocker.trim()) {
    return handoffError(`status "${packet.status}" must have a non-empty blocker`)
  }

  const evidence = packet.evidence === undefined ? [] : packet.evidence
  if (!Array.isArray(evidence)) return handoffError('evidence must be an array of locators')
  if (evidence.length > MAX_EVIDENCE) {
    return handoffError(`evidence has ${evidence.length} entries; at most ${MAX_EVIDENCE} are allowed`)
  }
  for (const entry of evidence) {
    if (typeof entry !== 'string' || !EVIDENCE_LOCATOR.test(entry)) {
      return handoffError(
        `evidence entry ${echo(entry)} is not a locator (path, path:line or path:start-end)`
      )
    }
  }

  const counted =
    packet.summary.length + packet.next.length + (blocker || '').length + evidence.join('\n').length
  if (counted > LIMITS.maxHandoffChars) {
    return handoffError(
      `handoff is ${counted} characters; the cap is ${LIMITS.maxHandoffChars} ` +
        `(shorten it — it is never truncated for you)`
    )
  }

  // Rebuilt rather than spread, so unknown keys are dropped instead of stored.
  return {
    ok: true,
    handoff: {
      schema: HANDOFF_SCHEMA,
      taskId,
      status: packet.status,
      summary: packet.summary,
      evidence: evidence.slice(),
      next: packet.next,
      blocker: packet.status === 'ok' ? null : blocker
    }
  }
}

// ---------------------------------------------------------------------------
// Handoff evidence audit
// ---------------------------------------------------------------------------
//
// `validateHandoff` checks that an evidence entry has locator SHAPE. Shape
// alone is satisfied by inventing `lib/nowhere.mjs:1`, which is exactly the
// hole `lib/review-core.mjs` closed for review findings by adding a second,
// independent condition: the cited path must be one that actually changed.
// This is that condition, applied to the second surface, with the same
// deliberate ceilings:
//
//   - Path membership only. The cited LINE is never required to exist — a
//     locator may name a line the same wave later moved or deleted, and
//     rejecting it would be a false rejection of a true claim.
//   - No semantic judgement. Whether the cited span supports the summary needs
//     a model, and a model there recreates the unverified-claim problem one
//     layer down.
//
// AND IT NEVER GATES. The verdict is recorded and read; it does not decide
// whether a task succeeded, whether a wave proceeds, or whether the run halts.
// An unconfirmed packet is still handed to the next wave, because a report with
// unverifiable evidence is still more information than no report — and because
// membership here is run-scoped, not task-scoped (see `source` below), so a
// halt built on it would stop good runs.

/** Every locator names a path in the changed-path set. */
export const AUDIT_CONFIRMED = 'confirmed'
/** At least one locator names a path the set does not contain. */
export const AUDIT_UNCONFIRMED = 'unconfirmed'
/** The check could not run. NOT a synonym for failure — see below. */
export const AUDIT_NOT_AUDITED = 'not-audited'

/** Does one discrete locator name a path in `index`? Shape, then membership. */
function locatorMatches(entry, index) {
  if (typeof entry !== 'string' || !EVIDENCE_LOCATOR.test(entry)) return false
  const path = locatorPath(entry)
  return path !== null && index.has(path)
}

/**
 * Audit one handoff packet's evidence against the paths that changed.
 *
 * Pure by construction: the path set is an ARGUMENT, never fetched. `lib/` has
 * no business running git, and the moment that matters is the caller's — at
 * `record-batch` the working tree still matches what the implementer just
 * claimed, and audited any later a `confirmed` verdict means nothing.
 *
 * `source` is load-bearing, not decoration. Auditing self-reported evidence
 * against a self-reported path set is a CONSISTENCY check — it catches an agent
 * that contradicts itself, not one that fabricates coherently. Recording the
 * two identically would present the weaker check as the stronger one, which is
 * the defect class this exists to remove. So the fallback is kept and labelled,
 * and an unlabelled path set is treated as `reported`: the weaker claim is the
 * safe default, because the failure mode of the other default is a lie.
 *
 * `reportedMatch` is the narrower cross-check kept separately. The observed set
 * is `git status` at record time, which mid-run is the accumulated diff of the
 * RUN, not of this task — tasks in a wave run concurrently against one working
 * tree, so no git question can attribute a path to a lane. Read together the
 * two fields say: the run demonstrably changed this path, and the task claimed
 * it. Collapsing them into one boolean would sell the aggregate as per-task
 * attribution.
 *
 * @param {unknown} packet a validated handoff packet
 * @param {unknown} changedPaths the path set to test against
 * @param {{source?: 'observed'|'reported', reportedPaths?: string[]}} [opts]
 * @returns {{verdict: string, source: string|null, reason: string,
 *            unmatched: string[], reportedMatch: boolean|null}}
 */
export function auditHandoffEvidence(packet, changedPaths, opts = {}) {
  const source = opts.source === 'observed' ? 'observed' : 'reported'
  const evidence =
    packet && typeof packet === 'object' && Array.isArray(packet.evidence) ? packet.evidence : []

  const index = diffIndex(changedPaths)
  const reported = diffIndex(opts.reportedPaths)
  // `null` means "the task reported no paths", which is not the same fact as
  // "the task reported paths and none of them match".
  const reportedMatch =
    reported && evidence.length ? evidence.every(e => locatorMatches(e, reported)) : null

  const verdict = (verdict, reason, unmatched = []) => ({
    verdict,
    // Named only when a path set was actually used. A `not-audited` verdict
    // that still named a source would read as a check that ran.
    source: verdict === AUDIT_NOT_AUDITED ? null : source,
    reason,
    unmatched,
    reportedMatch
  })

  // Evidence is optional in the packet schema, so a packet without it is not
  // malformed — there is simply nothing to audit. Reporting that as
  // `unconfirmed` would blame a packet for a claim it never made.
  if (!evidence.length) {
    return verdict(AUDIT_NOT_AUDITED, 'the packet cites no evidence locators')
  }
  if (!index) {
    return verdict(
      AUDIT_NOT_AUDITED,
      'no changed-path set was available from either the observed source or the task\'s own report'
    )
  }

  const unmatched = evidence.filter(e => !locatorMatches(e, index))
  if (unmatched.length) {
    return verdict(
      AUDIT_UNCONFIRMED,
      `${unmatched.length} of ${evidence.length} locator(s) name a path absent from the ` +
        `${source} changed-path set: ${unmatched.map(e => JSON.stringify(e)).join(', ')}`,
      unmatched
    )
  }
  return verdict(
    AUDIT_CONFIRMED,
    `all ${evidence.length} locator(s) name a path in the ${source} changed-path set`
  )
}

function deepFreeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const inner of Object.values(value)) deepFreeze(inner)
  }
  return value
}

// Clone through JSON rather than by hand: it deep-copies, it strips anything a
// state could not survive being persisted and rehydrated as, and it guarantees
// no object the caller still holds ends up inside — or frozen by — a new state.
function cloneState(state) {
  return JSON.parse(JSON.stringify(state))
}

function finalize(state) {
  return deepFreeze(cloneState(state))
}

function requireState(state) {
  if (!state || typeof state !== 'object' || !Array.isArray(state.waves) || !state.cursor) {
    fail('run state must be the object returned by createRunState')
  }
  return state
}

/**
 * The shape a run was planned in. Absent means waves: every state written before
 * modes existed describes a waves run, and defaulting the other way would brief
 * a whole fleet of ordinary lanes as if each held a whole change.
 */
function runMode(state) {
  return state && state.mode === MODE_SOLO ? MODE_SOLO : MODE_WAVES
}

function mutable(state) {
  requireState(state)
  if (state.halt) {
    fail(`run has halted (${state.halt.reason}); no further results can be recorded`)
  }
  const next = cloneState(state)
  // `record-batch` reports the batch it just recorded beside the state it
  // returns, so a caller that piped that stdout into its state file carries one
  // batch's outcomes on it. They describe work that is now history: a run
  // resumed from such a file must not present them as this batch's verdict.
  delete next.recorded
  return next
}

/** "wave 2" / "the test wave" — used in every reason string, so it lives once. */
function label(wave) {
  if (!wave) return 'the end of the run'
  return wave.kind === 'test' ? 'the test wave' : `wave ${wave.group}`
}

function makeWave(kind, group, tasks, maxParallel, laneCaps, opts = {}) {
  const serialized = []
  // A state written before the table existed carries no `laneCaps`. It reads as
  // the published table rather than as an error, the same fallback the
  // outcome-audit fields already make: a run resumed across an upgrade must
  // still be able to replan.
  const caps = laneCaps && typeof laneCaps === 'object' ? laneCaps : LANE_CAPS.byTier
  // Cloned, then clamped, so a replanned task obeys the same model clamp the
  // planner applied at plan time. The caller's objects are left untouched.
  const clamped = []
  const cloned = tasks.map(t => {
    const copy = { ...t }
    const record = clampModel(copy)
    if (record) clamped.push(record)
    return copy
  })
  // Layered by `dependsOn` the way initial planning is, so a revision that
  // carries edges keeps their order. The layers become later BATCHES here
  // rather than separate waves, because a replan revises one group into one
  // wave — and those single-lane batches then fuse under the caps the run was
  // planned with, the same way planWaves fuses after the fold.
  const built = layerByDependencies(cloned).flatMap(
    layer => collisionAwareChunk(layer, maxParallel, serialized, group, caps).batches
  )
  const fused = fuseSerialBatches(built, caps)
  return {
    clamped,
    wave: {
      kind,
      group,
      // Preserved across a replan. The marker is what stops the red wave's
      // failing suite being treated as a defect, so a revision that rebuilt the
      // group without it would restore exactly the halt this wave exists to
      // avoid — and would do it only on replanned runs, which is the hardest
      // version of that bug to find.
      ...(opts.red === true ? { red: true } : {}),
      taskCount: cloned.length,
      batches: fused.batches
    }
  }
}

// Accept a wave straight out of planWaves. The plan's batch boundaries are the
// answer, not a suggestion: a batch wider than this run's ceiling is SPLIT, and
// nothing is ever merged forward into an earlier batch.
//
// This used to flatten the wave and re-run the collision packer, which was
// harmless while every later batch existed because of a path collision — the
// packer would rebuild exactly the same boundary. It stopped being harmless
// once the singleton fold started appending later batches whose task has a
// *disjoint* path: re-packing would find no collision, see room under
// maxParallel, and pull that task into batch 0 — running it in parallel with
// the work it was ordered after. A higher runtime cap is not permission to
// undo an ordering the plan recorded.
function adoptWave(wave, kind, index, maxParallel, warnings) {
  if (!wave || typeof wave !== 'object') fail(`plan wave ${index} must be an object`)
  if (!Array.isArray(wave.batches)) fail(`plan wave ${index} must have a "batches" array`)
  wave.batches.forEach((batch, i) => {
    if (!Array.isArray(batch)) fail(`plan wave ${index} batch ${i} must be an array of lanes`)
    batch.forEach((lane, j) => {
      if (!Array.isArray(lane)) {
        fail(`plan wave ${index} batch ${i} lane ${j} must be an array of tasks`)
      }
    })
  })
  const group = kind === 'test' ? null : wave.group
  if (kind !== 'test' && !Number.isInteger(group)) {
    fail(`plan wave ${index} must have an integer "group"`)
  }

  // Width is measured in lanes, because a lane is what runs concurrently. A
  // batch of three lanes is three agents whatever the lanes hold.
  const batches = []
  let split = false
  for (const batch of wave.batches) {
    const lanes = batch.filter(lane => lane.length)
    if (!lanes.length) continue
    if (lanes.length > maxParallel) {
      split = true
      batches.push(...chunk(lanes, maxParallel))
    } else {
      batches.push(lanes.map(lane => lane.slice()))
    }
  }
  if (split) {
    warnings.push(
      `${label({ kind, group })}: batches wider than ${maxParallel} were re-split to fit the cap`
    )
  }

  return {
    kind,
    group,
    // Carried from the plan rather than re-derived: whether a wave is the red
    // one is a fact about how it was PLANNED, and the run state is the only
    // thing the engine sees afterwards. Spread in only when true, so a state
    // for an ordinary change is unchanged — and a state written before red
    // waves existed reads as `undefined`, which every check below treats as
    // not-red rather than as an error.
    ...(wave.red === true ? { red: true } : {}),
    taskCount: batches.reduce((n, b) => n + b.reduce((m, lane) => m + lane.length, 0), 0),
    batches
  }
}

function validateTasks(tasks, where) {
  if (!Array.isArray(tasks)) fail(`${where} must be an array of tasks`)
  tasks.forEach((t, i) => {
    if (!t || typeof t !== 'object') fail(`${where}[${i}] must be an object`)
    if (typeof t.id !== 'string' || !t.id.trim()) {
      fail(`${where}[${i}].id must be a non-empty string`)
    }
  })
  return tasks
}

/**
 * Start a run from a plan.
 *
 * @param {ReturnType<typeof planWaves>} plan
 * @param {{maxParallel?: number, change?: string}} [opts] `maxParallel` is a
 *   runtime override, clamped by `clampParallel`, because over-asking is a
 *   preference, not a mistake. `change` names the change this run ships and is
 *   carried on the state for the life of the run.
 * @returns {object} a frozen, JSON-safe run state
 */
export function createRunState(plan, opts = {}) {
  if (!plan || typeof plan !== 'object') fail('createRunState needs the plan object from planWaves')
  if (!Array.isArray(plan.waves)) fail('plan must have a "waves" array — pass the output of planWaves')
  if (plan.testWave != null && typeof plan.testWave !== 'object') {
    fail('plan.testWave must be an object or null')
  }

  const requested = Number.isInteger(opts.maxParallel) ? opts.maxParallel : plan.maxParallel
  const { value: maxParallel, clamped, reason } = clampParallel(requested)

  const warnings = []
  if (clamped) warnings.push(`max parallel reduced to ${maxParallel}: ${reason}`)

  const waves = plan.waves.map((w, i) => adoptWave(w, 'impl', i, maxParallel, warnings))
  if (plan.testWave) {
    waves.push(adoptWave(plan.testWave, 'test', waves.length, maxParallel, warnings))
  }

  return finalize({
    // Stable id for this run, stored on the frozen state so every later
    // wave-state call (and --write-state into .claude/ship/state.json) can
    // find it without a new flag.
    runId: randomUUID(),
    // The change this run ships, travelling the same route as `runId` for the
    // same reason: a per-invocation flag that every later wave-state call has to
    // remember is a flag that gets dropped, and it was — every recorded event in
    // this repo read `unnamed`. Named once, here. Absent stays absent (the JSON
    // clone below drops an undefined key), because a run with no name must still
    // run; `appendRunLogEvent` bounds and defaults it at the write site, which is
    // where the log's field limits already live.
    change: typeof opts.change === 'string' && opts.change.trim() ? opts.change.trim() : undefined,
    maxParallel,
    // The shape this run was planned in, so `wave-state next` can tell the host
    // how to brief the implementer without the host re-deciding it. A state
    // written before modes existed is a waves run — the only thing it could have
    // been.
    mode: plan.mode === MODE_SOLO ? MODE_SOLO : MODE_WAVES,
    // Carried so a replan lanes its revision the way the plan was laned — the
    // EFFECTIVE table, so a uniform override the plan was built under survives
    // into the revision rather than silently lapsing back to the published caps.
    laneCaps:
      plan.laneCaps && typeof plan.laneCaps === 'object'
        ? { ...plan.laneCaps }
        : { ...LANE_CAPS.byTier },
    waves: waves.filter(w => w.batches.length > 0),
    // The plan's failing-test section, copied only when named: a reused plan
    // narrowed past that wave holds no wave marked red, and the run must still
    // know it is test-first. An ordinary change keeps the keys it has today.
    ...(Number.isInteger(plan.redWave) ? { redWave: plan.redWave } : {}),
    // Where the walk is. `phase` is 'batch' while the wave at waveIndex still
    // has batches to run, 'verify' once it is finished and another wave follows.
    cursor: { waveIndex: 0, batchIndex: 0, phase: 'batch' },
    // Consecutive failed checks for the wave at the cursor: 0 means the check
    // has not run yet, N means N fix attempts have been consumed.
    verifyFailures: 0,
    lastVerifyErrors: [],
    replansUsed: 0,
    replanPending: false,
    // Groups with at least one recorded batch result. Replan is measured
    // against this, not against the cursor: a wave the cursor has reached but
    // nothing has been recorded for has not executed.
    executedGroups: [],
    // Validated per-task packets, keyed by task id. `nextStep` hands the
    // previous wave's back to the caller so a fresh implementer is given a
    // report rather than left to reconstruct one from git.
    handoffs: {},
    // What each task REPORTED changing, keyed by task id. Requested from every
    // implementer and, until this existed, thrown away — while being the only
    // cross-check available against the packet's own evidence. A report, never
    // presented as evidence that those paths changed.
    reportedPaths: {},
    // One `auditHandoffEvidence` verdict per stored packet. Read by a human at a
    // halt and by later scoring; read by no control-flow decision anywhere.
    evidenceAudits: {},
    completed: [],
    failures: [],
    // Tasks taken out of the run because a task they depend on did not
    // complete: `{ id, wave, waveKind, blockedBy }`. Never counted as failures.
    skippedDependents: [],
    unresolved: [],
    skippedVerifications: [],
    verificationsUsed: 0,
    warnings,
    halt: null
  })
}

/**
 * What should happen next. Pure — call it as often as you like.
 *
 * @returns {{action: 'run-batch'|'test-wave'|'verify'|'red-proof'|'replan'|'done'|'halt'}}
 */
export function nextStep(state) {
  requireState(state)

  // On every payload, not only the one that dispatches an implementer. The host
  // reads a step and nothing else, so a field present on some steps and absent
  // on others is a field the host has to defend against — and a solo run whose
  // step forgot to say so briefs its one agent as an ordinary lane.
  const mode = runMode(state)

  if (state.halt) {
    return {
      action: 'halt',
      mode,
      kind: state.halt.kind,
      reason: state.halt.reason,
      failures: state.failures,
      unresolved: state.unresolved
    }
  }

  const { waveIndex, batchIndex, phase } = state.cursor
  const wave = state.waves[waveIndex]
  if (!wave) return { action: 'done', mode, summary: summarize(state) }

  const following = state.waves[waveIndex + 1] || null

  if (phase === 'verify') {
    const used = state.verifyFailures
    return {
      action: 'verify',
      wave: wave.group,
      waveIndex,
      waveKind: wave.kind,
      // The ONE step whose `mode` is not the run's plan shape: this field named
      // the verify attempt (initial or fix) before plan modes existed, and both
      // hosts branch on it. The run mode is deliberately not echoed here rather
      // than shadowed by it — a solo plan is one wave, so it never reaches an
      // inter-wave verify, and nothing downstream of this step briefs an
      // implementer. `runMode` carries it for a reader that wants both.
      mode: used === 0 ? 'initial' : 'fix',
      runMode: mode,
      fixAttempt: used,
      fixAttemptsRemaining: Math.max(0, LIMITS.interWaveFixAttempts - used),
      errors: state.lastVerifyErrors,
      nextWave: following ? following.group : null,
      nextWaveKind: following ? following.kind : null,
      changed: uniquePaths(wave)
    }
  }

  // The failing-test wave's proof, asked for by the run program only. Before a
  // pending replan: the wave it proves has executed and cannot be revised.
  if (phase === 'red-proof') {
    return { action: 'red-proof', mode, wave: wave.group, waveIndex, waveKind: wave.kind }
  }

  // Replan is offered only at a wave boundary — revising a group mid-wave would
  // mean revising work already in flight.
  if (batchIndex === 0 && state.replanPending) {
    const revisable = revisableGroups(state)
    if (state.replansUsed < LIMITS.replansPerRun && revisable.length) {
      return {
        action: 'replan',
        mode,
        revisableGroups: revisable,
        replansUsed: state.replansUsed,
        replansRemaining: LIMITS.replansPerRun - state.replansUsed
      }
    }
  }

  return {
    action: wave.kind === 'test' ? 'test-wave' : 'run-batch',
    mode,
    wave: wave.group,
    waveIndex,
    waveKind: wave.kind,
    batchIndex,
    batchCount: wave.batches.length,
    tasks: wave.batches[batchIndex],
    remainingBatches: wave.batches.slice(batchIndex),
    previousHandoffs: previousWaveHandoffs(state, waveIndex),
    ...rejectedReportsField(state, waveIndex),
    ...unresolvedChecksField(state, waveIndex),
    // The wave's changed-file set, canonically deduplicated. A caller that
    // fuses the inter-wave verify plan into the record-batch ping (ship.js
    // does) needs it here, and recomputing it from raw `task.paths` is how
    // duplicate spellings inflate the set a verification is scoped to.
    changed: uniquePaths(wave),
    maxParallel: state.maxParallel
  }
}

/**
 * The packets recorded by the wave immediately before this one.
 *
 * Immediately before, and nothing else. Accumulating every earlier wave would
 * grow without bound and bury the one report that is actually load-bearing.
 * Earlier batches of the *current* wave are excluded too: `remainingBatches`
 * hands the caller a whole wave from one step, so every batch in it must see
 * the same input — a batch that saw its predecessor's handoff would be running
 * under a different contract than the batch beside it.
 */
function previousWaveHandoffs(state, waveIndex) {
  const previous = state.waves[waveIndex - 1]
  if (!previous) return []
  const stored = state.handoffs && typeof state.handoffs === 'object' ? state.handoffs : {}
  const audits =
    state.evidenceAudits && typeof state.evidenceAudits === 'object' ? state.evidenceAudits : {}
  const out = []
  for (const t of waveTasks(previous)) {
    const packet = stored[t.id]
    if (!packet) continue
    // The verdict travels with the packet it is about, so a reader of the step
    // is never left inferring which audit belongs to which report. It does NOT
    // change what the next implementer is told: the prompt renders taskId,
    // status, summary, evidence, next and blocker, and an unconfirmed packet
    // renders byte-identically to a confirmed one. Annotating the prompt would
    // tell an implementer to distrust its predecessor on an aggregate signal
    // (design.md — Decision 6).
    const audit = audits[t.id]
    out.push(audit ? { ...packet, audit } : packet)
  }
  return out
}

/**
 * The tasks of the wave immediately before this one that claimed success and
 * filed no usable report, with the reason and what they said they touched.
 *
 * Same scope as `previousWaveHandoffs`, for the same reason. The rejected
 * packet's own text is never carried: that would be truncation by another name.
 * Paths come from `reportedPaths`, the task's own report of what it touched.
 *
 * @returns {Array<{taskId: string, reason: string, paths: string[], pathsOmitted?: number}>}
 */
function previousWaveRejectedReports(state, waveIndex) {
  const previous = state.waves[waveIndex - 1]
  if (!previous) return []
  const rejected = Array.isArray(state.rejectedReports) ? state.rejectedReports : []
  const reported =
    state.reportedPaths && typeof state.reportedPaths === 'object' ? state.reportedPaths : {}
  const ids = new Set(waveTasks(previous).map(t => t.id))
  const out = []
  for (const r of rejected) {
    if (!r || !ids.has(r.id)) continue
    out.push(rejectedReportEntry(r, reported))
  }
  return out
}

/**
 * One rejected report as it is handed on: the task, the short reason, and the
 * paths the task said it touched.
 *
 * A rejected report must not hand its reader more than a valid packet may. The
 * reason is the short adjudication reason. The paths are the task's own
 * unvalidated strings, so they are listed only while each is a single line and
 * the list still fits the published handoff cap; whatever is left out is
 * counted, never dropped in silence. `pathsOmitted` is present only when
 * something was left out, so an entry that fits is what it always was.
 */
function rejectedReportEntry(record, reported) {
  const claimed = Array.isArray(reported[record.id]) ? reported[record.id] : []
  const paths = []
  let used = 0
  let full = false
  for (const p of claimed) {
    if (full || typeof p !== 'string' || /[\r\n]/.test(p)) continue
    if (used + p.length > LIMITS.maxHandoffChars) {
      // The first path that does not fit closes the list: what is shown is a
      // prefix of what was reported, not whichever entries happened to be short.
      full = true
      continue
    }
    paths.push(p)
    used += p.length
  }
  const entry = {
    taskId: record.id,
    reason: shortReason(record.reason) || 'handoff rejected',
    paths
  }
  if (paths.length < claimed.length) entry.pathsOmitted = claimed.length - paths.length
  return entry
}

/**
 * Every rejected report of the run, in the order they were recorded.
 *
 * For a reader that sees the whole change at once — the review — rather than
 * one wave's successor. A wave with no later wave has nobody else to tell.
 *
 * @returns {Array<{taskId: string, reason: string, paths: string[], pathsOmitted?: number}>}
 */
export function runRejectedReports(state) {
  const rejected = state && Array.isArray(state.rejectedReports) ? state.rejectedReports : []
  const reported =
    state && state.reportedPaths && typeof state.reportedPaths === 'object' ? state.reportedPaths : {}
  return rejected
    .filter(r => r && typeof r.id === 'string')
    .map(r => rejectedReportEntry(r, reported))
}

// Present on the step only when non-empty, so a step for a run that rejected
// nothing is byte-identical to one produced before the field existed.
function rejectedReportsField(state, waveIndex) {
  const list = previousWaveRejectedReports(state, waveIndex)
  return list.length ? { previousRejectedReports: list } : {}
}

/**
 * The checks the wave immediately before this one left failing, bounded, for
 * that wave's successor only — the same scope as its handoffs. Absent when it
 * left none, so such a step is byte-identical to one from before the field.
 */
function unresolvedChecksField(state, waveIndex) {
  const previous = state.waves[waveIndex - 1]
  if (!previous) return {}
  const entry = (Array.isArray(state.unresolved) ? state.unresolved : []).find(u =>
    u && Number.isInteger(u.waveIndex)
      ? u.waveIndex === waveIndex - 1
      : u && u.wave === previous.group && u.waveKind === previous.kind
  )
  const errors = entry ? normalizeErrors(entry.errors) : []
  if (!errors.length) return {}
  const shown = errors
    .slice(0, CARRIED_CHECKS.errors)
    .map(e => (e.length > CARRIED_CHECKS.chars ? `${e.slice(0, CARRIED_CHECKS.chars - 1)}…` : e))
  return {
    unresolvedChecks: {
      wave: previous.group,
      waveKind: previous.kind,
      errors: shown,
      ...(errors.length > shown.length ? { omitted: errors.length - shown.length } : {})
    }
  }
}

// Groups a replan may still touch: implementation waves at or after the first
// index the cursor has not committed to, minus anything already executed.
function firstMutableIndex(state) {
  const { waveIndex, batchIndex, phase } = state.cursor
  if (phase === 'verify' || phase === 'red-proof' || batchIndex > 0) return waveIndex + 1
  return waveIndex
}

function revisableGroups(state) {
  const from = firstMutableIndex(state)
  // Deduplicated: a group split into dependency layers occupies more than one
  // wave, and offering the same group number twice would read as two things a
  // replan could revise separately when a revision replaces the whole group.
  return [
    ...new Set(
      state.waves
        .filter((w, i) => i >= from && w.kind === 'impl' && !state.executedGroups.includes(w.group))
        .map(w => w.group)
    )
  ]
}

function normalizeTaskResults(result) {
  if (!result || typeof result !== 'object') fail('batch result must be an object')
  if (!Array.isArray(result.tasks)) {
    fail('batch result must have a "tasks" array of { id, ok }')
  }
  return result.tasks.map((t, i) => {
    const at = `batch result tasks[${i}]`
    if (!t || typeof t !== 'object') fail(`${at} must be an object`)
    if (typeof t.id !== 'string' || !t.id.trim()) fail(`${at}.id must be a non-empty string`)
    if (typeof t.ok !== 'boolean') fail(`${at}.ok must be a boolean (task ${t.id})`)
    const error = typeof t.error === 'string' ? t.error : null
    // What the agent says it touched, kept as a REPORT. It is the cross-check
    // against the packet's own evidence, and it cannot be recovered later once
    // the working tree moves on — which is why it is retained here rather than
    // dropped as it was. Never substituted for by the evidence locators: a task
    // that reported no paths reported no paths.
    const filesChanged = Array.isArray(t.filesChanged)
      ? t.filesChanged.filter(p => typeof p === 'string' && p.trim()).map(p => p.trim())
      : []
    const checked = validateHandoff(t.id, t.handoff)

    // A task that already reported failure does not owe a packet. ship.js turns
    // a null agent result into ok:false with no handoff, and rewriting that as
    // an invalid-handoff error would replace the reason it actually failed with
    // a complaint about the report it was never in a position to write. A valid
    // packet on a failed task is still kept — a blocked task's blocker is the
    // most useful thing the next wave could be handed.
    if (!t.ok) {
      return {
        id: t.id,
        ok: false,
        error,
        filesChanged,
        handoff: checked.ok ? checked.handoff : null
      }
    }

    // Claiming success is what obliges a report, and a report that cannot be
    // used is rejected rather than passed on. The task keeps its own claim: the
    // packet's shape says nothing about the work, which is already in the tree.
    // The rejection is carried beside the success, not in place of it.
    if (!checked.ok) {
      return {
        id: t.id,
        ok: true,
        error,
        filesChanged,
        handoff: null,
        reportRejected: checked.error
      }
    }
    return { id: t.id, ok: true, error, filesChanged, handoff: checked.handoff }
  })
}

/**
 * Take out of the run every task not dispatched yet whose `dependsOn` reaches a
 * task that was dispatched and did not complete — failed, or not attempted
 * after its lane stopped — or a task already skipped this way.
 *
 * Called once the cursor has moved past the batch just recorded, so "not
 * dispatched yet" is the current wave's remaining batches and every later wave.
 * An agent briefed to build on work that is not there fails too, and its
 * failure would count toward the halt; a skipped task costs the failure budget
 * nothing and stays unchecked in tasks.md. Only declared edges are read. Lanes,
 * batches and later waves left empty go with their tasks; the current wave
 * keeps its place, because the cursor is on it.
 */
function skipDependentsOfIncomplete(state) {
  if (!Array.isArray(state.skippedDependents)) state.skippedDependents = []
  const { waveIndex, batchIndex } = state.cursor
  const done = new Set(state.completed)
  const blocked = new Set(state.skippedDependents.map(s => s && s.id).filter(Boolean))
  state.waves.forEach((wave, w) => {
    if (w > waveIndex) return
    wave.batches.forEach((batch, b) => {
      if (w === waveIndex && b >= batchIndex) return
      for (const t of batch.flat()) if (t && !done.has(t.id)) blocked.add(t.id)
    })
  })
  if (!blocked.size) return

  const touched = new Set()
  let changed = true
  while (changed) {
    changed = false
    for (let w = waveIndex; w < state.waves.length; w++) {
      const wave = state.waves[w]
      wave.batches = wave.batches.map((batch, b) =>
        w === waveIndex && b < batchIndex
          ? batch
          : batch.map(lane =>
              lane.filter(t => {
                const needs = dependsOnIds(t).filter(d => blocked.has(d))
                if (!needs.length) return true
                blocked.add(t.id)
                state.skippedDependents.push({ id: t.id, wave: wave.group, waveKind: wave.kind, blockedBy: needs })
                touched.add(w)
                changed = true
                return false
              })
            )
      )
    }
  }
  for (const w of touched) {
    const wave = state.waves[w]
    wave.batches = wave.batches
      .map((batch, b) => (w === waveIndex && b < batchIndex ? batch : batch.filter(lane => lane.length)))
      .filter((batch, b) => (w === waveIndex && b < batchIndex) || batch.length)
    wave.taskCount = waveTasks(wave).length
  }
  state.waves = state.waves.filter((wave, w) => w <= waveIndex || wave.batches.length)
}

function advanceWave(state) {
  state.cursor = { waveIndex: state.cursor.waveIndex + 1, batchIndex: 0, phase: 'batch' }
  state.verifyFailures = 0
  state.lastVerifyErrors = []
  return state
}

/**
 * Record the outcome of the batch `nextStep` last asked for.
 *
 * @param {object} state
 * @param {{tasks: Array<{id: string, ok: boolean, error?: string,
 *          filesChanged?: string[]}>, replanSuggested?: boolean}} result
 * @param {{changedPaths?: string[]}} [opts] the OBSERVED changed-path set, read
 *   from version control by the caller at this moment — the only point at which
 *   the working tree still matches what the implementer just claimed. It is a
 *   separate argument rather than a field on `result` on purpose: `result` is
 *   written by the agent being audited, and an audit whose own input the subject
 *   supplies is not an audit. Absent, each task is audited against its own
 *   reported paths and the verdict says so.
 * @returns {object} a new state; `state` is left untouched
 */
export function recordBatchResult(state, result, opts = {}) {
  const next = mutable(state)
  const wave = next.waves[next.cursor.waveIndex]
  if (!wave || next.cursor.phase !== 'batch') {
    fail('recordBatchResult called while the run is not waiting on a batch — ask nextStep first')
  }

  const tasks = normalizeTaskResults(result)
  // An in-flight state.json written before handoffs existed has no such key.
  if (!next.handoffs || typeof next.handoffs !== 'object') next.handoffs = {}
  // Same guard, same reason: a state written before these fields existed is
  // initialized, never treated as malformed. (design.md — Migration Plan.)
  if (!next.reportedPaths || typeof next.reportedPaths !== 'object') next.reportedPaths = {}
  if (!next.evidenceAudits || typeof next.evidenceAudits !== 'object') next.evidenceAudits = {}
  if (!Array.isArray(next.rejectedReports)) next.rejectedReports = []

  // Resolved once per batch: git's answer is about the working tree, not about
  // one task, so asking it per task would be the same answer at a higher cost
  // and would imply an attribution it cannot make.
  const observed = Array.isArray(opts.changedPaths)
    ? opts.changedPaths.filter(p => typeof p === 'string' && p.trim())
    : []

  for (const t of tasks) {
    // Stored for every task that was actually reported on, including a failed
    // one: what a failed task touched is exactly what the next reader needs.
    next.reportedPaths[t.id] = t.filesChanged
    if (t.handoff) {
      next.handoffs[t.id] = t.handoff
      // Recorded, never gated on. Nothing below this line reads it.
      next.evidenceAudits[t.id] = auditHandoffEvidence(
        t.handoff,
        observed.length ? observed : t.filesChanged,
        { source: observed.length ? 'observed' : 'reported', reportedPaths: t.filesChanged }
      )
    }
    if (t.ok) {
      next.completed.push(t.id)
      if (typeof t.reportRejected === 'string') {
        next.rejectedReports.push({
          id: t.id,
          wave: wave.group,
          waveKind: wave.kind,
          // Capped where it is stored, so every reader of the record holds a
          // short adjudication reason and none of them a transcript.
          reason: shortReason(t.reportRejected) || 'handoff rejected'
        })
      }
    } else {
      next.failures.push({
        id: t.id,
        wave: wave.group,
        waveKind: wave.kind,
        error: t.error
      })
    }
  }

  if (wave.kind === 'impl' && !next.executedGroups.includes(wave.group)) {
    next.executedGroups.push(wave.group)
  }
  if (result.replanSuggested === true) next.replanPending = true

  next.cursor.batchIndex += 1
  skipDependentsOfIncomplete(next)
  if (next.cursor.batchIndex >= wave.batches.length) {
    if (next.waves[next.cursor.waveIndex + 1]) {
      const used = Number.isInteger(next.verificationsUsed) ? next.verificationsUsed : 0
      if (isDocsOnlyWave(wave)) {
        next.skippedVerifications.push({
          wave: wave.group,
          waveKind: wave.kind,
          reason: SKIP_VERIFY_DOCS
        })
        advanceWave(next)
      } else if (wave.red === true) {
        // Ahead of the cap check on purpose: the red wave must not consume one
        // of the run's inter-wave verification slots. Checking it would mean
        // spending `LIMITS.interWaveFixAttempts` on a suite that is failing
        // because it was asked to, and then halting the run over it.
        next.skippedVerifications.push({
          wave: wave.group,
          waveKind: wave.kind,
          reason: SKIP_VERIFY_RED
        })
        if (opts.prove === true) {
          // The run program asks for the proof; the standalone verb does not,
          // so its states keep skip-and-advance. The proof spends no checkpoint
          // and no fix attempt: none of those counters is touched here.
          next.cursor.phase = 'red-proof'
          next.redProof = { wave: wave.group, observed: observed.slice() }
        } else {
          advanceWave(next)
        }
      } else if (checkAwaitsImplementation(next, next.cursor.waveIndex)) {
        // After the failing-test skip and before the cap test, so a wait spends
        // no checkpoint and the check after the last implementation wave keeps
        // its slot and its whole fix budget.
        next.skippedVerifications.push({
          wave: wave.group,
          waveKind: wave.kind,
          reason: SKIP_VERIFY_RED_OWED
        })
        advanceWave(next)
      } else if (used >= LIMITS.interWaveVerifications) {
        next.skippedVerifications.push({
          wave: wave.group,
          waveKind: wave.kind,
          reason: SKIP_VERIFY_CAP
        })
        advanceWave(next)
      } else {
        next.cursor.phase = 'verify'
        next.verificationsUsed = used + 1
        next.verifyFailures = 0
        next.lastVerifyErrors = []
      }
    } else {
      advanceWave(next)
    }
  }

  // Checked last, so the failures that tripped the cap are already in the state
  // the halt is reported from. The trailing test wave counts like any other.
  if (next.failures.length > LIMITS.taskFailureHalt) {
    next.halt = {
      kind: HALT_TASK_FAILURES,
      reason:
        `${next.failures.length} task failures accumulated across waves; ` +
        `more than ${LIMITS.taskFailureHalt} halts the run`
    }
  }

  return finalize(next)
}

// ---------------------------------------------------------------------------
// What a batch recorded
// ---------------------------------------------------------------------------
//
// `recordBatchResult` already adjudicates every task — a task that claimed
// success with an unusable packet is done with its report rejected, a lane result
// missing an outcome fails the whole lane — and
// then tells its caller nothing but the next action. So a caller learned what
// to do next and never learned what had just been decided, and both ship hosts
// ticked checkboxes and counted waves from the agent's own claim instead. That
// is how five tasks the machine failed got ticked beside a halt naming them.
//
// The delta is DERIVED from two states rather than stored on one: `recorded`
// describes one batch, and a durable field holding it would be read as current
// by a run resumed a day later.

/**
 * A task the batch recorded as done. When its handoff packet was unusable the
 * outcome still reads ok and carries `reportRejected` beside it: the task's
 * claim and its record agree, and the rejection is a fact about the report.
 */
export const OUTCOME_OK = 'ok'
/** A task the batch adjudicated as failed, with the reason it was failed for. */
export const OUTCOME_FAILED = 'failed'
/**
 * A task in the batch that no result accounted for. Distinct from failed on
 * purpose: it is ticked nowhere and counted in no failure budget.
 */
export const OUTCOME_NOT_ATTEMPTED = 'not-attempted'

/** An adjudication reason travels through an agent, so it is a string, not a log. */
const MAX_OUTCOME_REASON = 300

function shortReason(reason) {
  const text = typeof reason === 'string' ? reason.trim() : ''
  if (!text) return undefined
  return text.length > MAX_OUTCOME_REASON ? `${text.slice(0, MAX_OUTCOME_REASON - 1)}…` : text
}

/** The task ids the batch at `state`'s cursor was supposed to account for. */
function plannedBatchIds(state) {
  const wave =
    state && Array.isArray(state.waves) && state.cursor
      ? state.waves[state.cursor.waveIndex]
      : null
  const batch = wave && Array.isArray(wave.batches) ? wave.batches[state.cursor.batchIndex] : null
  if (!Array.isArray(batch)) return []
  return batch
    .flat(1)
    .map(t => (t && typeof t.id === 'string' ? t.id : null))
    .filter(Boolean)
}

/**
 * The per-task outcomes one `recordBatchResult` call recorded.
 *
 * Pure, and derived: `recordBatchResult` appends to `completed` and `failures`,
 * so this batch's verdicts are the tails of both, and a planned task in neither
 * was never attempted. Nothing here reads a field the recorder stored, and
 * nothing here is written back onto a state.
 *
 * @param {object} before the state passed to `recordBatchResult`
 * @param {object} after the state it returned
 * @returns {Array<{id: string, outcome: string, reason?: string,
 *   reportRejected?: string}>} this batch's
 *   outcomes only — never the run's accumulated history. Ordered by the plan,
 *   with anything recorded that the plan did not name appended after it.
 */
export function batchOutcomes(before, after) {
  const prevCompleted = before && Array.isArray(before.completed) ? before.completed.length : 0
  const prevFailures = before && Array.isArray(before.failures) ? before.failures.length : 0
  const completed = after && Array.isArray(after.completed) ? after.completed.slice(prevCompleted) : []
  const failures = after && Array.isArray(after.failures) ? after.failures.slice(prevFailures) : []

  const prevRejected =
    before && Array.isArray(before.rejectedReports) ? before.rejectedReports.length : 0
  const rejected = new Map()
  for (const r of after && Array.isArray(after.rejectedReports) ? after.rejectedReports.slice(prevRejected) : []) {
    if (r && typeof r.id === 'string') rejected.set(r.id, shortReason(r.reason))
  }

  const outcomes = new Map()
  for (const id of completed) {
    if (typeof id !== 'string') continue
    const reportRejected = rejected.get(id)
    outcomes.set(
      id,
      reportRejected ? { id, outcome: OUTCOME_OK, reportRejected } : { id, outcome: OUTCOME_OK }
    )
  }
  for (const f of failures) {
    if (!f || typeof f.id !== 'string') continue
    const reason = shortReason(f.error)
    outcomes.set(f.id, reason ? { id: f.id, outcome: OUTCOME_FAILED, reason } : { id: f.id, outcome: OUTCOME_FAILED })
  }

  const ordered = []
  for (const id of plannedBatchIds(before)) {
    if (ordered.some(o => o.id === id)) continue
    ordered.push(
      outcomes.get(id) || {
        id,
        outcome: OUTCOME_NOT_ATTEMPTED,
        reason: 'the batch result accounted for no outcome for this task'
      }
    )
  }
  for (const [id, outcome] of outcomes) {
    if (!ordered.some(o => o.id === id)) ordered.push(outcome)
  }
  return ordered
}

function normalizeErrors(errors) {
  if (!Array.isArray(errors)) return []
  return errors.filter(e => typeof e === 'string' && e.trim())
}

/**
 * Store the judged red proof of the failing-test wave and move on to the wave
 * after it. Refuses any phase but `red-proof`, as its siblings refuse a foreign
 * phase, so a wave is never advanced twice. It spends nothing and never writes
 * `failingNames`: a proof covers the wave's files only, so a suite already red
 * elsewhere would make every later failure read "new" if the proof wrote it.
 */
export function recordRedProof(state, record) {
  const next = mutable(state)
  if (next.cursor.phase !== 'red-proof') {
    fail('recordRedProof called while the run is not waiting on a red proof — ask nextStep first')
  }
  if (!record || typeof record !== 'object') fail('red proof record must be an object')
  next.redProof = {
    wave: Number.isInteger(record.wave) ? record.wave : next.redProof ? next.redProof.wave : null,
    files: Array.isArray(record.files) ? record.files : [],
    leftOut: Array.isArray(record.leftOut) ? record.leftOut : [],
    skipped: record.skipped === undefined ? null : record.skipped
  }
  // Not advanceWave: that resets the verify counters, and this phase never owned them.
  next.cursor = { waveIndex: next.cursor.waveIndex + 1, batchIndex: 0, phase: 'batch' }
  return finalize(next)
}

/**
 * Record the outcome of an inter-wave check.
 *
 * A failure buys up to `LIMITS.interWaveFixAttempts` targeted fix attempts for
 * that wave. When those are spent the errors are recorded, warned about and
 * handed to the next wave's batches (`unresolvedChecks`), and the run moves on.
 * It never halts here: the next wave often fixes what an earlier checkpoint
 * caught, and the final verification still refuses to commit a red suite.
 * Whether the caller judged the errors to block the next wave is recorded
 * beside them, for the reader.
 *
 * @param {object} state
 * @param {{ok?: boolean, errors?: string[], blocksNextWave?: boolean,
 *          skipped?: boolean, reason?: string, replanSuggested?: boolean,
 *          failing?: {names: string[], complete: boolean, from: string}}} result
 * @returns {object} a new state; `state` is left untouched
 */
export function recordVerifyResult(state, result) {
  const next = mutable(state)
  if (next.cursor.phase !== 'verify') {
    fail('recordVerifyResult called while the run is not waiting on a check — ask nextStep first')
  }
  if (!result || typeof result !== 'object') fail('verify result must be an object')

  const wave = next.waves[next.cursor.waveIndex]
  const following = next.waves[next.cursor.waveIndex + 1] || null
  if (result.replanSuggested === true) next.replanPending = true

  // A skip is a legitimate outcome — no detectable commands, pre-existing
  // failures, over budget — but it is never silent: the reason is the banner.
  if (result.skipped === true) {
    const reason = typeof result.reason === 'string' ? result.reason.trim() : ''
    if (!reason) fail('a skipped verify result must carry a non-empty "reason"')
    next.skippedVerifications.push({ wave: wave.group, waveKind: wave.kind, reason })
    return finalize(advanceWave(next))
  }

  if (typeof result.ok !== 'boolean') {
    fail('verify result must have a boolean "ok" (or skipped: true with a reason)')
  }

  // The failing names the check carried, for the next check to compare with.
  // A result without a well-formed list leaves the earlier one as it was.
  const failing = result.failing
  if (
    failing && typeof failing === 'object' &&
    Array.isArray(failing.names) && failing.names.every(n => typeof n === 'string') &&
    typeof failing.complete === 'boolean' && typeof failing.from === 'string'
  ) {
    next.failingNames = { names: [...failing.names], complete: failing.complete, from: failing.from }
  }
  if (result.ok) return finalize(advanceWave(next))

  const errors = normalizeErrors(result.errors)
  next.verifyFailures += 1
  next.lastVerifyErrors = errors

  // Still inside the fix budget: the next step is another targeted fix and a
  // re-run of the failing check.
  if (next.verifyFailures <= LIMITS.interWaveFixAttempts) return finalize(next)

  const blocks = result.blocksNextWave === true
  next.unresolved.push({
    wave: wave.group,
    waveKind: wave.kind,
    waveIndex: next.cursor.waveIndex,
    attempts: LIMITS.interWaveFixAttempts,
    errors,
    blockedNextWave: blocks
  })
  next.warnings.push(
    `${label(wave)}: ${errors.length} unresolved error(s) after ` +
      `${LIMITS.interWaveFixAttempts} fix attempts; continuing — ${label(following)} is handed them` +
      (blocks ? ', although the verdict reported they block it' : '')
  )
  return finalize(advanceWave(next))
}

/**
 * Revise groups that have not executed yet.
 *
 * Revising a group that has already run is a user-facing error rather than a
 * quietly-ignored request: the caller believes it changed the plan, and a run
 * that says otherwise only in a log has already misled it.
 *
 * @param {object} state
 * @param {Array<{group: number, tasks: Array}>} revisedGroups
 *   an empty `tasks` array drops that group's wave
 * @returns {object} a new state; `state` is left untouched
 */
export function applyReplan(state, revisedGroups) {
  const next = mutable(state)
  if (!Array.isArray(revisedGroups) || !revisedGroups.length) {
    fail('applyReplan needs a non-empty array of { group, tasks } revisions')
  }
  if (next.replansUsed >= LIMITS.replansPerRun) {
    fail(
      `replan cap reached: ${LIMITS.replansPerRun} replans per run, ` +
        `${next.replansUsed} already used`
    )
  }

  // Validate every revision before applying any of them, so a rejected replan
  // leaves the run exactly where it was.
  for (const revision of revisedGroups) {
    if (!revision || typeof revision !== 'object') fail('each revision must be an object')
    if (!Number.isInteger(revision.group)) {
      fail('each revision must name an integer "group"; the trailing test wave cannot be replanned')
    }
    if (next.executedGroups.includes(revision.group)) {
      fail(`cannot replan group ${revision.group}: it has already executed`)
    }
    validateTasks(revision.tasks, `revision for group ${revision.group}: "tasks"`)
  }

  for (const revision of revisedGroups) {
    const from = firstMutableIndex(next)
    const at = next.waves.findIndex(w => w.kind === 'impl' && w.group === revision.group)

    if (at >= 0) {
      if (at < from) fail(`cannot replan group ${revision.group}: it has already executed`)
      // A group occupies more than one wave once dependency layers split it, and
      // those waves are contiguous. Every one of them is replaced by the single
      // revised wave: leaving a later layer in place would run the tasks the
      // revision superseded after the tasks that replaced them.
      const spans = next.waves.filter(w => w.kind === 'impl' && w.group === revision.group).length
      // Read off the wave being replaced, not recomputed: the red wave is a
      // decision the PLAN made, and a replan revises a group's tasks, never
      // which group leads with the failing suite.
      const wasRed = next.waves[at] && next.waves[at].red === true
      if (!revision.tasks.length) next.waves.splice(at, spans)
      else {
        const made = makeWave('impl', revision.group, revision.tasks, next.maxParallel, next.laneCaps, {
          red: wasRed
        })
        next.waves.splice(at, spans, made.wave)
        for (const c of made.clamped) {
          next.warnings.push(
            `task ${c.id} clamped ${c.from} → ${c.to} (tier ${c.tier}) on replan of group ${revision.group}`
          )
        }
      }
      continue
    }

    if (!revision.tasks.length) continue // dropping a group that is not there
    if (from >= next.waves.length && from > 0) {
      fail(`cannot replan group ${revision.group}: the run has no unexecuted groups left`)
    }
    // A group the plan never had is inserted in ascending order, but never
    // before the cursor and never after the trailing test wave.
    let insertAt = next.waves.length
    for (let i = from; i < next.waves.length; i++) {
      const w = next.waves[i]
      if (w.kind === 'test' || w.group > revision.group) {
        insertAt = i
        break
      }
    }
    const made = makeWave('impl', revision.group, revision.tasks, next.maxParallel, next.laneCaps)
    next.waves.splice(insertAt, 0, made.wave)
    for (const c of made.clamped) {
      next.warnings.push(
        `task ${c.id} clamped ${c.from} → ${c.to} (tier ${c.tier}) on replan of group ${revision.group}`
      )
    }
  }

  next.replansUsed += 1
  next.replanPending = false
  return finalize(next)
}

function summarize(state) {
  return {
    waves: state.waves.length,
    tasksCompleted: state.completed.length,
    taskFailures: state.failures.length,
    skippedDependents: Array.isArray(state.skippedDependents) ? state.skippedDependents : [],
    reportsRejected: Array.isArray(state.rejectedReports) ? state.rejectedReports.length : 0,
    replansUsed: state.replansUsed,
    unresolved: state.unresolved,
    skippedVerifications: state.skippedVerifications,
    verificationsUsed: state.verificationsUsed || 0,
    warnings: state.warnings
  }
}

/** Tasks across a batch of lanes — one agent per lane, N tasks inside them. */
function countTasks(batch) {
  return (Array.isArray(batch) ? batch : []).reduce(
    (n, lane) => n + (Array.isArray(lane) ? lane.length : 0),
    0
  )
}

function describeStep(step) {
  switch (step.action) {
    case 'run-batch':
      return `run wave ${step.wave} batch ${step.batchIndex + 1}/${step.batchCount} ` +
        `(${step.tasks.length} lane(s), ${countTasks(step.tasks)} task(s), ` +
        `max ${step.maxParallel} parallel)`
    case 'test-wave':
      return `run the test wave, batch ${step.batchIndex + 1}/${step.batchCount} ` +
        `(${step.tasks.length} lane(s), ${countTasks(step.tasks)} task(s))`
    case 'verify':
      return step.mode === 'initial'
        ? `verify after ${step.waveKind === 'test' ? 'the test wave' : `wave ${step.wave}`}`
        : `fix and re-verify (attempt ${step.fixAttempt} of ${LIMITS.interWaveFixAttempts})`
    case 'red-proof':
      return `red proof of the failing tests written in wave ${step.wave}`
    case 'replan':
      return `replan available for group(s) ${step.revisableGroups.join(', ')} ` +
        `(${step.replansRemaining} left)`
    case 'halt':
      return `HALTED — ${step.reason}`
    default:
      return 'done'
  }
}

/** Human-readable run state, for the skill to echo between steps. */
export function formatRunState(state) {
  requireState(state)
  const step = nextStep(state)
  const lines = []
  const reportsRejected = Array.isArray(state.rejectedReports) ? state.rejectedReports.length : 0
  lines.push(
    `run: ${state.completed.length} task(s) ${step.action === 'red-proof' ? 'finished' : 'done'}, ${state.failures.length} failed ` +
      `(halts above ${LIMITS.taskFailureHalt}), ` +
      `${state.replansUsed}/${LIMITS.replansPerRun} replans used` +
      (reportsRejected > 0 ? `, ${reportsRejected} report(s) rejected` : '')
  )
  lines.push(`  next: ${describeStep(step)}`)
  for (const f of state.failures) {
    lines.push(
      `  failed ${f.id} in ${label({ kind: f.waveKind, group: f.wave })}` +
        (f.error ? `: ${f.error}` : '')
    )
  }
  for (const s of Array.isArray(state.skippedDependents) ? state.skippedDependents : []) {
    lines.push(
      `  skipped ${s.id} in ${label({ kind: s.waveKind, group: s.wave })}: needs ${s.blockedBy.join(', ')} ` +
        `(not counted as a failure)`
    )
  }
  for (const u of state.unresolved) {
    lines.push(
      `  unresolved after ${label({ kind: u.waveKind, group: u.wave })}: ` +
        `${u.errors.length} error(s) after ${u.attempts} fix attempts, carried to the next wave` +
        (u.blockedNextWave ? ' (the verdict reported they block it)' : '')
    )
  }
  for (const s of state.skippedVerifications) {
    lines.push(`  VERIFICATION SKIPPED: reason=${s.reason}`)
  }
  // The audit is recorded, so it has to be readable — a verdict nobody ever sees
  // is a verdict that may as well not exist. Printed as a tally plus a line per
  // packet that did NOT confirm: a run's confirmed packets are the boring case
  // and listing all of them would bury the two that are not.
  //
  // "recorded only" is in the banner on purpose. Anyone reading a halt beside a
  // column of `unconfirmed` will wonder whether the audit caused it; the line
  // itself answers that, at the one moment the question gets asked.
  const audits = Object.entries(
    state.evidenceAudits && typeof state.evidenceAudits === 'object' ? state.evidenceAudits : {}
  ).filter(([, a]) => a && typeof a === 'object')
  if (audits.length) {
    const tally = { [AUDIT_CONFIRMED]: 0, [AUDIT_UNCONFIRMED]: 0, [AUDIT_NOT_AUDITED]: 0 }
    for (const [, a] of audits) if (a.verdict in tally) tally[a.verdict] += 1
    lines.push(
      `  evidence audit: ${tally[AUDIT_CONFIRMED]} confirmed, ` +
        `${tally[AUDIT_UNCONFIRMED]} unconfirmed, ${tally[AUDIT_NOT_AUDITED]} not audited ` +
        `(recorded only — never gates the run)`
    )
    for (const [id, a] of audits) {
      if (a.verdict === AUDIT_CONFIRMED) continue
      lines.push(
        `    ${a.verdict} ${id}${a.source ? ` [${a.source}]` : ''}: ${a.reason}`
      )
    }
  }
  for (const w of state.warnings) lines.push(`  warning: ${w}`)
  if (state.halt) lines.push(`HALTED: ${state.halt.reason}`)
  return lines.join('\n') + '\n'
}
