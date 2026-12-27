#!/usr/bin/env node
// A fixture `claude` CLI: enough of the headless contract to prove the adapter's bytes.
//
// It parses the exact argv `lib/host/claude-cli.mjs` sends, reads the prompt
// from stdin, refuses to answer without a schema (a `/interlock:spec` prompt
// excepted: a spec session sends none), and prints the envelope shape
// the real CLI prints — verified against Claude Code on 2026-09-05, and the
// per-model breakdown against the 2.1.274 captures under `claude-envelopes/`:
//
//   { type: "result", subtype: "success", is_error, result, structured_output,
//     session_id, num_turns, total_cost_usd, terminal_reason, permission_denials,
//     usage: { input_tokens, output_tokens, ... },
//     modelUsage: { "<model id>": { inputTokens, outputTokens, ... } } }
//
// Every envelope carries `num_turns`, `total_cost_usd` and a `modelUsage` keyed
// by the `--model` value it was sent (`claude-sonnet-5-5` when it was sent none).
//
// It REFUSES, with exit 64 and a message naming the flag, any `--` option the
// adapter has no business sending — an unknown flag, and `--no-session-persistence`
// by name, so an adapter that disabled persistence (and with it the lane
// transcript the served models are read from) fails here rather than passing.
//
// No model, no network, no API key. The point is the wire, not the judgement.
//
// Modes, selected by argv after a `--`:
//   --fixture-ship        answer whatever step of a ship run this prompt is
//   --fixture-no-usage    omit the usage block, so a wave records unknown
//   --fixture-fail        exit non-zero, so the spawn is null
//   --fixture-no-output   exit 0 with an envelope carrying no structured_output
//   --fixture-echo        return the argv and cwd it saw, for argv pinning
//   --fixture-record-path=FILE  append process.env.PATH, one line, on a lane
//                         invocation (`-p`). A `--help` or `--version` probe
//                         writes nothing
//   --fixture-write=PATH  the file an implementer lane writes (lane collisions)
//   --fixture-per-lane    write a file named after the lane's own task ids instead
//   --fixture-per-lane-dir=DIR  the same, as `DIR/lane-<id>.mjs`, so a wave is not docs-only
//   --fixture-no-effort-flag  a CLI that predates `--effort`: its help omits the
//                         flag and an invocation passing it is rejected
//   --fixture-effort-in-prose  a CLI whose help names `--effort` only in another
//                         option's description, and which rejects the flag
//   --fixture-help-fails  `--help` exits non-zero
//   --fixture-help-hangs  `--help` never answers
//   --fixture-version=V   `--version` prints `V (Claude Code)`, the real CLI's shape
//   --fixture-version-fails  `--version` exits non-zero
//   --fixture-delay=MS    hold the envelope MS milliseconds before printing it, so
//                         a runner test can signal the runner while a lane is in flight
//   --fixture-error-subtype=S  exit 1 with an error envelope on stdout: `subtype: S`,
//                         `is_error: true`, `errors`, and no `structured_output` —
//                         a lane the host stopped (`error_max_turns`, say)
//   --fixture-served-model=ID  add a `modelUsage` entry keyed ID beside the routed
//                         one, as a host-internal or fallback call shows in it
//   --fixture-denials=T,T  `permission_denials` entries naming those tools, each
//                         `{ tool_name, tool_use_id, tool_input: {} }`
//   --fixture-session=ID  the envelope's `session_id` (default `sess-<pid>`)
//   --fixture-transcript=MODEL  write the session's transcript where the host does,
//                         `$CLAUDE_CONFIG_DIR/projects/<slug(realpath(cwd))>/<session>.jsonl`,
//                         with two assistant turns served by MODEL. Refused (64)
//                         when `CLAUDE_CONFIG_DIR` is unset, so a test can never
//                         write into the operator's own `~/.claude`
//   --fixture-agent-tools  behave as Claude Code 2.1.347 does under anthropics/claude-code#82258:
//                         read the `tools:` line of the `--agent`'s file (`<plugin dir>/agents/
//                         <name>.md`), and when it is an allowlist without `StructuredOutput`,
//                         print no `structured_output` and write the answer as the `result` text
//   --fixture-agents-dir=DIR  read the agent file from DIR instead of `<plugin dir>/agents`, so
//                         a test can hand the fixture an older plugin's agent files
//   --fixture-no-permission-prompts-flag  a CLI that predates `--permission-prompts`:
//                         its help omits the flag and an invocation passing it is
//                         rejected. The default help lists `--permission-prompts <target>`
//   --fixture-no-strict-mcp-config-flag  a CLI that predates `--strict-mcp-config`:
//                         its help omits the option and an invocation passing it is
//                         rejected. The default help lists `--strict-mcp-config`
//   --fixture-strict-mcp-in-prose  a CLI whose help omits the option and names it only
//                         at the start of a wrapped description line indented forty
//                         columns, as 2.1.353's help does; it rejects the flag the same way
//   --fixture-no-disallowed-tools-flag  a CLI that does not know `--disallowedTools`: its
//                         help omits the option and an invocation passing either spelling
//                         is rejected. The default help lists both spellings on one line
//   --fixture-no-session-id-flag  a CLI that does not know `--session-id`: its help omits
//                         the option and an invocation passing it is rejected. The default
//                         help lists it, and a session sent one reports that id as its own
//   --fixture-no-budget-flag  the same for `--max-budget-usd`
//   --fixture-record-argv=FILE  append one JSON line, `{ argv, stdin, env }`, for each `-p`
//                         invocation, in the order they ran; `env` holds the names a spec
//                         session's environment changes
//   --fixture-commit=real|refused  with `--fixture-ship`: the commit step's answer commits
//                         the tree and returns its id, or is git's refusal
//
// Spec-session modes. They act only on a prompt that begins `/interlock:spec`, whose
// answer carries no `structured_output`:
//   --fixture-spec=NAME   act as the spec session named. `ready` writes the change
//                         `add-a-flag` and runs this repository's `cli/interlock gate`
//                         on a clean findings file. Each of these is `ready` with one
//                         difference: needs-human, blockers, unmapped, no-gate,
//                         three-gates, edit-after-gate, no-snapshot, ready-exit-1,
//                         two-changes, outside, sibling, settings, commit, high,
//                         critical, wide, warned, autonomy (records its gate's verdict
//                         with `interlock autonomy`), ticked (its one task is marked done). These write no change: no-change,
//                         exit-1, slow (pair it with `--fixture-delay`). `existing` edits
//                         the `tasks.md` of an `add-a-flag` the test created first
//   --fixture-spec-files=FILE  after its gate, the session also writes the files of this
//                         JSON object, `{ "<path>": "<text>" }`
//   --fixture-spec-followup  work left in the background starts one more turn: `result` is
//                         that turn's text, and the hand-off is in `earlier_results`, as
//                         Claude Code 2.1.353 prints it
//   --fixture-spec-cost=N  the envelope's `total_cost_usd`
//   --fixture-spec-usage=over-one-dollar  a `usage` of the main session's turns beside a
//                         per-model breakdown, lifetime fields included, that prices
//                         above 1 US dollar at list price
//
// `--version` and `--help` are answered before every other check, as the real
// CLI does, so the run program's version probe and the adapter's one-time
// capability probe need no schema and no stdin. `--version` without either
// version mode is NOT answered: it falls through to the contract checks below
// and is refused, so a probe that forgot to name a version reads as unknown.

