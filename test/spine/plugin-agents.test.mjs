// Plugin agents + ship.js spawn prefix (slim-ship-spawn-prefix).
//
// A spawn that drops `tools` inherits the parent catalog. That defect is
// invisible to a source grep for "Skill" — the word never appears because the
// inherit path is the *absence* of an allowlist. These tests fail on absence.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync, existsSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  PING_AGENT,
  WORKER_AGENT,
  PING_TOOLS,
  WORKER_TOOLS,
  SCHEMA_RESULT_TOOL,
  spawnPrefix
} from '../../lib/host.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const SHIP = join(ROOT, 'workflows', 'ship.js')
const PING_MD = join(ROOT, 'agents', 'ping.md')
const WORKER_MD = join(ROOT, 'agents', 'worker.md')
const SETTLE_FIXER_MD = join(ROOT, 'agents', 'settle-fixer.md')
const REVIEWER_MD = join(ROOT, 'agents', 'reviewer.md')

function parseFrontmatter(text) {
  const m = /^---\n([\s\S]*?)\n---\n/.exec(text)
  if (!m) return null
  const values = {}
  for (const line of m[1].split('\n')) {
    const kv = /^([A-Za-z0-9_-]+):\s?(.*)$/.exec(line)
    if (kv) values[kv[1]] = kv[2]
  }
  return values
}

function splitList(value) {
  return String(value || '')
    .split(',')
    .map(s => s.trim())
    .filter(Boolean)
}

function assertSlim(tools, label) {
  assert.ok(tools.length > 0, `${label}: tools allowlist is empty`)
  for (const forbidden of ['Skill', 'Agent']) {
    assert.ok(
      !tools.some(t => t === forbidden || t.startsWith(`${forbidden}(`)),
      `${label}: tools must not include ${forbidden}`
    )
  }
  assert.ok(
    !tools.some(t => t.startsWith('mcp__')),
    `${label}: tools must not include MCP names`
  )
}

test('plugin agent files exist with slim frontmatter', () => {
  assert.ok(existsSync(PING_MD), 'agents/ping.md is missing')
  assert.ok(existsSync(WORKER_MD), 'agents/worker.md is missing')
  assert.ok(existsSync(SETTLE_FIXER_MD), 'agents/settle-fixer.md is missing')

  const ping = parseFrontmatter(readFileSync(PING_MD, 'utf8'))
  const worker = parseFrontmatter(readFileSync(WORKER_MD, 'utf8'))
  const fixer = parseFrontmatter(readFileSync(SETTLE_FIXER_MD, 'utf8'))
  assert.ok(ping && worker && fixer, 'agent files must have YAML frontmatter')
  assert.equal(ping.name, 'ping')
  assert.equal(worker.name, 'worker')
  assert.equal(fixer.name, 'settle-fixer')

  const pingTools = splitList(ping.tools)
  const workerTools = splitList(worker.tools)
  // The spawn allowlists plus the schema-result tool, which a `claude -p
  // --json-schema` spawn of these agents cannot return a result without
  // (anthropics/claude-code#82258).
  assert.deepEqual(pingTools, [...PING_TOOLS, SCHEMA_RESULT_TOOL])
  assert.deepEqual(workerTools, [...WORKER_TOOLS, SCHEMA_RESULT_TOOL])
  assertSlim(pingTools, 'agents/ping.md')
  assertSlim(workerTools, 'agents/worker.md')
  const fixerTools = splitList(fixer.tools)
  assert.deepEqual(fixerTools, [...WORKER_TOOLS], 'the settle fixer carries the worker\'s tools exactly')
  assertSlim(fixerTools, 'agents/settle-fixer.md')
  assert.ok(
    /Never invoke from a user conversation — only \/interlock:settle spawns this type\./.test(fixer.description),
    'the settle fixer description must carry the never-invoke line'
  )
  assert.ok(!('model' in fixer), 'the settle fixer names no model')

  for (const [label, fm] of [
    ['ping', ping],
    ['worker', worker],
    ['settle-fixer', fixer],
    ['reviewer', parseFrontmatter(readFileSync(REVIEWER_MD, 'utf8')) || {}]
  ]) {
    const denied = splitList(fm.disallowedTools)
    for (const need of ['Skill', 'Agent', 'mcp__*']) {
      assert.ok(denied.includes(need), `${label}: disallowedTools must include ${need}`)
    }
  }
})

/** The reviewer's tools: the worker's list with the two edit tools taken out. */
const REVIEWER_TOOLS = Object.freeze(WORKER_TOOLS.filter(t => t !== 'Write' && t !== 'Edit'))

