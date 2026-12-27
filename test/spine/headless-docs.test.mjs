// What the docs say about a headless run (spec: headless-run; design D16, D20,
// D21, D27, D28). Tokens, not sentences: a reword must not delete the pin.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const read = path => readFileSync(join(ROOT, path), 'utf8')
/** Every run of white space as one space, so a wrapped phrase still reads. */
const flat = path => read(path).replace(/\s+/g, ' ')

const INTENT_FLAG = /--intent(?![-\w])/

function assertHolds(path, tokens) {
  const text = flat(path)
  for (const token of tokens) {
    assert.ok(text.toLowerCase().includes(token.toLowerCase()), `${path} does not hold ${JSON.stringify(token)}`)
  }
  return text
}

test('docs/04 has a heading for the stop and for each new line', () => {
  const headings = read('docs/04-when-it-stops.md').split('\n').filter(line => /^#{2,6} /.test(line))
  for (const name of [
    'HEADLESS STOPPED BEFORE CODE',
    'OPEN DECISIONS',
    'SPEC SESSION NOT COUNTED',
    'SPEC SESSION PARTLY COUNTED',
    'HEADLESS RUN',
    'HIGH RISK ALLOWED',
    'ASK TOOL NOT DISALLOWED'
  ]) {
    assert.ok(headings.some(line => line.includes(name)), `docs/04 has no heading for ${name}`)
  }
})

test('docs/04 names the exit code of a stop, the MCP line and the lock', () => {
  const text = assertHolds('docs/04-when-it-stops.md', [
    'MCP IN REACH (claude, spec session)',
    '.claude/ship/headless.lock',
    'is no interlock-run, that run was killed',
    'on another machine or in another container',
    'are ticked as done, and nobody has built it'
  ])
  assert.match(text, /\bexit(s| code)?\s*`?3(?!\d)/i)
})

test('docs/05 says what a headless run accepts and what tests cannot show', () => {
  const text = assertHolds('docs/05-continuity.md', [
    'trusted input',
    '--allow-high-risk',
    'one headless run at a time',
    'can be loaded or run',
    '`lib/CLAUDE.local.md`',
    '`.git/`'
  ])
  assert.match(text, INTENT_FLAG)
  assert.match(text, /tests? cannot (show|tell|prove)/i)
})

test('docs/07 lists the intent file flag and the spec-session flag', () => {
  assertHolds('docs/07-cli-and-configuration.md', ['--intent-file', '--spec-session'])
})

test('the README and the changelog name --intent', () => {
  for (const path of ['README.md', 'CHANGELOG.md']) assert.match(flat(path), INTENT_FLAG, `${path} does not name --intent`)
})
