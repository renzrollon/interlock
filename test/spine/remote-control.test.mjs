// Using Interlock from a phone (spec/remote-control and spec/checkpoint-reading):
// whose go starts a ship run, and what the guide and the pages say. Pins are by
// token. Each file is read inside its case, so a missing one fails the cases
// that need it by name, not this whole file.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { decideLaunch, emptyRecord, withLaunch, withPrompt } from '../../lib/launch-rule.mjs'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = path => readFileSync(join(ROOT, path), 'utf8')

const guide = () => read('docs/18-from-your-phone.md')

/** The launch section of the ship skill, the sentence that authorizes it, and what stands before that sentence. */
function launch() {
  const text = read('skills/ship/SKILL.md')
  const from = text.indexOf('## 2. Launch the workflow')
  const section = text.slice(from, text.indexOf('\n## 3.', from))
  const at = section.indexOf('your authorization')
  assert.ok(from !== -1 && at !== -1, 'skills/ship/SKILL.md lost its launch section or the sentence that authorizes it')
  const start = Math.max(section.lastIndexOf('. ', at) + 2, section.lastIndexOf('\n', at) + 1)
  const stop = section.indexOf('.', at)
  return { rule: section.slice(section.indexOf('\n'), start), sentence: section.slice(start, stop + 1) }
}

function assertTokens(text, tokens, where) {
  for (const token of tokens) {
    const found = token instanceof RegExp ? token.test(text) : text.includes(token)
    assert.ok(found, `${where} does not say ${token}`)
  }
}

/** A line of `text` that holds every token; pages here write one paragraph or row to a line. */
function lineWith(text, tokens, where) {
  const line = text.split('\n').find(l => tokens.every(t => (t instanceof RegExp ? t.test(l) : l.includes(t))))
  assert.ok(line, `${where} has no line with ${tokens.join(' and ')}`)
  return line
}

const RULE = 'the rule of skills/ship/SKILL.md'

test('Go, happy path — a request from the phone starts the run', () => {
  assertTokens(launch().rule, [/\bperson/i, /\bphone\b/i], RULE)
})

test('Go, edge case — the person\'s own condition is met by another session', () => {
  assertTokens(launch().rule, [/\bperson/i, /\bcondition\b/i, 'in this conversation'], RULE)
})

test('Go, failure — another session\'s message starts nothing', () => {
  assertTokens(launch().rule, [/\bsession/i, /\bagent/i, /\bchannel/i, /\bno [Ww]orkflow\b/, '/interlock:ship'], RULE)
})

test('Go, failure — a go that a run already used starts no second run', () => {
  assertTokens(launch().rule, [/not (?:yet )?been started/i], RULE)
})

test('Go, edge case — each other way a launch is reached is named as the person\'s or not', () => {
  const { rule } = launch()
  const theirs = lineWith(rule, ["These are the person's own too"], RULE)
  assertTokens(theirs, ['`claude -p`', /they scheduled/, 'question card', 'standing order', 'after a compaction', /not been started/], RULE)
  const others = lineWith(rule, ['These are not'], RULE)
  assertTokens(others, ['looks good', 'the command that starts it', 'a hook', 'a handoff file', 'an issue'], RULE)
  assertTokens(rule, ['answer whoever asked', 'one request starts one run'], RULE)
})

test('Ways, failure — a standing order does not reach past its first run, and the guard holds the same', () => {
  const line = lineWith(launch().rule, ['Each of these starts one run'], RULE)
  assertTokens(line, ['standing order', 'schedule fires again', 'new message', 'since the last launch', 'the launch guard refuses it', 'Start nothing', '/interlock:ship <change>'], RULE)

  // What the text says is what the guard does: one launch, then none before a new message.
  const at = minutes => new Date(Date.UTC(2026, 11, 27, 9, minutes)).toISOString()
  const asked = withPrompt(emptyRecord(), at(0))
  const launched = withLaunch(asked, { at: at(1) })
  assert.equal(decideLaunch(asked, Date.parse(at(1))).decision, 'allow')
  assert.equal(decideLaunch(launched, Date.parse(at(30))).decision, 'deny')
  assert.equal(decideLaunch(withPrompt(launched, at(31)), Date.parse(at(32))).decision, 'allow')
})