/**
 * Problems with a reviewer agent file's tool list, each naming the tool at
 * fault. The type is the bound on what a review-loop reader can do
 * (review/reviewer-agent), so a tool that edits, spawns, invokes a skill or
 * reaches an MCP server is a problem by name.
 */
function reviewerToolProblems(text) {
  const fm = parseFrontmatter(text)
  if (!fm) return ['agents/reviewer.md has no frontmatter']
  const problems = []
  const tools = splitList(fm.tools)
  for (const t of tools) {
    if (t === 'Write' || t === 'Edit' || t === 'Agent' || t === 'Skill' || t.startsWith('Agent(') || t.startsWith('Skill(')) {
      problems.push(`tools grants ${t}`)
    } else if (t.startsWith('mcp__')) {
      problems.push(`tools grants ${t}`)
    }
  }
  if (!problems.length && tools.join(', ') !== REVIEWER_TOOLS.join(', ')) {
    problems.push(`tools is ${tools.join(', ') || '(empty)'}, not ${REVIEWER_TOOLS.join(', ')}`)
  }
  const denied = splitList(fm.disallowedTools)
  for (const need of ['Write', 'Edit', 'Skill', 'Agent', 'mcp__*']) {
    if (!denied.includes(need)) problems.push(`disallowedTools lacks ${need}`)
  }
  return problems
}

test('agents/reviewer.md is the worker\'s list without the edit tools, and reserves its type', () => {
  assert.ok(existsSync(REVIEWER_MD), 'agents/reviewer.md is missing')
  const text = readFileSync(REVIEWER_MD, 'utf8')
  const fm = parseFrontmatter(text)
  assert.ok(fm, 'agents/reviewer.md must have YAML frontmatter')
  assert.equal(fm.name, 'reviewer')

  const tools = splitList(fm.tools)
  assert.deepEqual(tools, [...REVIEWER_TOOLS], 'the reviewer carries the worker\'s tools with Write and Edit taken out')
  assert.deepEqual(tools, ['Read', 'Grep', 'Glob', 'Bash'])
  assertSlim(tools, 'agents/reviewer.md')
  assert.deepEqual(reviewerToolProblems(text), [])

  const denied = splitList(fm.disallowedTools)
  for (const need of ['Write', 'Edit', 'Skill', 'Agent', 'mcp__*']) {
    assert.ok(denied.includes(need), `reviewer: disallowedTools must include ${need}`)
  }
  assert.ok(!('model' in fm), 'the reviewer names no model')
  assert.ok(!('effort' in fm), 'the reviewer names no effort')

  const description = String(fm.description || '')
  for (const token of [
    'Never invoke from a user conversation',
    '/interlock:review-code',
    '/interlock:settle',
    '/interlock:review-artifacts',
    'sanctioned use'
  ]) {
    assert.ok(description.includes(token), `the reviewer description must carry ${token}`)
  }
  const descLine = text.split('\n').find(l => l.startsWith('description:'))
  assert.ok(descLine, 'the reviewer description is on one line')
  assert.doesNotMatch(descLine.slice('description: '.length), /: /, 'the description holds no colon followed by a space')

  const body = text.replace(/^---\n[\s\S]*?\n---\n/, '')
  for (const token of ['Do not invoke skills', 'Do not spawn other agents', 'through the shell']) {
    assert.ok(body.includes(token), `the reviewer body must carry ${token}`)
  }
})

test('a reviewer tool list that gains a write, a spawn, a skill or an MCP name fails naming it', () => {
  const text = readFileSync(REVIEWER_MD, 'utf8')
  for (const added of ['Write', 'Edit', 'Agent', 'Skill', 'mcp__x__y']) {
    const doctored = text.replace(/^tools: (.*)$/m, (_, list) => `tools: ${list}, ${added}`)
    assert.notEqual(doctored, text, 'the doctored copy must differ')
    const problems = reviewerToolProblems(doctored)
    assert.ok(
      problems.some(p => p.includes(added)),
      `a tools line adding ${added} must fail naming it; got ${JSON.stringify(problems)}`
    )
  }
})

test('spawnPrefix maps ping vs everything else', () => {
  assert.deepEqual(spawnPrefix('ping'), { type: PING_AGENT, tools: [...PING_TOOLS] })
  assert.deepEqual(spawnPrefix('implementer'), { type: WORKER_AGENT, tools: [...WORKER_TOOLS] })
  assert.deepEqual(spawnPrefix(), { type: WORKER_AGENT, tools: [...WORKER_TOOLS] })
  assert.equal(PING_AGENT, 'interlock:ping')
  assert.equal(WORKER_AGENT, 'interlock:worker')
})

