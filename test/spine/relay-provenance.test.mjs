// What a relay is told about the file it writes, and what a halt says when a relay
// would not write it (workflows/ship.js).
//
// A relay used to be handed another agent's test results with no word of whose they
// were. Of 120 relays of `run judge` on record, 8 declined as if asked to forge them and
// auto mode denied 4 as a CI bypass, and the halt said only that nothing was copied. So
// the prompt states where the file comes from, and states only what is true: it claims no
// approval, and it never says the CLI checks what the CLI does not check.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { measuredVerify, runShip } from '../helpers/ship-harness.mjs'

const relays = (prompts, sub) => prompts.filter(p => p.relay && p.title.includes(`· run ${sub}`))

/** A repository with a test profile, so the run plans a check and judges what an agent reported of it. */
const checked = { repo: { profile: { version: 1, unit: { command: 'npm test' } } } }

/** A ship whose relay of the batch's record runs nothing and answers `answer(n)`. */
const shipRefusing = answer => runShip({ responses: { 'cli-3': { relay: async (io, n) => answer(n) } } })

test('relay prompt: Happy path — a relay handed results is told which agents returned them, and that they are not its own', async () => {
  const { prompts, output } = await runShip(checked)
  assert.match(output, /SHIP COMPLETE/, output)
  for (const [sub, label] of [['classified', 'plan-waves'], ['record-batch', '1.1'], ['judge', 'verify'], ['close', 'commit']]) {
    const [relay] = relays(prompts, sub)
    assert.ok(relay, `a relay of run ${sub}`)
    const said = /results\.json holds what other agents of this run returned to that script \(([^)]*)\)/.exec(relay.prompt)
    assert.ok(said, `${sub}: ${relay.prompt}`)
    assert.ok(said[1].includes(label), `${sub} names ${label}: ${said[1]}`)
    assert.match(relay.prompt, /You did not produce it/)
  }
})

test('relay prompt: Edge case — only the judge\'s relay says how the CLI checks a reported exit code', async () => {
  const { prompts } = await runShip(checked)
  const checks = /compares each reported exit code with the one it recorded itself when that command ran/
  assert.match(relays(prompts, 'judge')[0].prompt, checks)
  assert.doesNotMatch(relays(prompts, 'record-batch')[0].prompt, checks)
  assert.doesNotMatch(relays(prompts, 'close')[0].prompt, checks)

})

test('relay prompt: Edge case — after a step that spawned no agent the relay is asked for no results file, and nothing is claimed for one', async () => {
  // No test profile, so every check is skipped and the judge has nothing to judge. An empty
  // list miscopied at its end cannot be told from one that lost every result.
  const { prompts, output } = await runShip()
  assert.match(output, /SHIP COMPLETE/, output)
  const judges = relays(prompts, 'judge')
  assert.ok(judges.length, 'the skipped check is still judged')
  for (const { prompt } of judges) {
    assert.match(prompt, /interlock run judge --context \S+ --json/)
    assert.doesNotMatch(prompt, /results\.json|--results|Write this JSON/)
    assert.doesNotMatch(prompt, /other agents of this run|reported exit code/)
  }
})

test('relay prompt: Failure — what the judge\'s relay is told is what the CLI does: a reported pass does not replace a recorded failure', async () => {
  const measuredRed = measuredVerify({ results: [{ kind: 'unit', exitCode: 1 }] })
  const { output, prompts } = await runShip({
    ...checked,
    responses: {
      verify: (...given) => {
        measuredRed(...given)
        return { results: [{ kind: 'unit', exitCode: 0, total: 1, passed: 1, failed: 0 }] }
      }
    }
  })
  assert.match(relays(prompts, 'judge')[0].prompt, /a recorded failure stands whatever the report says/)
  assert.match(output, /CHECK RESULT DISAGREES:/, output)
  assert.doesNotMatch(output, /SHIP COMPLETE/)
})

test('relay prompt: Failure — a relay with no results is told of none, and no relay is told that a person approved anything', async () => {
  const { prompts } = await runShip()
  assert.doesNotMatch(relays(prompts, 'start')[0].prompt, /other agents of this run/)
  const all = prompts.filter(p => p.relay)
  assert.ok(all.length >= 5, `${all.length} relays`)
  for (const p of all) {
    assert.doesNotMatch(p.prompt, /\b(approved|authori[sz]ed|permission|allowed to|must not refuse|do not refuse)\b/i, p.title)
  }
})

test('relay refusal: Failure — a halt quotes why each relay gave no step', async () => {
  const { output } = await shipRefusing(n => ({
    cliStdout: '',
    ...(n === 1
      ? { problem: 'The Write was denied by the auto mode classifier:\n [CI Bypass].' }
      : { action: 'not-run: this session did not run those tests' })
  }))
  assert.match(output, /SHIP HALTED/)
  assert.match(output, /RELAY UNREADABLE/)
  assert.match(output, /the relay said "The Write was denied by the auto mode classifier: \[CI Bypass\]\."/, 'on one line, from problem')
  assert.match(output, /the relay said "not-run: this session did not run those tests"/, 'and the second relay\'s, from action')
})

test('relay refusal: Edge case — a long reason is cut, and a bare action word is no reason', async () => {
  const long = await shipRefusing(() => ({ cliStdout: '', problem: `blocked ${'x'.repeat(900)}` }))
  assert.match(long.output, /the relay said "blocked x{291}…"/, '300 characters with the mark that says it was cut')
  const whole = await shipRefusing(() => ({ cliStdout: '', problem: `blocked ${'x'.repeat(292)}` }))
  assert.match(whole.output, /the relay said "blocked x{292}"/, 'and one of exactly 300 is quoted whole')
  const bare = await shipRefusing(() => ({ cliStdout: '{ "schema"', action: 'run-batch' }))
  assert.match(bare.output, /10 relayed chars do not parse as JSON/)
  assert.doesNotMatch(bare.output, /the relay said/)
})

test('relay refusal: Happy path — a first relay that gave a reason and a second that ran it end in a finished run', async () => {
  const { output } = await runShip({
    responses: {
      'cli-3': {
        relay: async (io, n) => {
          if (n === 1) return { cliStdout: '', problem: 'the write was denied' }
          io.write()
          return (await io.run()).stdout
        }
      }
    }
  })
  assert.match(output, /SHIP COMPLETE/, output)
  assert.doesNotMatch(output, /the relay said/)
})
