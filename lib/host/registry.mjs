// The host registry (design D1).
//
// `cli/interlock-run` is an interpreter of the program `interlock run` emits. It
// spawns what a step names and calls the argv a step names. The only thing that
// differs between running that program over Claude Code, over an ACP agent, over
// Codex or over Qwen is the transport — so a host is one file under this
// directory implementing the three-function port in `../host.mjs`, plus a
// declaration of what it cannot do.
//
// The declaration is the load-bearing half. Every adapter states the same ten
// facts, and the run program reads them rather than branching on an id:
//
//   schemaEnforced  does the CLI itself validate the result against the schema
//   modelSelect     'flag' | 'negotiated' | 'map-only' — how a slug becomes a model
//                   ('forced' is observed by run start, never declared)
//   effort          'flag' | 'negotiated' | 'unsupported' — how a named effort is applied
//   worktree        'driver' | 'runtime' — who creates a lane's worktree
//   hooks           do this repository's PreToolUse guards fire on this host
//   usage           does the CLI report token usage
//   cacheAccounting does it decompose that usage into cache reads and writes
//   billing         which account the run spends against
//   specSession     can one spawn run the spec skill, so the runner can take an intent
//   mcp             'none' | 'host-config' — whether a lane can call the MCP servers the
//                   host's own configuration loads
//
// `cacheAccounting` is separate from `usage` and not implied by it: the Workflow
// runtime demonstrates the gap by exposing a single cumulative spend scalar with
// no decomposition at all, and a run cannot banner a capability nobody declared.
//
// A capability that were merely implied by the adapter's code would be a
// capability nothing could banner, and every one of these describes a way a run
// is WEAKER than the default host. `test/spine/host-registry.test.mjs` asserts
// each adapter declares every key, so a fifth adapter cannot arrive with a
// silently absent one.
//
// The Workflow host is deliberately absent: it is reached through
// `/interlock:ship`, it owns its own worktrees (`worktree: 'runtime'`), and the
// runner refuses its id (design D10).

import { createAcpHost, isClaudeBackedCommand, parseAcpCommand, ACP_COMMAND_ENV } from './acp.mjs'
import { createClaudeHost } from './claude-cli.mjs'
import { createCodexHost } from './codex.mjs'
import { createQwenHost } from './qwen.mjs'

/** Every fact an adapter must declare. Order is the order a banner reads them. */
export const CAPABILITY_KEYS = Object.freeze([
  'schemaEnforced',
  'modelSelect',
  'effort',
  'worktree',
  'hooks',
  'usage',
  'cacheAccounting',
  'billing',
  'specSession',
  'mcp'
])

/** The allowed value of each declared capability. */
export const CAPABILITY_VALUES = Object.freeze({
  schemaEnforced: Object.freeze([true, false]),
  // `forced`: an environment variable forces one model onto every spawned
  // agent, so the per-spawn channel is ignored. OBSERVED ONLY — no adapter may
  // declare it; `interlock run start` on the Workflow host records it when
  // `CLAUDE_CODE_SUBAGENT_MODEL_FORCE` is in effect.
  modelSelect: Object.freeze(['flag', 'negotiated', 'map-only', 'forced']),
  // `unsupported`: no effort channel the adapter is verified to use on this
  // host — no per-spawn channel at all, or one the adapter does not route.
  effort: Object.freeze(['flag', 'negotiated', 'unsupported']),
  worktree: Object.freeze(['driver', 'runtime']),
  hooks: Object.freeze([true, false]),
  usage: Object.freeze([true, false]),
  // `hook`: the cache figures were recorded by the plugin's recorder hooks, not
  // reported by the host. OBSERVED ONLY — no adapter may declare it; `run close`
  // sets it when every briefed spawn of the run joined a recorded transcript
  // (`ship/agent-results`).
  cacheAccounting: Object.freeze([true, false, 'hook']),
  billing: Object.freeze(['claude-subscription-programmatic', 'chatgpt-plan-or-api', 'local']),
  // `true`: the host loads this plugin's spec skill and can run it as one spawn,
  // which is what a headless run needs before any change exists.
  specSession: Object.freeze([true, false]),
  // `none`: a lane cannot call an MCP server from the host's configuration —
  // its agent type denies MCP tools, or it starts with no configured server.
  // `host-config`: a lane can call whatever the host's own configuration loads,
  // and Interlock passes nothing that limits it.
  mcp: Object.freeze(['none', 'host-config'])
})