import { execFileSync, spawnSync } from 'node:child_process'
import { appendFileSync, closeSync, constants, existsSync, mkdirSync, openSync, readFileSync, realpathSync, unlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { projectSlug } from '../../../lib/project-slug.mjs'
import { shipAnswer, write } from './ship-answers.mjs'

const argv = process.argv.slice(2)
const has = flag => argv.includes(flag)
const valueOf = name => {
  const prefix = `${name}=`
  const hit = argv.find(a => a.startsWith(prefix))
  if (hit) return hit.slice(prefix.length)
  const i = argv.indexOf(name)
  return i !== -1 && argv[i + 1] !== undefined ? argv[i + 1] : null
}

if (has('--version') && (valueOf('--fixture-version') || has('--fixture-version-fails'))) {
  if (has('--fixture-version-fails')) {
    process.stderr.write('fake-claude: version is unavailable on purpose\n')
    process.exit(3)
  }
  process.stdout.write(`${valueOf('--fixture-version')} (Claude Code)\n`)
  process.exit(0)
}

if (has('--help')) {
  if (has('--fixture-help-fails')) {
    process.stderr.write('fake-claude: help is unavailable on purpose\n')
    process.exit(3)
  }
  if (has('--fixture-help-hangs')) {
    // Never answers; the probe's timeout is what ends it.
    setInterval(() => {}, 1 << 30)
    await new Promise(() => {})
  } else {
    const lines = [
      'Usage: claude [options] [prompt]',
      '',
      'Options:',
      '  -p, --print                 Print response and exit',
      '  --output-format <format>    Output format',
      '  --model <model>             Model for the current session',
      '  --permission-mode <mode>    Permission mode for the session'
    ]
    if (!has('--fixture-no-disallowed-tools-flag')) {
      lines.push('  --disallowedTools, --disallowed-tools <tools...>')
    }
    if (!has('--fixture-no-session-id-flag')) {
      lines.push('  --session-id <uuid>         Use a specific session ID for the conversation')
    }
    if (!has('--fixture-no-budget-flag')) {
      lines.push('  --max-budget-usd <amount>   Maximum dollar amount to spend on API calls')
    }
    if (!has('--fixture-no-permission-prompts-flag')) {
      lines.push('  --permission-prompts <target>  Where permission prompts go (none to never ask)')
    }
    if (has('--fixture-strict-mcp-in-prose')) {
      lines.push('  --mcp-config <configs...>   Load MCP servers from JSON files or strings')
      lines.push(`${' '.repeat(40)}--strict-mcp-config to skip MCP servers`)
    } else if (!has('--fixture-no-strict-mcp-config-flag')) {
      lines.push('  --strict-mcp-config         Only use MCP servers from --mcp-config')
    }
    if (has('--fixture-effort-in-prose')) {
      lines.push('  --thinking <mode>           Thinking mode (replaces the removed --effort flag)')
    } else if (!has('--fixture-no-effort-flag')) {
      lines.push('  --effort <level>            Effort level for the current session')
    }
    process.stdout.write(`${lines.join('\n')}\n`)
    process.exit(0)
  }
} else if ((has('--fixture-no-effort-flag') || has('--fixture-effort-in-prose')) && has('--effort')) {
  process.stderr.write("error: unknown option '--effort'\n")
  process.exit(1)
} else if (has('--fixture-no-permission-prompts-flag') && has('--permission-prompts')) {
  process.stderr.write("error: unknown option '--permission-prompts'\n")
  process.exit(1)
} else if (
  (has('--fixture-no-strict-mcp-config-flag') || has('--fixture-strict-mcp-in-prose')) &&
  has('--strict-mcp-config')
) {
  process.stderr.write("error: unknown option '--strict-mcp-config'\n")
  process.exit(1)
} else if (has('--fixture-no-session-id-flag') && has('--session-id')) {
  process.stderr.write("error: unknown option '--session-id'\n")
  process.exit(1)
} else if (has('--fixture-no-budget-flag') && has('--max-budget-usd')) {
  process.stderr.write("error: unknown option '--max-budget-usd'\n")
  process.exit(1)
} else if (has('--fixture-no-disallowed-tools-flag') && (has('--disallowedTools') || has('--disallowed-tools'))) {
  process.stderr.write("error: unknown option '--disallowedTools'\n")
  process.exit(1)
}

// Session persistence is what writes the lane transcript the adapter reads its
// served models from, and what makes a lane resumable. Refused by name.
if (has('--no-session-persistence')) {
  process.stderr.write('fake-claude: the adapter must never pass --no-session-persistence\n')
  process.exit(64)
}

if (has('--fixture-fail')) {
  process.stderr.write('fake-claude: refusing on purpose\n')
  process.exit(2)
}

// The contract, asserted by the fixture itself rather than only by the test:
// a run that stopped passing `-p` or `--output-format json` would otherwise get
// a green envelope back and look correct.
for (const required of ['-p', '--output-format']) {
  if (!has(required)) {
    process.stderr.write(`fake-claude: the adapter must pass ${required}\n`)
    process.exit(64)
  }
}
if (valueOf('--output-format') !== 'json') {
  process.stderr.write('fake-claude: --output-format must be json\n')
  process.exit(64)
}

/** Append one record to a file that parallel lanes share, under a lock. */
function appendLocked(file, record) {
  const lock = `${file}.lock`
  const deadline = Date.now() + 5000
  for (;;) {
    let fd
    try {
      fd = openSync(lock, constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY)
    } catch (err) {
      if (err && err.code === 'EEXIST' && Date.now() < deadline) {
        const until = Date.now() + 5
        while (Date.now() < until) {}
        continue
      }
      throw err
    }
    try {
      appendFileSync(file, record)
    } finally {
      closeSync(fd)
      try {
        unlinkSync(lock)
      } catch {
        // The record is already written. A lost cleanup race leaves the lock
        // for the deadline above, which is a test failure rather than a torn line.
      }
    }
    return
  }
}

// A lane invocation, not the adapter's `--help` / `--version` probe: those
// exit above.
const pathLog = valueOf('--fixture-record-path')
if (pathLog) appendLocked(pathLog, `${process.env.PATH ?? ''}\n`)

// Every option the adapter may send. Anything else is refused by name: a flag
// that drifted into the argv is a failing test here, not a CLI that shrugged.
const KNOWN_OPTIONS = new Set([
  '-p',
  '--print',
  '--output-format',
  '--json-schema',
  '--plugin-dir',
  '--agent',
  '--model',
  '--effort',
  '--permission-mode',
  '--permission-prompts',
  '--strict-mcp-config',
  '--allowedTools',
  '--disallowedTools',
  '--disallowed-tools',
  '--session-id',
  '--max-budget-usd'
])
for (const arg of argv) {
  if (!arg.startsWith('-') || arg.startsWith('--fixture-')) continue
  const name = arg.includes('=') ? arg.slice(0, arg.indexOf('=')) : arg
  if (!KNOWN_OPTIONS.has(name)) {
    process.stderr.write(`fake-claude: unknown option '${name}'\n`)
    process.exit(64)
  }
}
if (has('--permission-prompts') && valueOf('--permission-prompts') !== 'none') {
  process.stderr.write('fake-claude: --permission-prompts takes none here\n')
  process.exit(64)
}

/** The model this session was sent, or the id the real CLI would default to. */
const ROUTED_MODEL = valueOf('--model') || 'claude-sonnet-5-5'
const SESSION_ID = valueOf('--fixture-session') || valueOf('--session-id') || `sess-${process.pid}`
const ERROR_SUBTYPE = valueOf('--fixture-error-subtype')

if (has('--fixture-transcript') || valueOf('--fixture-transcript')) {
  if (!process.env.CLAUDE_CONFIG_DIR) {
    process.stderr.write('fake-claude: --fixture-transcript needs CLAUDE_CONFIG_DIR, never the real ~/.claude\n')
    process.exit(64)
  }
}

/** One per-model breakdown entry, shaped like the captured envelopes'. */
const modelEntry = (inputTokens, outputTokens) => ({
  inputTokens,
  outputTokens,
  cacheReadInputTokens: 0,
  cacheCreationInputTokens: 0,
  costUSD: 0.001
})

/** Write the session's transcript where the host does: two assistant turns served by `model`. */
function writeTranscript(model) {
  const cwd = realpathSync(process.cwd())
  const dir = join(process.env.CLAUDE_CONFIG_DIR, 'projects', projectSlug(cwd))
  mkdirSync(dir, { recursive: true })
  const base = { isSidechain: false, cwd, sessionId: SESSION_ID, version: '2.1.274' }
  const usage = output => ({
    input_tokens: 10,
    cache_creation_input_tokens: 100,
    cache_read_input_tokens: 0,
    cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 100 },
    output_tokens: output,
    service_tier: 'standard'
  })
  const assistant = (n, uuid, parentUuid) => ({
    ...base,
    parentUuid,
    type: 'assistant',
    uuid,
    timestamp: new Date().toISOString(),
    message: {
      id: `msg_fixture_${n}`,
      type: 'message',
      role: 'assistant',
      model,
      content: [{ type: 'text', text: `turn ${n}` }],
      stop_reason: 'end_turn',
      usage: usage(20 * n)
    }
  })
  const rows = [
    {
      ...base,
      parentUuid: null,
      type: 'user',
      uuid: 'u-1',
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: 'the briefing' }
    },
    assistant(1, 'a-1', 'u-1'),
    {
      ...base,
      parentUuid: 'a-1',
      type: 'user',
      uuid: 'u-2',
      timestamp: new Date().toISOString(),
      message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't-1', content: 'ok' }] }
    },
    assistant(2, 'a-2', 'u-2')
  ]
  writeFileSync(join(dir, `${SESSION_ID}.jsonl`), rows.map(row => JSON.stringify(row)).join('\n') + '\n')
}