test('ship.js restates only the ping literals, and passes a step\'s through untouched', () => {
  // The script used to restate all four host constants, because the workflow
  // runtime rejects module loading and every spawn it made was its own. A step
  // names the type and tools of every agent it asks for now, so what is left
  // here is the PING's — the one agent this host spawns on its own account, to
  // run a CLI command.
  const text = readFileSync(SHIP, 'utf8')

  const str = name => {
    const m = new RegExp(`const ${name} = '([^']+)'`).exec(text)
    assert.ok(m, `ship.js is missing const ${name}`)
    return m[1]
  }
  const list = name => {
    const m = new RegExp(`const ${name} = \\[([^\\]]+)\\]`).exec(text)
    assert.ok(m, `ship.js is missing const ${name}`)
    return m[1].split(',').map(s => s.replace(/['"]/g, '').trim()).filter(Boolean)
  }

  assert.equal(str('PING_AGENT'), PING_AGENT)
  assert.deepEqual(list('PING_TOOLS'), [...PING_TOOLS])
  assertSlim(list('PING_TOOLS'), 'ship.js PING_TOOLS')
  assert.ok(!list('PING_TOOLS').includes('Edit'), 'a ping must not receive Edit')
  assert.ok(!list('PING_TOOLS').includes('Grep'), 'a ping must not receive Grep')
  assert.match(text, /type:\s*PING_AGENT/)
  assert.match(text, /tools:\s*PING_TOOLS/)

  // The worker's are the STEP's, dual-written by the CLI from lib/host.mjs and
  // passed through here rather than restated.
  assert.doesNotMatch(
    text,
    /const WORKER_AGENT|const WORKER_TOOLS/,
    'ship.js must not carry the worker constants: a step names them'
  )
  assert.match(text, /type: s\.type,\n\s*tools: s\.tools,/)

  // Every spawn goes through one of the two call sites asserted above. A third
  // `agent(` call would pass the shape checks and inherit the parent's catalog,
  // so the count is pinned (ship/spawn-prefix).
  const code = text.split('\n').filter(l => !/^\s*(\/\/|\*|\/\*)/.test(l)).join('\n')
  const calls = [...code.matchAll(/(?<![\w.$])agent\(/g)]
  assert.equal(calls.length, 2, 'ship.js should have exactly two agent() call sites: ping() and spawnOne()')
  assert.match(text, /const ping = \([^)]*\) => agent\([^)]*\.\.\.pingExtra \}\)/)
  assert.match(text, /async function spawnOne\(s\) \{\n\s*const result = await agent\(/)

  const run = readFileSync(join(ROOT, 'lib', 'run.mjs'), 'utf8')
  assert.match(run, /spawnPrefix\(kind === 'ping' \? 'ping' : 'worker'\)/)
  const host = readFileSync(join(ROOT, 'lib', 'host.mjs'), 'utf8')
  assert.match(host, new RegExp(`WORKER_AGENT = '${WORKER_AGENT}'`))
  assertSlim([...WORKER_TOOLS], 'lib/host.mjs WORKER_TOOLS')
})

test('no plugin agent definition declares an effort', () => {
  // An `effort` on an agent definition outranks the level a spawn is given, so
  // every effort-routing event would still report applied while the plan's
  // effort was not in effect (spec: effort-routing — a driver forwards, and no
  // other party names an effort).
  const dir = join(ROOT, 'agents')
  const files = readdirSync(dir).filter(name => name.endsWith('.md'))
  assert.ok(files.length >= 2, `expected the plugin's agent definitions under agents/, found ${files.length}`)
  for (const name of files) {
    const frontmatter = parseFrontmatter(readFileSync(join(dir, name), 'utf8')) || {}
    assert.ok(
      !Object.prototype.hasOwnProperty.call(frontmatter, 'effort'),
      `agents/${name} declares effort: ${frontmatter.effort} — a plugin agent definition must not name an effort`
    )
  }
})

test('no plugin agent is named an advisor', () => {
  // Claude Code's advisor tool is the user's to turn on; no subagent in the
  // plugin carries the name (replace-subagent-advisors-with-advisor-tool D1).
  const agents = readdirSync(join(ROOT, 'agents')).filter(f => f.endsWith('.md'))
  assert.ok(agents.length > 0, 'agents/ holds no agent definition')
  for (const file of agents) {
    assert.doesNotMatch(file, /advisor/i, `agents/${file} is named an advisor`)
    const fm = parseFrontmatter(readFileSync(join(ROOT, 'agents', file), 'utf8')) || {}
    assert.doesNotMatch(String(fm.name ?? ''), /advisor/i, `agents/${file} declares an advisor name`)
  }
})
