// The Claude Code environment a Workflow run's routing reads (design D1, D2).
//
// Pure, and imports nothing: `lib/run.mjs` and `lib/doctor.mjs` both read it,
// and neither may load an adapter — adapters spawn vendor binaries. This module
// only parses. The spawn that learns the host's version lives beside the effort
// probe in `./claude-cli.mjs`; what the run does with the reading is decided in
// `decideHostEnvironment` in `lib/run.mjs`.
//
// Every name and number below is a fact about Claude Code, not an Interlock
// threshold, so each is a named constant in the module that reads it — the
// convention every `INTERLOCK_*` reader follows. The two version floors are the
// load-bearing ones:
//
//   SUBAGENT_MODEL_DEFAULT_ONLY_MIN_VERSION  from 2.1.251 `CLAUDE_CODE_SUBAGENT_MODEL`
//     sets only the DEFAULT subagent model; a model named at spawn time wins.
//     Below it the variable replaces every agent's model. If the task-1 probe in
//     the change's design.md shows a spawn-time model does NOT win on a current
//     host, this constant becomes `null`, which disables the default-only reading
//     on every version — a one-constant revert, which is why it is a constant.
//   SUBAGENT_MODEL_FORCE_MIN_VERSION  from 2.1.257 `CLAUDE_CODE_SUBAGENT_MODEL_FORCE`
//     forces one model onto every agent. Below it the variable is inert.
//   MODS_MIN_HOST_VERSION  from 2.1.295 a plugin's hooks module (hooks/hooks.json
//     `modules`) loads with every event and call the interactive surfaces use
//     (`prompt.autocomplete`, `$.ui.notify`, `$.ui.copy`, `$.prompt.read`,
//     `$.prompt.fill`, a label-only `Button`, an `Svg`). From MODS_LOAD_MIN_VERSION
//     (2.1.292) to below the floor the module loads, draws nothing, toasts the floor
//     once and keeps its in-process launch guard; below 2.1.292 the engine refuses
//     the whole module ("prompt.autocomplete is not an event") and the settings-hook
//     guard is the only launch guard. Either way the run is exactly today's;
//     doctor's `mods` row is advice only and says which case the engine is in.

/** Override the binary, for a wrapper or a fixture. Read by the adapter, the doctor and the probes. */
export const CLAUDE_COMMAND_ENV = 'INTERLOCK_CLAUDE_COMMAND'

export const SUBAGENT_MODEL_ENV = 'CLAUDE_CODE_SUBAGENT_MODEL'
export const SUBAGENT_MODEL_FORCE_ENV = 'CLAUDE_CODE_SUBAGENT_MODEL_FORCE'
export const WORKFLOW_MAX_CONCURRENT_ENV = 'CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS'
/** Advice only: Workflow `agent()` calls are unaffected by agent teams. */
export const AGENT_TEAMS_ENV = 'CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS'
/** Set (and not `0`/`false`), the engine turns its advisor tool off whatever the settings say. */
export const ADVISOR_DISABLE_ENV = 'CLAUDE_CODE_DISABLE_ADVISOR_TOOL'
/** Either one set routes the session through Bedrock, where haiku is often unreachable. */
export const BEDROCK_ENVS = Object.freeze(['CLAUDE_CODE_USE_BEDROCK', 'AWS_BEDROCK'])