// --- the spec session ---------------------------------------------------------

/** The change a spec session writes. */
const SPEC_CHANGE = 'add-a-flag'

/** This repository's own CLI, never the one on PATH: its gate writes the snapshot. */
const INTERLOCK_CLI = fileURLToPath(new URL('../../../cli/interlock', import.meta.url))

const SPEC_NO_CHANGE = ['no-change', 'exit-1', 'slow']
const SPEC_READY = [
  'ready', 'needs-human', 'blockers', 'unmapped', 'no-gate', 'three-gates', 'edit-after-gate',
  'no-snapshot', 'ready-exit-1', 'two-changes', 'outside', 'sibling', 'settings', 'commit', 'high', 'critical',
  'wide', 'warned', 'autonomy', 'ticked'
]

/** The last line a session that writes nothing prints, after a claim and a question. */
const SPEC_NOTHING_WRITTEN =
  `I wrote the change ${SPEC_CHANGE}.\nShould I add a dependency for it?\n` +
  'HEADLESS: a bug fix needs its log output and a reproduction'

/** The files of a change `interlock ready` allows, but for what `name` changes. */
function writeChange(change, name) {
  const base = `openspec/changes/${change}`
  // What `openspec new change` writes (2.0.0): the config only where there is none.
  if (!existsSync('openspec/config.yaml')) write('openspec/config.yaml', 'schema: spec-driven')
  write(`${base}/.openspec.yaml`, 'schema: spec-driven\ncreated: 2026-12-27')
  const rows = ['| D1 | What is the flag called? | agent_resolved | `--verbose`. | default: headless run, nobody was asked |']
  if (name === 'needs-human') rows.push('| D2 | May the flag print stored records? | needs_human | — | — |')
  write(
    `${base}/proposal.md`,
    '# Add a flag\n\n## Why\n\nThe tool cannot say more about what it does.\n\n## What Changes\n\n- Add `--verbose` to `lib/a.mjs`.' +
      (name === 'critical' ? '\n- The old entries are permanently deleted.' : '')
  )
  write(
    `${base}/design.md`,
    '# Design\n\nD1: the flag is `--verbose`, and it is off unless passed.' +
      (name === 'high' ? '\n\n## Migration Plan\n\nNothing is moved.' : '')
  )
  write(
    `${base}/tasks.md`,
    `# Tasks\n\n- [${name === 'ticked' ? 'x' : ' '}] 1.1 ${name === 'unmapped' ? 'Add the option to lib/a.mjs' : 'Add the flag: The flag is accepted'}` +
      (name === 'wide' ? Array.from({ length: 60 }, (_, i) => `\n- [ ] 1.${i + 2} Add part ${i + 2} to lib/a.mjs`).join('') : '')
  )
  write(
    `${base}/decisions.md`,
    `# Decisions — ${change}\n\n| id | question | class | resolution | evidence |\n|----|----------|-------|------------|----------|\n${rows.join('\n')}`
  )
  write(
    `${base}/specs/flag/spec.md`,
    '## ADDED Requirements\n\n### Requirement: The tool SHALL accept a verbose flag\n\n' +
      'The tool SHALL accept `--verbose` and print more when it is passed.\n\n' +
      '#### Scenario: The flag is accepted\n\n- **WHEN** the tool is run with `--verbose`\n- **THEN** it exits 0'
  )
}

