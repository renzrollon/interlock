// The workflow host port (add-interlock-acp-host §1).
//
// Every guarantee in this repository comes from `cli/interlock` — which wave
// runs next, whether accumulated failures have exhausted the budget, whether a
// red unit suite blocks a commit. Exactly one guarantee came from somewhere
// else: the *spawn*. `workflows/ship.js` runs on the Claude Code dynamic
// workflow runtime and reaches a model through that runtime's `agent()` and
// `pipeline()` globals, which exist nowhere else. That is the whole portability
// hole, and it is three functions wide:
//
//   spawn        one labelled agent, given a prompt, a model and a schema
//   mapPipeline  the same, in parallel, across a batch the planner sized
//   runCli       execute `interlock` and hand back exit code plus stdout
//
// A host implements those three and nothing else. It does NOT decide wave
// order, it does NOT judge a verify result, it does NOT apply a cap or a review
// gate — those live behind `runCli` on purpose, so a second host cannot quietly
// grow a second copy of the rules. `test/spine/host.test.mjs` holds that line by
// driving a real batch through a host that cannot talk to a model at all: the
// halt still comes out of the CLI's exit status.
//
// `workflows/ship.js` deliberately does not import this module. The workflow
// runtime rejects a script containing `import()` before the run starts, so the
// script keeps using the runtime's native globals; the port is for the ACP
// driver (`cli/interlock-ship-acp`) and for tests. The two drivers share the
// CLI, which is the same split — script versus policy — the repo already had.