export const SUBAGENT_MODEL_DEFAULT_ONLY_MIN_VERSION = '2.1.251'
export const SUBAGENT_MODEL_FORCE_MIN_VERSION = '2.1.257'
// 2.1.295, not the first mods release: on 2.1.287 a module that hooks `prompt.autocomplete`
// fails strict validate ("is not an event") and a kit test stubbing a newer call fails
// to load; a scratch plugin with exactly the interactive surfaces' set passed both
// on 2.1.295 (design D3). CI's floor leg installs whatever this says.
export const MODS_MIN_HOST_VERSION = '2.1.295'
// The first engine that loads this module at all. Probed 2026-11-07 (PR #37, tty,
// npm builds): 2.1.290 and 2.1.291 refuse it at validate and at runtime
// ("prompt.autocomplete is not an event"); 2.1.292, 2.1.293 and 2.1.294 load it,
// fire the floor gate and toast once; 2.1.295 draws the panes.
export const MODS_LOAD_MIN_VERSION = '2.1.292'
// The first engine version that loads each event the module hooks and the plugin
// directory's own event list does not yet accept. Same 2026-11-07 probe as
// MODS_LOAD_MIN_VERSION: 2.1.290 and 2.1.291 refuse `prompt.autocomplete`, 2.1.292 loads it.
// test/spine/mod-pins.test.mjs holds each entry to docs/13-the-guards.md and to the load floor.
export const MOD_EVENT_FLOORS = Object.freeze({ 'prompt.autocomplete': '2.1.292' })
// From 2.1.292 a per-call `effort` on the Agent tool is applied. Gates the
// doctor's per-call effort row: below it a prose spawn's effort is ignored.
export const PER_CALL_EFFORT_MIN_VERSION = '2.1.292'
// From 2.1.277 Claude Code reads a project's `AGENTS.md` by itself when no `CLAUDE.md`,
// `.claude/CLAUDE.md` or `CLAUDE.local.md` exists. Source: "Reading `AGENTS.md` directly
// requires Claude Code v2.1.277 or later" (code.claude.com/docs/en/memory, fetched
// 2026-12-04). Named by `interlock agents-md` as advice (offer-a-workflow-block-for-agents-md
// design §9, ledger D12, D24); nothing probes the installed version against it.
export const AGENTS_MD_MIN_HOST_VERSION = '2.1.277'

/** The vendor's accepted range for the concurrency override. Outside it, the value is not a count. */
export const WORKFLOW_MAX_CONCURRENT_RANGE = Object.freeze({ min: 1, max: 256 })

/**
 * The installed CLI's command line: `$INTERLOCK_CLAUDE_COMMAND` or `claude`,
 * split on whitespace — the same split the adapter applies to the same variable.
 *
 * @returns {string[]} `[bin, ...fixedArgs]`
 */
export function claudeCommandArgv(env) {
  const raw = env && typeof env[CLAUDE_COMMAND_ENV] === 'string' ? env[CLAUDE_COMMAND_ENV].trim() : ''
  return (raw || 'claude').split(/\s+/)
}

/**
 * The first `major.minor.patch` in the output of `claude --version`
 * (`2.1.274 (Claude Code)`), or null. Unknown stays unknown: nothing here
 * guesses a version from anything else.
 */
export function parseClaudeVersion(text) {
  if (typeof text !== 'string') return null
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(text)
  return m ? `${Number(m[1])}.${Number(m[2])}.${Number(m[3])}` : null
}

/**
 * Compare two versions numerically, part by part, with semver's prerelease
 * order after that: `1.8.0-rc.1` is below `1.8.0`. Returns -1, 0 or 1, or null
 * when either side has no `major.minor.patch` — never a guess at an order.
 */
export function compareVersions(a, b) {
  const left = parseSemver(a)
  const right = parseSemver(b)
  if (!left || !right) return null
  for (let i = 0; i < 3; i++) {
    if (left.core[i] !== right.core[i]) return left.core[i] < right.core[i] ? -1 : 1
  }
  return comparePrerelease(left.pre, right.pre)
}

function parseSemver(text) {
  if (typeof text !== 'string') return null
  const m = /(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*))?/.exec(text)
  if (!m) return null
  return { core: [Number(m[1]), Number(m[2]), Number(m[3])], pre: m[4] ? m[4].split('.') : [] }
}

/** Semver 2.0.0 §11: no prerelease ranks above any; numeric ids compare as numbers and below alphanumeric ones. */
function comparePrerelease(x, y) {
  if (!x.length || !y.length) return x.length === y.length ? 0 : x.length ? -1 : 1
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    if (i >= x.length) return -1
    if (i >= y.length) return 1
    if (x[i] === y[i]) continue
    const [xn, yn] = [/^\d+$/.test(x[i]), /^\d+$/.test(y[i])]
    if (xn && yn) return Number(x[i]) < Number(y[i]) ? -1 : 1
    if (xn !== yn) return xn ? -1 : 1
    return x[i] < y[i] ? -1 : 1
  }
  return 0
}

/** A variable's trimmed value, or null when it is unset or blank. */
function valueOf(env, name) {
  const raw = env && typeof env[name] === 'string' ? env[name].trim() : ''
  return raw || null
}

/**
 * Whether a switch-like variable is on: non-empty and not `0` or `false` — the
 * test the validate ping applied to the Bedrock variables, kept exactly.
 */
