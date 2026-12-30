// `--proof` on the validation comment (spec: review/validation-comment): a posted
// proof manifest for the same head changes the sentence of `### Visual check owed`,
// and nothing else does.
//
// Written before the code (change settle-tester-proof, task 1.13; made green by 3.6).
// `renderValidation` takes the parsed manifest as `records.proof`.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

import { renderValidation } from '../../lib/settle-validation.mjs'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'interlock')

const HEAD = 'a1b2c3d4e5f6a7b8c9d0a1b2c3d4e5f6a7b8c9d0'
const OTHER = 'ffeeddccbbaa99887766ffeeddccbbaa99887766'
const CHANGED = ['src/components/Button.tsx']
const ADDRESS = 'https://gitlab.example.com/group/app/-/merge_requests/48#note_901'
const OWED = 'No screen was looked at and no image is attached to this comment.'

const PLAN = { steps: [], skipped: [], hasProfile: true }
const VERIFY = { head: HEAD, halt: false, haltingKinds: ['unit'], unit: null }

function manifest({ comment = {}, ...over } = {}) {
  return {
    schema: 'interlock.proof/1',
    platform: 'gitlab',
    pr: { url: 'https://gitlab.example.com/group/app/-/merge_requests/48', number: 48 },
    head: HEAD,
    tcs: [1, 2, 3].map(n => ({ id: `TC${n}`, title: `Case ${n}`, state: 'captured' })),
    comment: {
      embedded: 7,
      attached: { images: 7, files: 0 },
      url: ADDRESS,
      id: 901,
      bodyMatches: true,
      ...comment
    },
    ...over
  }
}

const render = (proof, changed = CHANGED) =>
  renderValidation({ head: HEAD, plan: PLAN, results: [], verify: VERIFY, exec: null, changed, ...(proof ? { proof } : {}) }).text

/** The `### Visual check owed` section, or null. */
function visual(text) {
  const at = text.indexOf('### Visual check owed\n')
  if (at === -1) return null
  return text.slice(at).split(/\n(?=### |CUT: )/)[0].trimEnd()
}

/** The section a run without `--proof` prints, after showing that a matching posted manifest changes it. */
function todays() {
  const today = visual(render(null))
  assert.ok(today.includes(OWED), today)
  assert.notEqual(visual(render(manifest())), today, 'a posted proof for the same head changes the section')
  return today
}

test('validation proof: a posted proof for the same head says what its comment attached and links it', () => {
  const text = render(manifest())
  const section = visual(text)
  assert.match(section, /\b7 images\b/)
  assert.match(section, /\b3 test cases\b/)
  assert.ok(section.includes(`](${ADDRESS})`) || section.includes(`<${ADDRESS}>`), `the address is a link: ${section}`)
  assert.match(section, /looked at/i)
  assert.match(section, /person has not/i)
  assert.doesNotMatch(section, /no screen was looked at/i)
  assert.ok(section.includes('`src/components/Button.tsx`'), 'the paths stay listed')
  assert.ok(!text.includes('!['), 'the validation comment attaches nothing itself')
})

test('validation proof: a proof for another head, or one that was not posted, leaves the sentence as it was', () => {
  const today = todays()
  const cases = {
    'another head': manifest({ head: OTHER }),
    'no posted comment': { ...manifest(), comment: null },
    'no recorded address': manifest({ comment: { url: undefined, id: undefined, bodyMatches: undefined } }),
    'a posted body that differs': manifest({ comment: { bodyMatches: false } })
  }
  for (const [label, proof] of Object.entries(cases)) {
    assert.equal(visual(render(proof)), today, label)
  }
})

test('validation proof: a GitHub proof, whose comment holds no image, leaves the sentence as it was', () => {
  const today = todays()
  const github = manifest({
    platform: 'github',
    pr: { url: 'https://github.com/o/r/pull/48', number: 48 },
    artefacts: [1, 2, 3].map(n => ({ id: `a${n}`, path: `shot${n}.png`, class: 'image' })),
    comment: { embedded: 0, attached: { images: 0, files: 0 }, url: 'https://github.com/o/r/pull/48#issuecomment-1' }
  })
  assert.equal(visual(render(github)), today)
})

test('validation proof: a proof file that cannot be read is refused with nothing on standard output', t => {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-validation-proof-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = (name, body) => {
    writeFileSync(join(dir, name), typeof body === 'string' ? body : JSON.stringify(body))
    return name
  }
  const base = [
    'settle', 'validation', '--head', HEAD,
    '--plan', file('plan.json', PLAN),
    '--results', file('results.json', []),
    '--verify', file('verify.json', VERIFY),
    '--changed', CHANGED[0]
  ]
  const run = proof => spawnSync(process.execPath, [BIN, ...base, '--proof', proof], { cwd: dir, encoding: 'utf8' })

  const good = run(file('proof.json', manifest()))
  assert.equal(good.status, 0, good.stderr)
  assert.match(visual(good.stdout), /\b7 images\b/)

  const bad = run(file('broken.json', '{ not json'))
  assert.equal(bad.status, 1)
  assert.equal(bad.stdout, '')
  assert.match(bad.stderr, /--proof\b.*broken\.json/)
})

test('validation proof (guard): a posted proof adds no section when no changed path is UI-testable', () => {
  assert.equal(visual(render(manifest(), ['docs/readme.md', 'lib/a.mjs'])), null)
})

test('validation proof: images of no test case are counted alone', () => {
  const section = visual(render(manifest({ tcs: [] })))
  assert.match(section, /\b7 images are in \[the proof comment\]/)
  assert.doesNotMatch(section, /test case/)
})

test('validation proof: an address that is not on the pull request is not linked', () => {
  const section = visual(render(manifest({ comment: { url: 'https://evil.example/#note_1' } })))
  assert.match(section, /\b7 images\b.*the proof comment, whose recorded address is not on this pull request/)
  assert.doesNotMatch(section, /evil/)
})