/**
 * The Workflow host's id. Not an adapter — the runner refuses it, and `run
 * start` treats a run without declared capabilities as this one (design D10).
 * What that assumption CONTAINS is stated once, in `lib/run.mjs`, because the
 * run program is the only party that reads it.
 */
export const WORKFLOW_HOST_ID = 'workflow'

export const HOSTS = Object.freeze({
  claude: {
    id: 'claude',
    create: opts => createClaudeHost(opts),
    capabilities: Object.freeze({
      schemaEnforced: true,
      modelSelect: 'flag',
      // `claude --help` on 2.1.285 lists `--effort <level>`, and it works with
      // `-p`. Refined at creation: the adapter probes `--help` once and observes
      // `unsupported` when the installed CLI does not list the flag (D30).
      effort: 'flag',
      worktree: 'driver',
      hooks: true,
      usage: true,
      // The vendor envelope carries `cache_read_input_tokens` and a
      // `cache_creation` block split by lifetime tier; `readClaudeEnvelope`
      // keeps both.
      cacheAccounting: true,
      billing: 'claude-subscription-programmatic',
      // Refined at creation to `false` where no plugin resolves, because
      // `--plugin-dir` is what loads the spec skill.
      specSession: true,
      // The plugin's agent type denies MCP tools on every spawn. Refined at
      // creation to `host-config` where no plugin resolves and nothing else
      // keeps the configured servers from starting.
      mcp: 'none'
    })
  },
  acp: {
    id: 'acp',
    create: opts => createAcpHost(opts),
    // Declared for the general case — an arbitrary agent behind
    // `INTERLOCK_ACP_COMMAND`. The adapter refines `hooks` when that command is
    // the Claude binary, and `billing` when it is the binary or a known wrapper
    // (`claude-agent-acp`, `claude-code-acp`), because a run that IS spending a
    // Claude subscription must say so. A wrapper does not load this plugin's
    // hooks, so those stay false and HOOKS NOT IN FORCE still prints.
    capabilities: Object.freeze({
      schemaEnforced: false,
      modelSelect: 'negotiated',
      // The protocol has no effort field; claude-agent-acp 0.84.0 advertises a
      // config option (id `effort`, category `thought_level`) that is set with
      // `session/set_config_option`, so the adapter asks the agent per session.
      effort: 'negotiated',
      worktree: 'driver',
      hooks: false,
      usage: false,
      // No usage envelope to decompose. Refined at creation only where `usage`
      // is, and it is not — an arbitrary ACP agent reports neither.
      cacheAccounting: false,
      billing: 'local',
      specSession: false,
      // An arbitrary agent loads its own MCP configuration. Refined to `none`
      // only where the command is the Claude binary naming no agent of its own.
      mcp: 'host-config'
    })
  },
  codex: {
    id: 'codex',
    create: opts => createCodexHost(opts),
    capabilities: Object.freeze({
      schemaEnforced: true,
      modelSelect: 'map-only',
      // `codex exec -c model_reasoning_effort=<lvl>` exists, but it is outside
      // this adapter's verified contract, and a Claude-derived label sent to it
      // would be a cross-vendor mapping (D29). A channel not routed.
      effort: 'unsupported',
      worktree: 'driver',
      hooks: false,
      usage: true,
      // Token usage without a cache decomposition — exactly the gap this
      // capability exists to make declarable rather than inferrable.
      cacheAccounting: false,
      billing: 'chatgpt-plan-or-api',
      specSession: false,
      // `codex exec` loads the servers in the person's Codex configuration and
      // the adapter passes nothing that limits them.
      mcp: 'host-config'
    })
  },
  qwen: {
    id: 'qwen',
    create: opts => createQwenHost(opts),
    capabilities: Object.freeze({
      schemaEnforced: true,
      modelSelect: 'map-only',
      // Qwen Code reads `model.reasoningEffort` from settings files only; its
      // CLI has no per-spawn effort channel at all (D4).
      effort: 'unsupported',
      worktree: 'driver',
      hooks: false,
      usage: false,
      cacheAccounting: false,
      billing: 'local',
      specSession: false,
      // Qwen loads the servers in its settings; the adapter limits none.
      mcp: 'host-config'
    })
  }
})