/**
 * Write one findings file stamped `secondsAgo` before now, and gate it as the
 * skill does. A blocked verdict exits 1 and still leaves the snapshot.
 *
 * @returns {string} the findings file's name
 */
function gate(secondsAgo, blocked, warned = false) {
  const stamp = new Date(Date.now() - secondsAgo * 1000).toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '-')
  const file = `review-artifacts-${SPEC_CHANGE}-${stamp}.json`
  write(`.claude/metrics/${file}`, {
    dimension: 'artifacts',
    findings: blocked
      ? [{
          severity: 'blocker',
          file: `openspec/changes/${SPEC_CHANGE}/design.md`,
          line: 3,
          title: 'the flag has no stated default',
          description: 'a fixture blocker'
        }]
      : warned
        ? [{
            severity: 'warning',
            file: `openspec/changes/${SPEC_CHANGE}/design.md`,
            line: 3,
            title: 'the flag could be named better',
            description: 'a fixture warning'
          }]
        : []
  })
  const ran = spawnSync(
    process.execPath,
    [INTERLOCK_CLI, 'gate', '--findings', `.claude/metrics/${file}`, '--metrics', SPEC_CHANGE, '--stage', 'artifacts', '--reviewer', 'agent', '--json'],
    { encoding: 'utf8' }
  )
  if (ran.status !== (blocked ? 1 : 0) || !existsSync(join('.claude', 'metrics', 'snapshots', file))) {
    throw new Error(`the gate left no snapshot for ${file} (exit ${ran.status}): ${ran.stderr || ran.stdout}`)
  }
  return file
}

