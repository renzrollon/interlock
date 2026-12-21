// The host registry (spec: run-host-adapters — the runner selects a host
// adapter by id and records its declared capabilities).
//
// The registry's value is not the lookup — it is the DECLARATION. Every
// capability names a way a host is weaker than the default one, the run program
// branches on those declarations rather than on an id, and the runner banners
// each degradation. A fifth adapter arriving with a silently absent key would
// therefore be a run that quietly stopped bannering something, so the sweep
// below is over `CAPABILITY_KEYS` rather than over a list any one test wrote
// down.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  CAPABILITY_KEYS,
  CAPABILITY_VALUES,
  HOSTS,
  HOST_IDS,
  WORKFLOW_HOST_ID,
  createHost,
  drivesClaudeBinary
} from '../../lib/host/registry.mjs'
import { HOST_PORTS } from '../../lib/host.mjs'
import { ACP_COMMAND_ENV, parseAcpCommand, spawnArgsForAgent } from '../../lib/host/acp.mjs'
import * as acpModule from '../../lib/host/acp.mjs'
import * as qwenModule from '../../lib/host/qwen.mjs'
import { readFileSync } from 'node:fs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')

test('every adapter declares every capability key, with an allowed value', () => {
  assert.ok(HOST_IDS.length >= 4, 'the registry must hold the four shipped adapters')
  for (const id of HOST_IDS) {
    const entry = HOSTS[id]
    assert.equal(entry.id, id, `${id}: the entry's id must match its key`)
    assert.equal(typeof entry.create, 'function', `${id}: an adapter must have a factory`)
    for (const key of CAPABILITY_KEYS) {
      assert.ok(
        Object.prototype.hasOwnProperty.call(entry.capabilities, key),
        `${id} declares no ${key} — every degradation a host implies must be declarable`
      )
      assert.ok(
        CAPABILITY_VALUES[key].includes(entry.capabilities[key]),
        `${id}.${key} is ${JSON.stringify(entry.capabilities[key])}, not one of ${JSON.stringify(CAPABILITY_VALUES[key])}`
      )
    }
  }
})

test('the ids are unique and none of them is the Workflow host', () => {
  assert.equal(new Set(HOST_IDS).size, HOST_IDS.length)
  assert.ok(!HOST_IDS.includes(WORKFLOW_HOST_ID), 'the Workflow host is not a runner adapter')
})

test('every runner host owns its own lane worktrees', () => {
  // The isolation gap this change closed: nothing on the runner created a
  // worktree, so parallel lanes shared one tree. `driver` on every adapter is
  // what makes the run program emit a path instead of the runtime's
  // `isolation: 'worktree'`.
  for (const id of HOST_IDS) {
    assert.equal(HOSTS[id].capabilities.worktree, 'driver', `${id} must own its lane worktrees`)
  }
})

test('createHost throws on an unknown id, and names the ones it knows', () => {
  assert.throws(() => createHost('gemini', { cwd: ROOT }), /unknown host "gemini"/)
  assert.throws(() => createHost('gemini', { cwd: ROOT }), new RegExp(HOST_IDS.join(', ')))
  assert.throws(() => createHost('', { cwd: ROOT }), /known hosts/)
})

test('createHost refuses the Workflow host and says where it is reached', () => {
  assert.throws(() => createHost(WORKFLOW_HOST_ID, { cwd: ROOT }), /\/interlock:ship/)
})

test('a created host satisfies the three-function port and carries its capabilities', () => {
  const host = createHost('claude', { cwd: ROOT, env: {} })
  for (const port of HOST_PORTS) {
    assert.equal(typeof host[port], 'function', `a created host is missing ${port}`)
  }
  assert.equal(host.id, 'claude')
  for (const key of CAPABILITY_KEYS) {
    assert.notEqual(host.capabilities[key], undefined, `the created host dropped ${key}`)
  }
})

test('the ACP adapter refines hooks and billing when its command is the Claude binary', () => {
  // Declared `local`/`false` for the general case, because the agent behind
  // INTERLOCK_ACP_COMMAND is whatever the operator configured. A run that IS
  // driving Claude Code has this repository's hooks and IS spending a Claude
  // subscription, and declaring otherwise would suppress the two banners that
  // matter most on that path.
  const generic = createHost('acp', { cwd: ROOT, env: { [ACP_COMMAND_ENV]: 'some-acp-agent' } })
  assert.equal(generic.capabilities.hooks, false)
  assert.equal(generic.capabilities.billing, 'local')

  const overClaude = createHost('acp', { cwd: ROOT, env: { [ACP_COMMAND_ENV]: 'claude --acp' } })
  assert.equal(overClaude.capabilities.hooks, true)
  assert.equal(overClaude.capabilities.billing, 'claude-subscription-programmatic')

  // A wrapper spends the subscription. It does not load this plugin's hooks,
  // so claiming they fire would hide HOOKS NOT IN FORCE.
  const wrapper = createHost('acp', { cwd: ROOT, env: { [ACP_COMMAND_ENV]: 'claude-agent-acp' } })
  assert.equal(wrapper.capabilities.hooks, false)
  assert.equal(wrapper.capabilities.billing, 'claude-subscription-programmatic')
})