/** Every adapter id the runner accepts, for a message that names them. */
export const HOST_IDS = Object.freeze(Object.keys(HOSTS))

/**
 * Create the adapter an id names.
 *
 * Throws on an unknown id and on the Workflow host, both before any step runs:
 * a run that started and then discovered it had no host would already have
 * written a manifest and a trajectory for a run that never happened.
 *
 * @param {string} id
 * @param {object} [opts] passed through to the adapter's factory
 * @returns {import('../host.mjs').WorkflowHost & {capabilities: object}}
 */
export function createHost(id, opts = {}) {
  const wanted = typeof id === 'string' ? id.trim() : ''
  if (wanted === WORKFLOW_HOST_ID) {
    throw new Error(
      'the Workflow runtime is reached through /interlock:ship, not the runner — ' +
        `known runner hosts: ${HOST_IDS.join(', ')}`
    )
  }
  const entry = HOSTS[wanted]
  if (!entry) {
    throw new Error(`unknown host "${wanted || '(none)'}" — known hosts: ${HOST_IDS.join(', ')}`)
  }
  const host = entry.create(opts)
  return Object.assign(host, {
    id: entry.id,
    capabilities: effectiveCapabilities(entry, host)
  })
}

/**
 * The declared capabilities, refined by anything the created host observed
 * about itself.
 *
 * ACP and Claude refine today, and only toward what is true of the run. A
 * `claude` binary behind `INTERLOCK_ACP_COMMAND` means the run does have this
 * repository's hooks and is spending a Claude subscription, and with no
 * `--agent` of the operator's its lanes run under the plugin's agent types
 * (`mcp: 'none'`); declaring otherwise would suppress or invent banners on that
 * path. The Claude adapter observes `effort` from its help probe and, with no
 * plugin, `hooks: false`, `specSession: false` and possibly `mcp: 'host-config'`
 * (`claudeObserved`).
 *
 * @param {{capabilities: object}} entry
 * @param {object} host
 * @returns {object}
 */
function effectiveCapabilities(entry, host) {
  const declared = { ...entry.capabilities }
  const observed = host && typeof host.capabilities === 'object' && host.capabilities ? host.capabilities : {}
  for (const key of CAPABILITY_KEYS) {
    if (observed[key] !== undefined) declared[key] = observed[key]
  }
  return declared
}

/**
 * Whether a host id, as configured, drives Claude — the CLI directly, or an
 * ACP command that is the CLI or a known wrapper around it. The `SUBSCRIPTION
 * PATH` and `EFFORT ROUTING OVERRIDDEN` banners' condition. A wrapper is
 * recognised by its own command name (`claude-agent-acp`, `claude-code-acp`),
 * not by an argument of `npx`.
 *
 * @param {string} id
 * @param {Record<string, string|undefined>} [env]
 * @param {string} [acpCommand] an explicit --acp-command, which beats the env
 * @returns {boolean}
 */
export function drivesClaudeBinary(id, env = {}, acpCommand) {
  if (id === 'claude') return true
  if (id !== 'acp') return false
  const raw = typeof acpCommand === 'string' && acpCommand.trim()
    ? acpCommand
    : (env && env[ACP_COMMAND_ENV]) || ''
  try {
    return isClaudeBackedCommand(parseAcpCommand(raw).command)
  } catch {
    // An unusable command is not a Claude run; the adapter's own creation error
    // is what the operator will see.
    return false
  }
}