function enabled(value) {
  return value !== null && !['0', 'false'].includes(value.toLowerCase())
}

/**
 * What the environment, the host version and the machine say, before anything
 * is decided from them. The raw observation is what a run stores on its
 * manifest, so a later reader sees exactly what the decision saw.
 *
 * Throws only if `env` itself throws on read; every caller that hands it an
 * environment it does not own wraps the call.
 *
 * @param {Record<string, string|undefined>} env
 * @param {{version?: string|null, cpuCount?: number|null}} [host]
 */
export function observeClaudeEnv(env, { version = null, cpuCount = null } = {}) {
  const force = valueOf(env, SUBAGENT_MODEL_FORCE_ENV)
  const teams = valueOf(env, AGENT_TEAMS_ENV)
  const advisorOff = valueOf(env, ADVISOR_DISABLE_ENV)
  const rawSlots = valueOf(env, WORKFLOW_MAX_CONCURRENT_ENV)
  let maxConcurrent = null
  if (rawSlots !== null) {
    const n = /^\d+$/.test(rawSlots) ? Number(rawSlots) : NaN
    const valid =
      Number.isInteger(n) && n >= WORKFLOW_MAX_CONCURRENT_RANGE.min && n <= WORKFLOW_MAX_CONCURRENT_RANGE.max
    maxConcurrent = { raw: rawSlots, value: valid ? n : null, valid }
  }
  return {
    version: parseClaudeVersion(version),
    subagentModel: valueOf(env, SUBAGENT_MODEL_ENV),
    subagentModelForce: force,
    subagentModelForceEnabled: force !== null && enabled(force),
    maxConcurrent,
    agentTeams: teams,
    advisorDisabled: advisorOff !== null && enabled(advisorOff),
    bedrock: BEDROCK_ENVS.filter(name => {
      const value = valueOf(env, name)
      return value !== null && enabled(value)
    }),
    cpuCount: Number.isInteger(cpuCount) && cpuCount > 0 ? cpuCount : null
  }
}

/**
 * The version-aware reading of the two model variables (design D1's table),
 * shared by the run program's decision and the doctor's advice so the two
 * cannot read one environment two ways.
 *
 * An unreadable version takes the conservative reading on both: FORCE is
 * effective and the plain variable overrides.
 */
export function readModelRouting(observation) {
  const o = observation && typeof observation === 'object' ? observation : {}
  const version = parseClaudeVersion(o.version)
  const known = version !== null
  const forceEffective =
    o.subagentModelForceEnabled === true && !(known && compareVersions(version, SUBAGENT_MODEL_FORCE_MIN_VERSION) < 0)
  const plain = typeof o.subagentModel === 'string' && o.subagentModel ? o.subagentModel : null
  const defaultOnly =
    !forceEffective &&
    plain !== null &&
    SUBAGENT_MODEL_DEFAULT_ONLY_MIN_VERSION !== null &&
    known &&
    compareVersions(version, SUBAGENT_MODEL_DEFAULT_ONLY_MIN_VERSION) >= 0
  return {
    version,
    versionKnown: known,
    forceEffective,
    // Set, on a host that predates the variable: it does nothing there.
    forceInert: o.subagentModelForceEnabled === true && !forceEffective,
    plainDefaultOnly: defaultOnly,
    plainOverrides: !forceEffective && plain !== null && !defaultOnly
  }
}

/**
 * The concurrency the runtime will honour, as far as this process can observe
 * it (design D5): the override when it is a valid count, otherwise the vendor
 * default — which the runtime may reduce on a small machine by an amount the
 * vendor does not publish, so the CPU count is recorded and no number is
 * invented. An invalid override is recorded with its raw text and otherwise
 * read as unset.
 */
export function runtimeSlotsOf(observation) {
  const o = observation && typeof observation === 'object' ? observation : {}
  const mc = o.maxConcurrent && typeof o.maxConcurrent === 'object' ? o.maxConcurrent : null
  const cpuCount = Number.isInteger(o.cpuCount) ? o.cpuCount : null
  if (mc && mc.valid) return { observed: mc.value, source: 'env', cpuCount }
  return { observed: null, source: 'vendor-default', cpuCount, ...(mc ? { invalid: mc.raw } : {}) }
}