test('drivesClaudeBinary is true for claude, the Claude binary over ACP, and a known wrapper', () => {
  assert.equal(drivesClaudeBinary('claude', {}), true)
  assert.equal(drivesClaudeBinary('codex', {}), false)
  assert.equal(drivesClaudeBinary('qwen', {}), false)
  assert.equal(drivesClaudeBinary('acp', { [ACP_COMMAND_ENV]: 'claude --acp' }), true)
  assert.equal(drivesClaudeBinary('acp', { [ACP_COMMAND_ENV]: 'gemini --acp' }), false)
  assert.equal(drivesClaudeBinary('acp', { [ACP_COMMAND_ENV]: 'claude-agent-acp' }), true)
  assert.equal(drivesClaudeBinary('acp', { [ACP_COMMAND_ENV]: '/usr/local/bin/claude-code-acp' }), true)
  // A launcher is not Claude: its name does not say what it launches.
  assert.equal(drivesClaudeBinary('acp', { [ACP_COMMAND_ENV]: 'npx claude-agent-acp' }), false)
  // An unusable command is not a Claude run, and asking must not throw: the
  // adapter's own creation error is what the operator sees.
  assert.equal(drivesClaudeBinary('acp', {}), false)
  // An explicit --acp-command beats the environment, both ways.
  assert.equal(drivesClaudeBinary('acp', { [ACP_COMMAND_ENV]: 'gemini' }, 'claude'), true)
  assert.equal(drivesClaudeBinary('acp', { [ACP_COMMAND_ENV]: 'claude' }, 'claude-agent-acp'), true)
})

test('only Claude passes an unmapped slug through; the map-only hosts do not', () => {
  // The capability the model map reads. Claude's CLI accepts `haiku`/`sonnet`/
  // `opus`; Codex and Qwen have no idea what those mean, so an unmapped spawn
  // there is bannered rather than run on the operator's default in silence.
  assert.equal(HOSTS.claude.capabilities.modelSelect, 'flag')
  assert.equal(HOSTS.acp.capabilities.modelSelect, 'negotiated')
  assert.equal(HOSTS.codex.capabilities.modelSelect, 'map-only')
  assert.equal(HOSTS.qwen.capabilities.modelSelect, 'map-only')
})

test('effort control is a declared capability with exactly three legal values', () => {
  assert.ok(CAPABILITY_KEYS.includes('effort'), 'effort is not a declared capability key')
  assert.deepEqual([...CAPABILITY_VALUES.effort].sort(), ['flag', 'negotiated', 'unsupported'])
})

test('each host declares how it applies an effort, from what its vendor binary accepts', () => {
  // Claude passes `--effort`; ACP asks the agent; Codex has a knob the adapter
  // does not route, and Qwen has no per-spawn channel at all.
  assert.equal(HOSTS.claude.capabilities.effort, 'flag')
  assert.equal(HOSTS.acp.capabilities.effort, 'negotiated')
  assert.equal(HOSTS.codex.capabilities.effort, 'unsupported')
  assert.equal(HOSTS.qwen.capabilities.effort, 'unsupported')
})

test('forced is a legal model selection that only run start observes and no adapter declares', () => {
  assert.ok(CAPABILITY_VALUES.modelSelect.includes('forced'))
  for (const [id, entry] of Object.entries(HOSTS)) {
    assert.ok(
      ['flag', 'negotiated', 'map-only'].includes(entry.capabilities.modelSelect),
      `${id} declares modelSelect "${entry.capabilities.modelSelect}" — forced is observed, never declared`
    )
  }
})

test('hook is a legal cache accounting that only run close observes and no adapter declares', () => {
  // ship/agent-results: `hook` means the recorder's sidecar supplied the figures,
  // which only the close can establish, after it joined every briefed spawn.
  assert.deepEqual([...CAPABILITY_VALUES.cacheAccounting], [true, false, 'hook'])
  for (const [id, entry] of Object.entries(HOSTS)) {
    assert.equal(
      typeof entry.capabilities.cacheAccounting,
      'boolean',
      `${id} declares cacheAccounting ${JSON.stringify(entry.capabilities.cacheAccounting)} — hook is observed, never declared`
    )
  }
})