import { spawn as spawnProcess } from 'node:child_process'
import { delimiter, dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * Absolute path to the policy engine. Resolved from this module's own location
 * rather than from PATH or a caller-supplied string: a host that could point
 * `runCli` at some other binary is a host that could reimplement the rules and
 * still look like it was obeying them.
 */
export const INTERLOCK_BIN = join(dirname(fileURLToPath(import.meta.url)), '..', 'cli', 'interlock')

/**
 * Environment for a runner lane.
 *
 * A briefing names `interlock` bare — `interlock verify exec`, and the same
 * bare name in the implementer — while `runCli` executes `INTERLOCK_BIN` by
 * absolute path, so the runner and the CLI that wrote the briefing are one
 * binary whatever PATH says. A lane is not. A headless `-p --plugin-dir`
 * session appends each plugin's directory after the PATH it inherited (probed
 * 2026-10-05: this checkout's then `bin/` was the last entry; its `cli/` is
 * appended the same way by the session preflight), so the directory
 * placed first is the one the bare name resolves to. This copies `env` with
 * `dirname(INTERLOCK_BIN)` first and any later copy of that directory removed,
 * and writes the path back under the key the caller spelled (`Path` on
 * Windows, `PATH` when the caller named none). Nothing else moves:
 * `CLAUDE_CODE_EFFORT_LEVEL` stays the operator's.
 *
 * @param {NodeJS.ProcessEnv} [env]
 * @returns {NodeJS.ProcessEnv}
 */
export function laneEnv(env = process.env) {
  const source = env && typeof env === 'object' ? env : {}
  const key = Object.prototype.hasOwnProperty.call(source, 'PATH')
    ? 'PATH'
    : Object.keys(source).find(name => name.toLowerCase() === 'path') || 'PATH'
  const binDir = dirname(INTERLOCK_BIN)
  const current = source[key]
  const rest = typeof current === 'string' ? current.split(delimiter).filter(entry => entry !== binDir) : []
  return { ...source, [key]: [binDir, ...rest].join(delimiter) }
}

/**
 * The longest wait a timer holds. Node fires one set for longer after a
 * millisecond, so a timeout above it would end every spawn at once.
 */
export const MAX_TIMER_MS = 2 ** 31 - 1

/** The three ports a host must provide. Read by `assertWorkflowHost`. */
export const HOST_PORTS = ['spawn', 'mapPipeline', 'runCli']

/**
 * Plugin agent ids and tool allowlists for a slim spawn prefix.
 *
 * Claude Code's workflow `agent()` inherits the parent tool catalog and Skill
 * listing unless the call names a type and an allowlist. `workflows/ship.js`
 * cannot import this module (the runtime rejects `import()`), so it restates
 * the same four literals. `test/spine/plugin-agents.test.mjs` fails if they
 * drift. `kind === 'ping'` is the mechanical CLI path; everything else is a
 * worker.
 */
export const PING_AGENT = 'interlock:ping'
export const WORKER_AGENT = 'interlock:worker'
export const PING_TOOLS = Object.freeze(['Bash', 'Read', 'Write'])
export const WORKER_TOOLS = Object.freeze(['Read', 'Write', 'Edit', 'Grep', 'Glob', 'Bash'])

/**
 * The host's internal tool that returns a `--json-schema` result. An agent
 * whose `tools:` line leaves it out never gets it, so `claude -p --agent <it>
 * --json-schema` reports success with no `structured_output`
 * (anthropics/claude-code#82258, closed upstream as not planned). The two
 * agents that adapter spawns with a schema, `agents/worker.md` and
 * `agents/ping.md`, list it after their tools; a probe on 2.1.347 returned
 * `structured_output` with it listed and none without it. It is not added to
 * the `agent()` allowlists above: the Workflow runtime supplies it itself.
 */
export const SCHEMA_RESULT_TOOL = 'StructuredOutput'

/**
 * @param {string} [kind]
 * @returns {{ type: string, tools: string[] }}
 */
export function spawnPrefix(kind) {
  return kind === 'ping'
    ? { type: PING_AGENT, tools: [...PING_TOOLS] }
    : { type: WORKER_AGENT, tools: [...WORKER_TOOLS] }
}

/**
 * @typedef {object} SpawnRequest
 * @property {string} label      stable name for the agent (task id, step name)
 * @property {string} prompt     the full prompt text
 * @property {string} [model]    model slug the planner assigned, if the host can honour it
 * @property {string} [effort]   effort level the step named; absent means inherit the host's default
 * @property {object} [schema]   JSON Schema the result must satisfy
 * @property {string} [type]     plugin agent id (`interlock:ping` / `interlock:worker`)
 * @property {string[]} [tools]  tools allowlist; omitting it inherits the parent catalog
 */

/**
 * @typedef {object} CliResult
 * @property {number} code    exit status; the loop branches on this, never on prose
 * @property {string} stdout
 * @property {string} stderr
 * @property {string|null} [signal]
 */

/**
 * @typedef {object} WorkflowHost
 * @property {(req: SpawnRequest) => Promise<object|null>} spawn
 * @property {(tasks: object[], fn: (task: object, index: number) => Promise<object|null>) => Promise<Array<object|null>>} mapPipeline
 * @property {(argv: string[], opts?: { input?: string }) => Promise<CliResult>} runCli
 */

/**
 * Fail loudly at startup rather than three waves in, when a half-built host
 * turns out to be missing the one port the loop needs next.
 *
 * @param {object} host
 * @param {string} [label]
 * @returns {WorkflowHost} the same object, for chaining
 */
export function assertWorkflowHost(host, label = 'host') {
  if (!host || typeof host !== 'object') {
    throw new Error(`${label} is not a workflow host: expected an object with ${HOST_PORTS.join(', ')}`)
  }
  const missing = HOST_PORTS.filter(port => typeof host[port] !== 'function')
  if (missing.length) {
    throw new Error(`${label} is missing workflow host port(s): ${missing.join(', ')}`)
  }
  return host
}

/**
 * Execute `interlock` and resolve with its exit code and output.
 *
 * Never rejects on a non-zero exit — a non-zero exit is the answer, not an
 * error, and a host that threw on it would turn a halt into a crash. It rejects
 * only when the process could not be started at all. A run killed by a signal
 * resolves with code 1, because the loop's question is "may I continue", and the
 * answer to that for a killed CLI is no.
 *
 * Invoked as `node <cli/interlock>` rather than as an executable so it works
 * regardless of the file mode on the checkout and of what is on PATH.
 *
 * @param {string[]} argv           subcommand and flags, e.g. ['wave-state', 'next', '--json']
 * @param {object} [opts]
 * @param {string} [opts.cwd]       repo root the CLI runs in
 * @param {object} [opts.env]
 * @param {string} [opts.input]     stdin, for the CLI's `-` file arguments
 * @param {number} [opts.timeoutMs]
 * @returns {Promise<CliResult>}
 */
export function runCli(argv, { cwd = process.cwd(), env = process.env, input, timeoutMs } = {}) {
  const args = (Array.isArray(argv) ? argv : []).map(String)
  if (!args.length) {
    return Promise.reject(new Error('runCli needs at least one interlock subcommand'))
  }
  return new Promise((resolve, reject) => {
    const child = spawnProcess(process.execPath, [INTERLOCK_BIN, ...args], {
      cwd,
      env,
      stdio: ['pipe', 'pipe', 'pipe']
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const timer =
      Number.isInteger(timeoutMs) && timeoutMs > 0
        ? setTimeout(() => child.kill('SIGKILL'), timeoutMs)
        : null

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      stdout += chunk
    })
    child.stderr.on('data', chunk => {
      stderr += chunk
    })
    child.on('error', err => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code, signal) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve({
        code: typeof code === 'number' ? code : 1,
        stdout,
        stderr: signal ? `${stderr}interlock: killed by ${signal}\n` : stderr,
        signal: signal || null
      })
    })
    // A subcommand that refuses its arguments exits without reading stdin, and
    // the broken pipe would be an uncaught exception. The exit code is the answer.
    child.stdin.on('error', () => {})
    child.stdin.end(input === undefined ? '' : String(input))
  })
}