test('Same rule, happy path — the authorization sentence and the rule agree', () => {
  const { rule, sentence } = launch()
  assertTokens(rule, [/\bchannel/i], `${RULE}, before the sentence that authorizes the launch,`)
  assertTokens(sentence, [/\bperson/i, /\b(request|asked)/i], 'the sentence that authorizes the launch')
})

test('Same rule, failure — dispatch names no way around the ship skill', () => {
  const text = read('skills/dispatch/SKILL.md')
  assert.doesNotMatch(text, /call Workflow/i, 'skills/dispatch/SKILL.md names a Workflow call of its own')
  lineWith(text, ['| `/interlock:ship <change>`', 'own message'], 'skills/dispatch/SKILL.md')
})

test('Same rule, edge case — `--continue` in another session\'s message is not the person\'s', () => {
  const text = read('skills/spec/continuity.md')
  const head = text.slice(0, text.indexOf('\n## Ask'))
  lineWith(head, ['--continue', 'own message', /checkpoint/i], 'the head of skills/spec/continuity.md')
})

test('Guide, happy path — setup, switches and answers are there', () => {
  assertTokens(
    guide(),
    ['/remote-control', 'interlock doctor', 'Push when Claude decides', 'Push when actions required', '/interlock:ship', 'interlock checkpoint'],
    'the guide'
  )
  assertTokens(read('README.md'), ['docs/18-from-your-phone.md'], 'README.md')
})

test('Guide, failure — a fact nobody has shown is not stated as known', () => {
  const text = guide()
  assertTokens(text, ['documented', 'reported by users', 'not known', /cannot be told (?:apart )?from/i], 'the guide')
  lineWith(text, [/Duet/, /origin|mark/i, 'not known'], 'the guide')
})

test('Stops, happy path — each trap is named with what to do', () => {
  const text = guide()
  const action = /\b(keep|leave|send|commit|answer|run|type|ask|wait|start|check|use)\b/i
  for (const trap of [
    '--spawn worktree',
    /usage limit/i,
    /session open|open session/i,
    /second ship run/i,
    '/interlock:commit',
    '/interlock:settle',
    '--continue'
  ]) {
    lineWith(text, [trap, action], 'the guide')
  }
})

test('Stops, edge case — a change written in one worktree is looked for in another', () => {
  lineWith(guide(), ['--spawn worktree', /does not (find|hold|have|see)/i, /session that wrote/i], 'the guide')
})

test('Elsewhere, happy path — the guide says what a batch and a paused run leave on the phone', () => {
  const text = guide()
  lineWith(text, [/\bbatch\b/i, /no push/i], 'the guide')
  assertTokens(text, ['interlock checkpoint <change> --read'], 'the guide')
  lineWith(text, ['--continue', /paus/i, /question/i], 'the guide')
  for (const file of ['skills/spec/batch.md', 'skills/spec/continuity.md']) {
    assert.ok(!read(file).includes('PushNotification'), `${file} names the push tool`)
  }
})

/** The text under the `### ` heading that names `line`, to the next heading. */
function entry(line) {
  const text = read('docs/04-when-it-stops.md')
  const heading = new RegExp(`^### .*${line}.*$`, 'm').exec(text)
  assert.ok(heading, `docs/04-when-it-stops.md has no heading for ${line}`)
  const rest = text.slice(heading.index + heading[0].length)
  const end = rest.search(/^##/m)
  return end === -1 ? rest : rest.slice(0, end)
}

test('Lines, happy path — a person who searches for a line finds it', () => {
  entry('READING NOT PRINTED')
  assertTokens(entry('PUSH NOT SENT'), ['config_off', 'user_present', 'no_transport'], 'the PUSH NOT SENT entry')
  entry('NOT REVIEWED IN THIS RUN')
  const upgrading = read('docs/16-upgrading.md')
  const from = upgrading.indexOf('## A newer plugin on an older CLI')
  assert.ok(from !== -1, 'docs/16 lost the table of a newer plugin on an older CLI')
  const table = upgrading.slice(from, upgrading.indexOf('\n## ', from + 1))
  lineWith(table, [/^\|/, 'interlock checkpoint <change> --read', 'READING NOT PRINTED:'], 'the docs/16 table')
})

test('Lines, edge case — the entry for the retired push points at the new line', () => {
  assertTokens(entry('PUSH FAILED'), ['No longer raised', '(#push-not-sent)'], 'the PUSH FAILED entry')
})
