// The MCP reach banner wording (spec: run-host-adapters — a run whose lanes can
// reach MCP servers says so). `lib/host/mcp-reach.mjs` decides the line from the
// declared capability, never from a host id, and imports nothing so the runner
// gains no other module by importing it. The module is read through a dynamic
// import so a missing file fails each test by name instead of failing to link.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const MODULE_PATH = join(ROOT, 'lib', 'host', 'mcp-reach.mjs')

const load = () => import('../../lib/host/mcp-reach.mjs')

test('mcp reach: host-config gives one in-reach line naming the host and the configuration', async () => {
  const { mcpReachBanners } = await load()
  const lines = mcpReachBanners('codex', { mcp: 'host-config' })
  assert.equal(lines.length, 1)
  assert.ok(lines[0].startsWith('MCP IN REACH (codex):'), lines[0])
  assert.ok(lines[0].includes('configuration'), lines[0])
})

test('mcp reach: an approval note ends the in-reach line after a semicolon and adds no second line', async () => {
  const { mcpReachBanners } = await load()
  const note = 'this host runs with --yolo, so every tool call is approved without a prompt'
  const lines = mcpReachBanners('qwen', { mcp: 'host-config' }, note)
  assert.equal(lines.length, 1)
  assert.ok(lines[0].startsWith('MCP IN REACH (qwen):'), lines[0])
  assert.ok(lines[0].endsWith(`; ${note}`), lines[0])
})

test('mcp reach: an empty or non-string approval note adds nothing', async () => {
  const { mcpReachBanners } = await load()
  const bare = mcpReachBanners('codex', { mcp: 'host-config' })
  for (const note of ['', undefined, null, 7, {}, [], true]) {
    assert.deepEqual(mcpReachBanners('codex', { mcp: 'host-config' }, note), bare, `note ${JSON.stringify(note)}`)
  }
})

test('mcp reach: none gives no line, with or without a note', async () => {
  const { mcpReachBanners } = await load()
  assert.deepEqual(mcpReachBanners('claude', { mcp: 'none' }), [])
  assert.deepEqual(mcpReachBanners('claude', { mcp: 'none' }, 'every tool call is approved without a prompt'), [])
})

test('mcp reach: an absent, unknown or malformed fact is bannered as not declared', async () => {
  const { mcpReachBanners } = await load()
  const cases = [
    ['absent', {}],
    ['named', { mcp: 'named' }],
    ['null capabilities', null],
    ['string capabilities', 'host-config'],
    ['array capabilities', ['host-config']]
  ]
  for (const [label, capabilities] of cases) {
    const lines = mcpReachBanners('gemini', capabilities)
    assert.equal(lines.length, 1, label)
    assert.ok(lines[0].startsWith('MCP REACH NOT DECLARED (gemini):'), `${label}: ${lines[0]}`)
    assert.ok(!lines.some((line) => line.startsWith('MCP IN REACH')), label)
  }
})

test('mcp reach: a fact that throws when read is bannered as not declared, never as none', async () => {
  const { mcpReachBanners } = await load()
  const throwing = Object.defineProperty({}, 'mcp', {
    enumerable: true,
    get() {
      throw new Error('unreadable')
    }
  })
  const trap = new Proxy({}, {
    get() {
      throw new Error('unreadable')
    }
  })
  for (const [label, capabilities] of [['throwing getter', throwing], ['throwing proxy', trap]]) {
    let lines
    assert.doesNotThrow(() => {
      lines = mcpReachBanners('codex', capabilities)
    }, label)
    assert.equal(lines.length, 1, label)
    assert.ok(lines[0].startsWith('MCP REACH NOT DECLARED (codex):'), `${label}: ${lines[0]}`)
  }
})

test('mcp reach: the object the claude adapter observes with no plugin and no flag is bannered in reach', async () => {
  const { mcpReachBanners } = await load()
  const lines = mcpReachBanners('claude', { hooks: false, mcp: 'host-config', effort: 'flag' })
  assert.equal(lines.length, 1)
  assert.ok(lines[0].startsWith('MCP IN REACH (claude):'), lines[0])
})

test('mcp reach: two host ids with the same fact and no note differ only in the id', async () => {
  const { mcpReachBanners } = await load()
  const [a] = mcpReachBanners('alpha', { mcp: 'host-config' })
  const [b] = mcpReachBanners('beta', { mcp: 'host-config' })
  assert.notEqual(a, b)
  assert.equal(a.replace('alpha', '<id>'), b.replace('beta', '<id>'))
})

test('mcp reach: a host id that is not a non-empty string prints as unknown host', async () => {
  const { mcpReachBanners } = await load()
  for (const id of [undefined, null, '', 5, {}, []]) {
    const [inReach] = mcpReachBanners(id, { mcp: 'host-config' })
    assert.ok(inReach.includes('(unknown host)'), `${JSON.stringify(id)}: ${inReach}`)
    const [notDeclared] = mcpReachBanners(id, {})
    assert.ok(notDeclared.includes('(unknown host)'), `${JSON.stringify(id)}: ${notDeclared}`)
  }
})

test('mcp reach: no call throws over a matrix of wrong-typed arguments', async () => {
  const { mcpReachBanners } = await load()
  const junk = [undefined, null, '', 'x', 0, 1, true, {}, [], () => {}, Symbol('s'), { mcp: Symbol('v') }]
  for (const id of junk) {
    for (const capabilities of junk) {
      for (const note of junk) {
        let out
        assert.doesNotThrow(() => {
          out = mcpReachBanners(id, capabilities, note)
        })
        assert.ok(Array.isArray(out))
        assert.ok(out.every((line) => typeof line === 'string'))
      }
    }
  }
  assert.doesNotThrow(() => mcpReachBanners())
})

test('mcp reach: the prefixes are frozen and every line begins with one of them', async () => {
  const { MCP_REACH_BANNER_PREFIXES, mcpReachBanners } = await load()
  assert.ok(Object.isFrozen(MCP_REACH_BANNER_PREFIXES))
  assert.deepEqual({ ...MCP_REACH_BANNER_PREFIXES }, {
    inReach: 'MCP IN REACH',
    notDeclared: 'MCP REACH NOT DECLARED'
  })
  const prefixes = Object.values(MCP_REACH_BANNER_PREFIXES)
  const lines = [
    ...mcpReachBanners('codex', { mcp: 'host-config' }),
    ...mcpReachBanners('codex', {}),
    ...mcpReachBanners('qwen', { mcp: 'host-config' }, 'a note')
  ]
  assert.equal(lines.length, 3)
  for (const line of lines) {
    assert.ok(prefixes.some((prefix) => line.startsWith(prefix)), line)
  }
})

test('mcp reach: the module holds no import statement', () => {
  const source = readFileSync(MODULE_PATH, 'utf8')
  assert.ok(!/^\s*import\b/m.test(source), 'the module must import nothing')
  assert.ok(!/\bimport\s*\(/.test(source), 'the module must not import dynamically either')
})