/**
 * Run a vendor CLI to completion with the prompt on stdin, and hand back
 * everything it said.
 *
 * Every adapter under `lib/host/` needs exactly this and nothing more: a
 * subprocess, a prompt written to stdin (design D2 — never argv, so a briefing
 * with inlined rubrics cannot hit an argv limit and never appears in a process
 * listing), and the exit code plus both streams. Three copies of it would be
 * three chances for one adapter to start treating a signal, a timeout or a
 * non-zero exit differently from the others, and the difference would surface as
 * a run that reported a spawn as failed on one host and empty on another.
 *
 * Never rejects for anything the CLI did. A process that could not be started at
 * all resolves with `code: null` and the spawn error on stderr, because the
 * caller's contract is a `null` spawn result either way.
 *
 * @param {string} command
 * @param {string[]} args
 * @param {object} [opts]
 * @param {string} [opts.cwd]
 * @param {object} [opts.env]
 * @param {string} [opts.input]      the prompt, written to stdin and closed
 * @param {number} [opts.timeoutMs]  0 or absent disables the wall clock
 * @param {(pid: number) => void} [opts.onStart]  told the process id once there is one
 * @returns {Promise<{code: number|null, stdout: string, stderr: string, signal: string|null, timedOut: boolean, started: boolean}>}
 */
export function execCapture(command, args = [], { cwd, env, input, timeoutMs, onStart } = {}) {
  return new Promise(resolve => {
    let child
    try {
      child = spawnProcess(command, Array.isArray(args) ? args.map(String) : [], {
        cwd,
        env,
        stdio: ['pipe', 'pipe', 'pipe']
      })
    } catch (err) {
      resolve({ code: null, stdout: '', stderr: `${command}: ${(err && err.message) || err}\n`, signal: null, timedOut: false, started: false })
      return
    }

    let stdout = ''
    let stderr = ''
    let settled = false
    let timedOut = false
    const budget = Number.isInteger(timeoutMs) && timeoutMs > 0 ? Math.min(timeoutMs, MAX_TIMER_MS) : 0
    const timer = budget
      ? setTimeout(() => {
          timedOut = true
          child.kill('SIGKILL')
        }, budget)
      : null
    if (typeof onStart === 'function' && typeof child.pid === 'number') onStart(child.pid)

    const done = value => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      resolve(value)
    }

    child.stdout.setEncoding('utf8')
    child.stderr.setEncoding('utf8')
    child.stdout.on('data', chunk => {
      stdout += chunk
    })
    child.stderr.on('data', chunk => {
      stderr += chunk
    })
    // `started` is whether a process ever existed: a spawn that failed (a
    // missing binary, a missing cwd) has no pid. An adapter reports what it did
    // with a spawn's effort only for one that started (run-host-adapters spec).
    child.on('error', err => {
      done({
        code: null,
        stdout,
        stderr: `${stderr}${command}: ${(err && err.message) || err}\n`,
        signal: null,
        timedOut,
        started: typeof child.pid === 'number'
      })
    })
    child.on('close', (code, signal) => {
      done({
        code: typeof code === 'number' ? code : null,
        stdout,
        stderr: timedOut ? `${stderr}${command}: killed after ${budget}ms\n` : stderr,
        signal: signal || null,
        timedOut,
        started: typeof child.pid === 'number'
      })
    })

    // A stdin the child never reads closes with EPIPE, which is the child's
    // choice and not a transport failure.
    child.stdin.on('error', () => {})
    child.stdin.end(input === undefined ? '' : String(input))
  })
}