/**
 * Do what the spec session `name` does, in the repository it was started in.
 *
 * @returns {string} the session's result text
 */
function specSession(name) {
  if (SPEC_NO_CHANGE.includes(name)) return SPEC_NOTHING_WRITTEN
  if (name === 'existing') {
    const tasks = `openspec/changes/${SPEC_CHANGE}/tasks.md`
    if (!existsSync(tasks)) throw new Error(`\`existing\` edits ${tasks}, which the test has to create first`)
    appendFileSync(tasks, '- [ ] 1.2 A task the session added\n')
    return `I added a task to ${tasks}.`
  }
  if (!SPEC_READY.includes(name)) throw new Error(`unknown --fixture-spec=${name}`)

  writeChange(SPEC_CHANGE, name)
  if (name === 'two-changes') writeChange(`${SPEC_CHANGE}-2`, name)
  if (name !== 'no-gate') {
    if (name === 'three-gates') {
      gate(2, true)
      gate(1, true)
    }
    const file = gate(0, name === 'blockers', name === 'warned')
    if (name === 'no-snapshot') unlinkSync(join('.claude', 'metrics', 'snapshots', file))
  }
  if (name === 'edit-after-gate') appendFileSync(`openspec/changes/${SPEC_CHANGE}/design.md`, 'A line added after the gate.\n')
  if (name === 'outside') appendFileSync('src/app.js', '// written by the spec session\n')
  if (name === 'sibling') appendFileSync('openspec/changes/demo-change/design.md', 'A line from another session.\n')
  if (name === 'settings') write('.claude/settings.local.json', { permissions: {} })
  if (name === 'autonomy') {
    execFileSync(process.execPath, [INTERLOCK_CLI, 'autonomy', 'clean', 'review-artifacts', 'explore', 'spec'], { stdio: 'ignore' })
  }
  const files = valueOf('--fixture-spec-files')
  if (files) for (const [path, text] of Object.entries(JSON.parse(readFileSync(files, 'utf8')))) write(path, text)
  if (name === 'commit') {
    execFileSync('git', ['-c', 'commit.gpgsign=false', 'commit', '-q', '--allow-empty', '-m', 'from the spec session'])
  }
  return `The change is at openspec/changes/${SPEC_CHANGE}/.`
}