// The ninth fact: whether a lane can reach the MCP servers the host's own
// configuration loads (spec: run-host-adapters — MCP reach is a separately
// declared host capability). Hosts are created against this repository with an
// empty environment, never a vendor binary: creation spawns nothing.

const acpHost = command =>
  createHost('acp', { cwd: ROOT, env: { [ACP_COMMAND_ENV]: command } })

test('mcp fact: mcp is the last capability key and admits exactly none and host-config', () => {
  assert.equal(CAPABILITY_KEYS[CAPABILITY_KEYS.length - 1], 'mcp')
  assert.deepEqual([...CAPABILITY_VALUES.mcp], ['none', 'host-config'])
})

test('mcp fact: claude declares none and acp, codex and qwen declare host-config', () => {
  assert.equal(HOSTS.claude.capabilities.mcp, 'none')
  assert.equal(HOSTS.acp.capabilities.mcp, 'host-config')
  assert.equal(HOSTS.codex.capabilities.mcp, 'host-config')
  assert.equal(HOSTS.qwen.capabilities.mcp, 'host-config')
})

test('mcp fact: a claude host created in this repository reads none', () => {
  const host = createHost('claude', { cwd: ROOT, env: {} })
  assert.equal(host.capabilities.mcp, 'none')
})

test('mcp fact: the acp adapter reads none only over the claude binary naming no agent of its own', () => {
  assert.equal(acpHost('claude --acp').capabilities.mcp, 'none')
  for (const command of ['claude --agent mine --acp', 'claude --agent=mine --acp', 'claude-agent-acp', 'some-acp-agent']) {
    assert.equal(acpHost(command).capabilities.mcp, 'host-config', command)
  }
})

test('mcp fact: namesPluginAgent and spawnArgsForAgent are decided together', () => {
  assert.equal(typeof acpModule.namesPluginAgent, 'function', 'acp.mjs must export namesPluginAgent')
  for (const command of [
    'claude --acp',
    'claude --agent mine --acp',
    'claude --agent=mine --acp',
    'claude-agent-acp',
    'some-acp-agent'
  ]) {
    const parsed = parseAcpCommand(command)
    const named = acpModule.namesPluginAgent(parsed)
    const args = spawnArgsForAgent(parsed, 'interlock:worker')
    const prepended = args[0] === '--agent' && args[1] === 'interlock:worker'
    assert.equal(prepended, named, `${command}: the argv and the fact must be decided by one predicate`)
    assert.equal(named, command === 'claude --acp', command)
  }
  // The existing hooks refinement is unchanged.
  assert.equal(acpHost('claude --acp').capabilities.hooks, true)
  assert.equal(acpHost('claude-agent-acp').capabilities.hooks, false)
  assert.equal(acpHost('some-acp-agent').capabilities.hooks, false)
})

test('mcp fact: qwen and acp carry approval words and codex carries none', () => {
  assert.equal(typeof qwenModule.QWEN_APPROVAL_NOTE, 'string', 'qwen.mjs must export QWEN_APPROVAL_NOTE')
  assert.equal(typeof acpModule.ACP_APPROVAL_NOTE, 'string', 'acp.mjs must export ACP_APPROVAL_NOTE')
  const qwen = createHost('qwen', { cwd: ROOT, env: {} })
  assert.ok(String(qwen.approvalNote).includes('--yolo'), String(qwen.approvalNote))
  assert.equal(qwen.approvalNote, qwenModule.QWEN_APPROVAL_NOTE)
  const acp = acpHost('some-acp-agent')
  assert.ok(String(acp.approvalNote).includes('answers allow'), String(acp.approvalNote))
  assert.equal(acp.approvalNote, acpModule.ACP_APPROVAL_NOTE)
  const codex = createHost('codex', { cwd: ROOT, env: {} })
  assert.equal(codex.approvalNote, undefined)
})

test('mcp fact: the registry header names mcp and no longer counts eight facts', () => {
  const source = readFileSync(join(ROOT, 'lib', 'host', 'registry.mjs'), 'utf8')
  const header = source.slice(0, source.indexOf('\nimport '))
  assert.ok(!/\beight\b/i.test(header), 'the header comment still says eight')
  assert.ok(/\bmcp\b/.test(header), 'the header comment does not name mcp')
})