/**
 * Run every item of a batch concurrently. The planner already decided how wide
 * a batch may be — splitting colliding tasks into later batches of the same
 * wave — so a host that throttled here would be overriding a policy decision it
 * does not own.
 *
 * A task that throws resolves to `null`, matching the workflow runtime's
 * `agent()` contract: a stopped or unrecoverable agent is a task failure the
 * loop must report, not an exception that unwinds the run.
 *
 * @param {object[]} items
 * @param {(item: object, index: number) => Promise<object|null>} fn
 * @returns {Promise<Array<object|null>>}
 */
export function mapPipeline(items, fn) {
  const list = Array.isArray(items) ? items : []
  return Promise.all(
    list.map((item, index) =>
      Promise.resolve()
        .then(() => fn(item, index))
        .then(result => (result === undefined ? null : result))
        .catch(() => null)
    )
  )
}

/**
 * Recover the JSON object an agent was asked to return from whatever it
 * actually said. Hosts whose transport has no schema enforcement (ACP returns
 * streamed text) need this; `null` on failure keeps them on the same contract
 * as a runtime that validates the schema itself.
 *
 * @param {string} text
 * @returns {object|null}
 */
export function parseAgentJson(text) {
  if (typeof text !== 'string') return null
  const trimmed = text.trim()
  if (!trimmed) return null

  const fenced = /```(?:json)?\s*\n([\s\S]*?)```/i.exec(trimmed)
  const candidates = [trimmed]
  if (fenced) candidates.push(fenced[1].trim())

  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate)
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {
      // fall through to the brace scan
    }
  }

  // Last resort: the first balanced object in the text. Agents prepend prose
  // more often than they malform JSON, and a run should not halt over a
  // greeting. String-aware so a brace inside a summary does not end the scan.
  for (const candidate of candidates) {
    const start = candidate.indexOf('{')
    if (start === -1) continue
    let depth = 0
    let inString = false
    let escaped = false
    for (let i = start; i < candidate.length; i++) {
      const ch = candidate[i]
      if (inString) {
        if (escaped) escaped = false
        else if (ch === '\\') escaped = true
        else if (ch === '"') inString = false
        continue
      }
      if (ch === '"') inString = true
      else if (ch === '{') depth++
      else if (ch === '}') {
        depth--
        if (depth === 0) {
          try {
            const parsed = JSON.parse(candidate.slice(start, i + 1))
            if (parsed && typeof parsed === 'object') return parsed
          } catch {
            // keep scanning; a later balanced object may parse
          }
          break
        }
      }
    }
  }
  return null
}

/**
 * A host for tests: the spawn side is a stub, the CLI side is the real binary.
 *
 * That asymmetry is the point. Stubbing `runCli` too would let a test assert
 * that the loop halted while proving nothing about *who decided* — and "the
 * host must not compute halt reasons itself" is precisely the requirement these
 * tests exist to hold. So there is no `cli` override: `runCli` always execs
 * `cli/interlock`.
 *
 * @param {object} [opts]
 * @param {string} [opts.cwd]                        repo root for the CLI
 * @param {object} [opts.env]
 * @param {(req: SpawnRequest, index: number) => (object|null|Promise<object|null>)} [opts.spawn]
 *        stub result per spawn; omitted means every agent returns null
 * @returns {WorkflowHost & { spawns: SpawnRequest[], cliCalls: string[][] }}
 */
export function createFakeHost({ cwd = process.cwd(), env = process.env, spawn } = {}) {
  const spawns = []
  const cliCalls = []

  const host = {
    spawns,
    cliCalls,
    async spawn(req) {
      const request = req && typeof req === 'object' ? req : {}
      spawns.push(request)
      if (typeof spawn !== 'function') return null
      const result = await spawn(request, spawns.length - 1)
      return result === undefined ? null : result
    },
    mapPipeline,
    runCli(argv, opts = {}) {
      cliCalls.push((Array.isArray(argv) ? argv : []).map(String))
      return runCli(argv, { cwd, env, ...opts })
    }
  }

  return assertWorkflowHost(host, 'fake host')
}