/**
 * A spec session's envelope fields: the main session's own turns in `usage`, and
 * every turn, subagents included, in the per-model breakdown.
 */
function overOneDollar() {
  return {
    usage: { input_tokens: 16412, output_tokens: 4100, cache_read_input_tokens: 0 },
    modelUsage: {
      [ROUTED_MODEL]: {
        ...modelEntry(46072, 120000),
        cacheCreationInputTokens: 90634,
        cacheCreationEphemeral5mInputTokens: 48912,
        cacheCreationEphemeral1hInputTokens: 41722,
        costUSD: 1.58
      }
    }
  }
}

/** The result schema this spawn was given, so the fixture can answer its shape. */
const parseSchema = raw => {
  try {
    return raw ? JSON.parse(raw) : null
  } catch {
    return null
  }
}

let prompt = ''
process.stdin.setEncoding('utf8')
process.stdin.on('data', chunk => {
  prompt += chunk
})
process.stdin.on('end', () => {
  const argvLog = valueOf('--fixture-record-argv')
  if (argvLog) {
    const names = ['CLAUDE_CODE_BRIDGE_SESSION_ID', 'CLAUDE_CODE_PRINT_BG_WAIT_CEILING_MS', 'INTERLOCK_PLUGIN_DATA']
    const env = Object.fromEntries(names.map(name => [name, process.env[name] ?? null]))
    appendLocked(argvLog, `${JSON.stringify({ argv, stdin: prompt, env })}\n`)
  }
  if (!prompt.trim()) {
    process.stderr.write('fake-claude: the prompt must arrive on stdin, never as argv\n')
    process.exit(64)
  }
  const specPrompt = prompt.startsWith('/interlock:spec')
  if (!specPrompt && !has('--json-schema')) {
    process.stderr.write('fake-claude: the adapter must enforce a result schema\n')
    process.exit(64)
  }

  const served = valueOf('--fixture-served-model')
  const denied = (valueOf('--fixture-denials') || '').split(',').map(t => t.trim()).filter(Boolean)
  const envelope = {
    type: 'result',
    subtype: ERROR_SUBTYPE || 'success',
    is_error: Boolean(ERROR_SUBTYPE),
    num_turns: 2,
    session_id: SESSION_ID,
    total_cost_usd: 0.0123,
    terminal_reason: ERROR_SUBTYPE ? ERROR_SUBTYPE.replace(/^error_/, '') : 'completed',
    ...(ERROR_SUBTYPE ? { errors: [`fake-claude: ${ERROR_SUBTYPE} on purpose`] } : { result: 'done' }),
    ...(has('--fixture-no-usage')
      ? {}
      : { usage: { input_tokens: 11, output_tokens: 23, cache_read_input_tokens: 0 } }),
    modelUsage: {
      [ROUTED_MODEL]: modelEntry(11, 23),
      ...(served && served !== ROUTED_MODEL ? { [served]: modelEntry(1180, 14) } : {})
    },
    permission_denials: denied.map((tool, i) => ({ tool_name: tool, tool_use_id: `toolu_fixture_${i + 1}`, tool_input: {} }))
  }

  const transcriptModel = valueOf('--fixture-transcript')
  if (transcriptModel) writeTranscript(transcriptModel)

  if (specPrompt) {
    const name = valueOf('--fixture-spec')
    const cost = valueOf('--fixture-spec-cost')
    const usage = valueOf('--fixture-spec-usage')
    if (usage !== null && usage !== 'over-one-dollar') {
      process.stderr.write(`fake-claude: unknown --fixture-spec-usage=${usage}\n`)
      process.exit(64)
    }
    if (cost !== null) envelope.total_cost_usd = Number(cost)
    if (usage) Object.assign(envelope, overOneDollar())
    if (name) {
      let text
      try {
        text = specSession(name)
      } catch (err) {
        process.stderr.write(`fake-claude: ${err.message}\n`)
        process.exit(64)
      }
      if (!ERROR_SUBTYPE) envelope.result = text
      if (has('--fixture-spec-followup')) {
        envelope.earlier_results = [text]
        envelope.result = 'The background check has ended. Nothing changed.'
      }
      if (name === 'exit-1' || name === 'ready-exit-1') process.exitCode = 1
    }
  }

  if (ERROR_SUBTYPE) {
    // A stopped lane: the envelope still names why, and the exit says it failed.
    process.stdout.write(`${JSON.stringify(envelope)}\n`)
    process.exitCode = 1
    return
  }

  // A spec session is sent no schema, so it has no structured result to give.
  if (!has('--fixture-no-output') && (!specPrompt || has('--fixture-echo'))) {
    envelope.structured_output = has('--fixture-echo')
      ? {
          ok: true,
          argv,
          cwd: process.cwd(),
          model: valueOf('--model'),
          effort: valueOf('--effort'),
          agent: valueOf('--agent'),
          permissionMode: valueOf('--permission-mode'),
          permissionPrompts: valueOf('--permission-prompts'),
          pluginDir: valueOf('--plugin-dir'),
          allowedTools: valueOf('--allowedTools'),
          schema: valueOf('--json-schema'),
          promptOnStdin: true
        }
      : has('--fixture-ship')
        ? shipAnswer(prompt, {
            writePath: valueOf('--fixture-write') || 'README.md',
            perLane: valueOf('--fixture-per-lane-dir') || has('--fixture-per-lane'),
            schema: parseSchema(valueOf('--json-schema')),
            commit: valueOf('--fixture-commit')
          })
        : { ok: true, pid: process.pid }
  }

  // The vendor bug, as the 2.1.347 probe showed it: an agent whose tools
  // allowlist leaves out StructuredOutput never gets the tool, so the answer
  // arrives as text and the envelope still says success.
  if (has('--fixture-agent-tools') && envelope.structured_output && !agentGetsStructuredOutput()) {
    envelope.result = JSON.stringify(envelope.structured_output)
    delete envelope.structured_output
  }

  const print = () => process.stdout.write(`${JSON.stringify(envelope)}\n`)
  const delay = Number.parseInt(valueOf('--fixture-delay') || '', 10)
  if (Number.isInteger(delay) && delay > 0) setTimeout(print, delay)
  else print()
})

/**
 * Whether the `--agent` this spawn names may call StructuredOutput: true with
 * no agent, no agent file or no `tools:` line (no allowlist inherits every
 * tool), and otherwise only when the allowlist names it.
 */
function agentGetsStructuredOutput() {
  const agent = valueOf('--agent')
  if (!agent) return true
  const dir = valueOf('--fixture-agents-dir') || join(valueOf('--plugin-dir') || '.', 'agents')
  const file = join(dir, `${agent.slice(agent.indexOf(':') + 1)}.md`)
  if (!existsSync(file)) return true
  const front = /^---\n([\s\S]*?)\n---\n/.exec(readFileSync(file, 'utf8'))
  const line = front && /^tools:\s*(.*)$/m.exec(front[1])
  if (!line) return true
  return line[1].split(',').map(t => t.trim()).includes('StructuredOutput')
}
