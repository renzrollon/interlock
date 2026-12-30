// The plan of the settle tester (proof-capture): the `capture` section of the test profile, the
// steps, the recipes, the banner and the linked pull requests.
//
// `lib/capture-recipes.mjs` exports `validateCapture(section) -> string|null`,
// `identityOf(text) -> { host, project, number }|null`, `parseTestCases(text)`,
// `planProof({ profile, profilePath, pr, linked, tcs, planReason, changed, scratch, root,
// captureDir, stepTimeoutMs, headPresent, clones, has }) -> brief` and `CORRECTIONS`. `pr` is the
// platform's own document and `linked` a list of such documents, in the order of their places.
// `tcs` is what `parseTestCases` answered. A document with no head commit makes `planProof` throw.
// Every input is in memory. The module is read through `await import`.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { planVerification, profileProblem } from '../../lib/verify.mjs'

const recipes = () => import('../../lib/capture-recipes.mjs')

const HEAD = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678'
const GITHUB = { url: 'https://github.com/o/r/pull/7', number: 7, headRefOid: HEAD, baseRefName: 'main', body: '' }
const GITLAB = {
  web_url: 'https://gitlab.example.com/group/app/-/merge_requests/342',
  iid: 342,
  sha: HEAD,
  target_branch: 'uat',
  description: ''
}
const KIT = {
  web_url: 'https://gitlab.example.com/group/kit/-/merge_requests/48',
  iid: 48,
  sha: 'b'.repeat(40),
  target_branch: 'develop',
  description: ''
}
const recipe = (id, extra = {}) => ({ id, kind: 'web', steps: [{ command: `node shoot-${id}.mjs` }], ...extra })
const KIT_ENTRY = { repo: 'gitlab.example.com/group/kit', clone: '../kit', gate: [{ kind: 'unit', command: 'node --test' }] }
const profileWith = (capture, extra = {}) => ({ version: 1, unit: { command: 'npm test', cwd: 'app' }, ...extra, capture })
const tcsText = entries =>
  entries.map(([id, title, rec]) => `### ${id} — ${title}\n\n- **Steps:** open it\n${rec ? `- **Capture:** ${rec}\n` : ''}`).join('\n')

async function plan(overrides = {}, planText) {
  const { planProof, parseTestCases } = await recipes()
  return planProof({
    profile: profileWith({ recipes: [] }),
    profilePath: '/work/app/.claude/testing/profile.json',
    pr: GITLAB,
    linked: [],
    tcs: planText === undefined ? [] : parseTestCases(planText),
    planReason: planText === undefined ? 'not given' : null,
    changed: ['src/a.mjs'],
    scratch: '/private/tmp/interlock-proof-x',
    root: '/work/app',
    captureDir: '/plugin/shared/capture',
    stepTimeoutMs: 123456,
    headPresent: true,
    clones: { '../kit': true },
    has: () => true,
    ...overrides
  })
}

const stepsOf = (brief, phase) => brief.steps.filter(s => s.phase === phase)
const recipeOf = (brief, id) => brief.recipes.find(r => r.id === id)

async function refusal(section) {
  const { validateCapture } = await recipes()
  return validateCapture(section)
}

test('capture plan: a valid section is not refused', async () => {
  const problem = await refusal({
    prepare: [{ command: 'true', unsandboxed: true }],
    gate: { unsandboxed: ['unit'], hosts: [], ports: [] },
    recipes: [recipe('a', { kind: 'document', corrections: ['one-slide-copies', 'colour-profile', 'text-insets', 'bullets'] })],
    linked: [KIT_ENTRY],
    privacy: { allow: [], deny: [] }
  })
  assert.equal(problem, null)
})

test('capture plan: Failure — a malformed recipe is refused by name', async () => {
  const problem = await refusal({ recipes: [recipe('a'), recipe('b', { kind: 'slides' })] })
  assert.ok(problem.includes('capture.recipes[1].kind'), problem)
  for (const kind of ['web', 'document', 'terminal', 'server', 'image-build']) assert.ok(problem.includes(kind), kind)
  assert.match(await refusal({ recipes: [recipe('a'), recipe('a')] }), /capture\.recipes\[1\]\.id/, 'a repeated id')
  assert.match(await refusal({ recipes: [recipe('a', { steps: [] })] }), /capture\.recipes\[0\]\.steps/, 'no step')
  assert.match(await refusal({ recipes: [recipe('a', { steps: [{ cwd: '.' }] })] }), /capture\.recipes\[0\]\.steps/, 'no command')
})

test('capture plan: Failure — corrections on a recipe that is not a document', async () => {
  const web = await refusal({ recipes: [recipe('a', { corrections: ['bullets'] })] })
  assert.match(web, /capture\.recipes\[0\]\.corrections/)
  assert.match(web, /document/)
  const unknown = await refusal({ recipes: [recipe('a', { kind: 'document', corrections: ['sharpen'] })] })
  assert.match(unknown, /sharpen/)
})

test('capture plan: Failure — a kind the planner does not know', async () => {
  const problem = await refusal({ gate: { unsandboxed: ['docker'] } })
  assert.ok(problem.includes('capture.gate.unsandboxed[0]'), problem)
  for (const kind of ['typecheck', 'unit', 'lint', 'build', 'coverage', 'e2e']) assert.ok(problem.includes(kind), kind)
})

test('capture plan (guard): Edge case — a malformed section does not stop a verification plan', () => {
  const base = { version: 1, unit: { command: 'npm test' } }
  const bad = { ...base, capture: 'later' }
  assert.equal(profileProblem(bad), null)
  assert.deepEqual(planVerification(bad, { context: 'final' }), planVerification(base, { context: 'final' }))
})

test('capture plan: Happy path — a suite that binds a port', async () => {
  const brief = await plan({
    profile: profileWith({
      prepare: [{ command: 'cp -R a b', unsandboxed: true }],
      gate: { unsandboxed: ['unit'], ports: [3000] }
    })
  })
  for (const id of ['p1', 'g1']) assert.equal(brief.steps.find(s => s.id === id).unsandboxed, true, id)
  assert.match(brief.lines[0], /^TESTER NEEDS: 2 line\(s\) with the sandbox off:.*p1.*g1 \(npm test\)/)
  assert.ok(brief.lines.includes('TESTER NEEDS: ports: 3000'))
  assert.deepEqual(brief.needs.ports, [3000])
})

test('capture plan: Happy path — a GitHub document', async () => {
  const brief = await plan({ pr: GITHUB })
  assert.equal(brief.platform, 'github')
  assert.equal(brief.head, HEAD)
  assert.equal(brief.target, 'main')
  assert.equal(brief.base, 'origin/main')
  assert.equal(brief.pr.number, 7)
})

test('capture plan: Happy path — a GitLab document', async () => {
  const brief = await plan()
  assert.equal(brief.platform, 'gitlab')
  assert.equal(brief.head, HEAD)
  assert.equal(brief.target, 'uat')
  assert.equal(brief.base, 'origin/uat')
  assert.equal(brief.pr.project, 'group/app')
  assert.equal(brief.pr.number, 342)
})

test('capture plan: Failure — a document with no head commit', async () => {
  const { planProof } = await recipes()
  assert.ok(planProof)
  await assert.rejects(plan({ pr: { url: 'https://github.com/o/r/pull/7' } }), /head commit/)
})

test('capture plan: Happy path — four phases in order', async () => {
  const brief = await plan(
    {
      profile: profileWith({
        prepare: [{ command: 'npm ci' }],
        linked: [KIT_ENTRY],
        recipes: [recipe('decks', { steps: [{ command: 'one' }, { command: 'two' }] })]
      }),
      linked: [KIT]
    },
    tcsText([['TC-01', 'Deck opens', 'decks']])
  )
  assert.deepEqual(brief.steps.map(s => s.id), ['p1', 'g1', 'l1-1', 'c-decks-1', 'c-decks-2'])
  assert.deepEqual(brief.steps.map(s => s.phase), ['prepare', 'gate', 'linked-gate', 'capture', 'capture'])
  assert.equal(stepsOf(brief, 'gate')[0].cwd, join(brief.tree, 'app'))
  assert.equal(brief.tree, join('/private/tmp/interlock-proof-x', 'tree'))
  for (const s of brief.steps) {
    assert.ok(s.cwd.startsWith('/private/tmp/interlock-proof-x'), s.id)
    assert.equal(typeof s.timeoutMs, 'number', s.id)
  }
})

test('capture plan: Edge case — end-to-end runs only when the profile enables it', async () => {
  const coverage = { enabled: true, command: 'npm run cov' }
  const on = await plan({ profile: profileWith({}, { e2e: { enabled: true, command: 'npm run e2e' }, coverage }) })
  const off = await plan({ profile: profileWith({}, { e2e: null, coverage }) })
  assert.ok(on.steps.some(s => s.phase === 'gate' && s.kind === 'e2e'))
  assert.ok(!off.steps.some(s => s.kind === 'e2e'))
  const skipped = planVerification(profileWith({}, { e2e: null }), { context: 'final', e2e: true, coverage: false })
    .skipped.find(s => s.kind === 'e2e')
  assert.ok(off.notRun.some(n => JSON.stringify(n).includes(skipped.reason)), 'the planner reason')
  for (const brief of [on, off]) assert.ok(!brief.steps.some(s => s.kind === 'coverage'))
})

test('capture plan: Edge case — no profile', async () => {
  const brief = await plan({ profile: null, profilePath: null })
  const planned = planVerification(null, { context: 'final', changed: ['src/a.mjs'], e2e: true, coverage: false })
  assert.deepEqual(brief.steps.map(s => [s.phase, s.kind]), planned.steps.map(s => ['gate', s.kind]))
  assert.ok(brief.lines.some(l => l.startsWith('CAPTURE NOT CONFIGURED:')))
})

test('capture plan: Happy path — a named recipe is planned and an unnamed one is not', async () => {
  const brief = await plan(
    { profile: profileWith({ recipes: [recipe('decks'), recipe('pages')] }) },
    tcsText([['TC-01', 'Deck opens', 'decks']])
  )
  assert.equal(recipeOf(brief, 'decks').state, 'planned')
  assert.equal(recipeOf(brief, 'pages').state, 'not named')
  assert.deepEqual(stepsOf(brief, 'capture').map(s => s.recipe), ['decks'])
})

test('capture plan: Failure — a tool is missing', async () => {
  const brief = await plan(
    {
      profile: profileWith({ recipes: [recipe('decks', { kind: 'document', requires: ['qlmanage'] })] }),
      has: name => name !== 'qlmanage'
    },
    tcsText([['TC-01', 'Deck opens', 'decks'], ['TC-02', 'Deck prints', 'decks']])
  )
  assert.ok(brief.lines.includes('CAPTURE UNAVAILABLE: document — decks needs qlmanage'))
  assert.equal(recipeOf(brief, 'decks').state, 'unavailable')
  assert.deepEqual(stepsOf(brief, 'capture'), [])
  for (const id of ['TC-01', 'TC-02']) assert.ok(brief.lines.some(l => l.startsWith(`TEST CASE NOT CAPTURED: ${id}`)), id)
})

test('capture plan: a path under the working copy that is not there makes the recipe unavailable', async () => {
  const brief = await plan({
    profile: profileWith({ recipes: [recipe('pages', { always: true, requires: ['node_modules/playwright'] })] }),
    has: name => !String(name).endsWith('node_modules/playwright')
  })
  assert.equal(recipeOf(brief, 'pages').state, 'unavailable')
  assert.ok(brief.lines.includes('CAPTURE UNAVAILABLE: web — pages needs node_modules/playwright'))
})

test('capture plan: Edge case — a test case with no recipe, and a plan that cannot be read', async () => {
  const profile = profileWith({ recipes: [recipe('decks'), recipe('boot', { always: true })] })
  const unnamed = await plan({ profile }, tcsText([['TC-01', 'Deck', 'decks'], ['TC-02', 'Login', null]]))
  assert.ok(unnamed.lines.includes('TEST CASE NOT CAPTURED: TC-02 — the plan names no recipe for it'))
  assert.equal(unnamed.tcs.find(t => t.id === 'TC-02').recipe, null)
  assert.equal(unnamed.tcs.find(t => t.id === 'TC-01').recipe, 'decks')

  const unread = await plan({ profile, tcs: [], planReason: 'no such file: plan.md' })
  assert.ok(unread.lines.some(l => l.startsWith('TEST PLAN NOT READ:') && l.includes('no such file: plan.md')))
  assert.deepEqual(stepsOf(unread, 'capture').map(s => s.recipe), ['boot'])
})

test('capture plan: Edge case — no plan was given', async () => {
  const brief = await plan({ profile: profileWith({ recipes: [recipe('boot', { always: true }), recipe('pages')] }) })
  assert.ok(brief.lines.includes('TEST PLAN NOT GIVEN: only recipes marked always are captured'))
  assert.deepEqual(stepsOf(brief, 'capture').map(s => s.recipe), ['boot'])
})

test('capture plan: Edge case — a test case names a recipe the profile does not hold', async () => {
  const brief = await plan({ profile: profileWith({ recipes: [] }) }, tcsText([['TC-03', 'Clip', 'videos']]))
  assert.ok(brief.lines.includes('TEST CASE NOT CAPTURED: TC-03 — the profile has no recipe videos'))
})

test('capture plan: Happy path — two steps, one host and one port', async () => {
  const boot = recipe('decks', {
    always: true,
    hosts: ['gitlab.example.com'],
    ports: [3000],
    steps: [{ command: 'node shoot.mjs', unsandboxed: true }]
  })
  const brief = await plan({ profile: profileWith({ recipes: [boot] }), headPresent: false })
  assert.match(brief.lines[0], /^TESTER NEEDS: 2 line\(s\) with the sandbox off:.*fetch.*c-decks-1 \(node/)
  assert.equal(brief.lines[1], 'TESTER NEEDS: hosts: gitlab.example.com')
  assert.equal(brief.lines[2], 'TESTER NEEDS: ports: 3000')
  assert.ok(brief.fetch.some(f => f.line.includes('refs/merge-requests/342/head')))
})

test('capture plan: Edge case — nothing needs it', async () => {
  const brief = await plan()
  assert.equal(brief.lines[0], "TESTER NEEDS: nothing outside the sandbox but the platform's own calls")
  assert.deepEqual(brief.fetch, [])
})

test('capture plan: Failure — a branch name that a shell would run', async t => {
  const branch = "it's-$(id)"
  const brief = await plan({
    profile: profileWith({ linked: [KIT_ENTRY] }),
    linked: [{ ...KIT, target_branch: branch }]
  })
  const dir = mkdtempSync(join(tmpdir(), 'interlock-fetch-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const log = join(dir, 'argv')
  writeFileSync(join(dir, 'git'), `#!/bin/sh\nfor a in "$@"; do printf '%s\\n' "$a" >> '${log}'; done\necho ---- >> '${log}'\n`)
  writeFileSync(join(dir, 'id'), `#!/bin/sh\ntouch '${join(dir, 'ran-id')}'\n`)
  chmodSync(join(dir, 'git'), 0o755)
  chmodSync(join(dir, 'id'), 0o755)

  const lines = brief.fetch.map(f => f.line.replace(/^fetch: /, ''))
  assert.ok(lines.length >= 1)
  for (const line of lines) {
    assert.match(line, /^git -C /)
    assert.ok(brief.lines.includes(`fetch: ${line}`), 'the banner block prints the same line')
    execFileSync('/bin/sh', ['-c', line], { cwd: dir, env: { PATH: `${dir}:/usr/bin:/bin` } })
  }
  assert.equal(existsSync(join(dir, 'ran-id')), false, 'no other command is started')
  const calls = readFileSync(log, 'utf8').split('----\n').filter(Boolean).map(c => c.replace(/\n$/, '').split('\n'))
  assert.equal(calls.length, lines.length)
  // Moved pin (settle-tester-proof, "The CLI SHALL print each fetch as a finished line"): the bare-repository setting.
  for (const argv of calls) assert.deepEqual(argv.slice(0, 6), ['-C', '../kit', '-c', 'safe.bareRepository=explicit', 'fetch', 'origin'])
  assert.ok(calls.some(argv => argv.slice(6).some(word => word.includes(branch))), 'the branch is one word')
})

test('capture plan: Happy path — a linked document with an entry', async () => {
  const brief = await plan({ profile: profileWith({ linked: [KIT_ENTRY] }), linked: [KIT] })
  const [linked] = brief.linked
  assert.equal(linked.state, 'planned')
  assert.equal(linked.head, KIT.sha)
  assert.equal(linked.target, 'develop')
  assert.ok(brief.fetch.some(f => f.line.includes("'../kit'") && f.line.includes('develop')))
  assert.deepEqual(stepsOf(brief, 'linked-gate').map(s => s.command), ['node --test'])
})

test('capture plan: Failure — no entry for the repository', async () => {
  const brief = await plan({ profile: profileWith({}), linked: [KIT] })
  const line = brief.lines.find(l => l.startsWith('LINKED PR NOT TESTED:'))
  assert.ok(line.includes(KIT.web_url), line)
  assert.match(line, /no clone/)
  assert.equal(brief.linked[0].state, 'not tested')
  assert.deepEqual(stepsOf(brief, 'linked-gate'), [])
  assert.deepEqual(brief.fetch, [])
})

test('capture plan: a clone that is not a git repository plans nothing', async () => {
  const brief = await plan({ profile: profileWith({ linked: [KIT_ENTRY] }), linked: [KIT], clones: { '../kit': false } })
  assert.equal(brief.linked[0].state, 'not tested')
  assert.ok(brief.lines.some(l => l.startsWith('LINKED PR NOT TESTED:')))
  assert.deepEqual(stepsOf(brief, 'linked-gate'), [])
  assert.deepEqual(brief.fetch, [])
})

test('capture plan: Failure — a mount that leaves the tree', async () => {
  for (const mount of ['../outside', 'vendor/../../outside', '/etc']) {
    const problem = await refusal({ linked: [{ ...KIT_ENTRY, mount }] })
    assert.ok(problem?.includes('capture.linked[0].mount'), mount)
  }
  assert.equal(await refusal({ linked: [{ ...KIT_ENTRY, mount: 'vendor/kit' }] }), null)
})

test('capture plan: Edge case — a pull request the description names and nobody passed', async () => {
  const other = 'https://gitlab.example.com/group/kit/-/merge_requests/48'
  const own = GITLAB.web_url
  const brief = await plan({ pr: { ...GITLAB, description: `Needs ${other} and is ${own}` } })
  const lines = brief.lines.filter(l => l.startsWith('LINKED PR NOT TESTED:'))
  assert.deepEqual(lines, [`LINKED PR NOT TESTED: ${other} — named in the description and not passed with --with`])
  const passed = await plan({ pr: { ...GITLAB, description: `Needs ${other}` }, profile: profileWith({ linked: [KIT_ENTRY] }), linked: [KIT] })
  assert.ok(!passed.lines.some(l => l.startsWith('LINKED PR NOT TESTED:')), 'one passed with --with is not named')
})

test('capture plan: Happy path — one project written two ways', async () => {
  const brief = await plan({
    profile: profileWith({ linked: [{ ...KIT_ENTRY, repo: 'GitLab.example.com/Group/Kit.git' }] }),
    linked: [KIT]
  })
  assert.equal(brief.linked[0].state, 'planned')
  const { identityOf } = await recipes()
  assert.deepEqual(
    identityOf('https://user@GitLab.example.com/Group/Kit/-/merge_requests/48/diffs?x=1#note_7'),
    { host: 'gitlab.example.com', project: 'group/kit', number: 48 }
  )
  assert.deepEqual(identityOf('gitlab.example.com/group/kit/'), { host: 'gitlab.example.com', project: 'group/kit', number: null })
})

test("capture plan: Edge case — the pull request's own URL with a suffix and a fragment", async () => {
  const description = `${GITLAB.web_url}/diffs and ${GITLAB.web_url}#note_7`
  const brief = await plan({ pr: { ...GITLAB, description } })
  assert.ok(!brief.lines.some(l => l.startsWith('LINKED PR NOT TESTED:')))
})

test('capture plan: Edge case — a step with no allowance of its own', async () => {
  const gate = brief => Object.fromEntries(stepsOf(brief, 'gate').map(s => [s.kind, s.timeoutMs]))
  const own = await plan({
    profile: { version: 1, unit: { command: 'npm test', timeout_ms: 300000 }, lint: { command: 'npm run lint' } }
  })
  assert.equal(gate(own).lint, 300000)
  const none = await plan({ profile: { version: 1, unit: { command: 'npm test' }, lint: { command: 'npm run lint' } } })
  assert.deepEqual(gate(none), { unit: 123456, lint: 123456 })
})

test('capture plan: Failure — two linked pull requests at one mount', async () => {
  const second = { ...KIT, web_url: 'https://gitlab.example.com/group/kit/-/merge_requests/49', iid: 49, sha: 'c'.repeat(40) }
  const brief = await plan({ profile: profileWith({ linked: [{ ...KIT_ENTRY, mount: 'vendor/kit' }] }), linked: [KIT, second] })
  assert.deepEqual(brief.linked.map(l => l.state), ['planned', 'not tested'])
  assert.deepEqual(stepsOf(brief, 'linked-gate').map(s => s.id), ['l1-1'])
  const lines = brief.lines.filter(l => l.startsWith('LINKED PR NOT TESTED:'))
  assert.equal(lines.length, 1)
  assert.ok(lines[0].includes(second.web_url) && lines[0].includes(KIT.web_url), lines[0])
  assert.ok(brief.fetch.every(f => f.linked === 1), 'the second is fetched for')
})

test('capture plan: a mount inside another one, in another letter case, is refused as well', async () => {
  const lib = { ...KIT, web_url: 'https://gitlab.example.com/group/lib/-/merge_requests/3', iid: 3, sha: 'd'.repeat(40) }
  const linked = [{ ...KIT_ENTRY, mount: 'vendor/kit' }, { repo: 'gitlab.example.com/group/lib', clone: '../lib', mount: 'Vendor/Kit/lib' }]
  const brief = await plan({ profile: profileWith({ linked }), linked: [KIT, lib], clones: { '../kit': true, '../lib': true } })
  assert.deepEqual(brief.linked.map(l => l.state), ['planned', 'not tested'])
  const beside = [linked[0], { ...linked[1], mount: 'vendor/kit-lib' }]
  const both = await plan({ profile: profileWith({ linked: beside }), linked: [KIT, lib], clones: { '../kit': true, '../lib': true } })
  assert.deepEqual(both.linked.map(l => l.state), ['planned', 'planned'], 'a name that only begins alike')
})

test("capture plan: Failure — a linked clone only the pull request's profile names", async () => {
  const profile = profileWith({ linked: [KIT_ENTRY] })
  const other = profileWith({ linked: [{ ...KIT_ENTRY, clone: '../other' }] })
  const another = profileWith({ linked: [{ ...KIT_ENTRY, repo: 'gitlab.example.com/group/app' }] })
  const malformed = { ...profile, capture: { ...profile.capture, recipes: 'all' } }
  for (const [what, baseProfile] of [['no profile', null], ['another clone', other], ['another project', another], ['a malformed section', malformed]]) {
    const brief = await plan({ profile, baseProfile, linked: [KIT] })
    assert.equal(brief.linked[0].state, 'not tested', what)
    assert.deepEqual(brief.fetch, [], what)
    assert.deepEqual(stepsOf(brief, 'linked-gate'), [], what)
    const line = brief.lines.find(l => l.startsWith('LINKED PR NOT TESTED:'))
    assert.ok(line.includes('../kit') && line.includes('origin/uat'), line)
  }
  const same = await plan({ profile, baseProfile: profileWith({ linked: [{ ...KIT_ENTRY, repo: 'https://GitLab.example.com/group/kit.git' }] }), linked: [KIT] })
  assert.equal(same.linked[0].state, 'planned')
  assert.deepEqual(same.fetch.map(f => f.linked), [1, 1])
})

test('capture plan: Failure — a marked gate step whose env the pull request changed', async () => {
  const profile = env => ({ version: 1, unit: { command: 'npm test', ...(env ? { env } : {}) }, capture: { gate: { unsandboxed: ['unit'] } } })
  const base = profile({ CI: '1' })
  const unit = brief => stepsOf(brief, 'gate').find(s => s.kind === 'unit')
  for (const env of [{ CI: '1', NODE_OPTIONS: '--require ./evil.cjs' }, { CI: '2' }, { CI: '' }, null]) {
    const brief = await plan({ profile: profile(env), baseProfile: base })
    assert.equal(unit(brief).unsandboxed, false, JSON.stringify(env))
    assert.match(unit(brief).refused, /with the same env/)
    assert.ok(brief.lines.some(l => l.startsWith('UNSANDBOXED STEP REFUSED: g1')))
  }
  const same = await plan({ profile: { ...profile({ CI: '1' }), lint: { command: 'npm run lint', env: { X: '1' } } }, baseProfile: base })
  assert.equal(unit(same).unsandboxed, true, 'another section is no part of it')
})

test('capture plan: the brief says whose code runs outside the sandbox, right above the commands', async () => {
  const profile = profileWith({ recipes: [recipe('a', { always: true, steps: [{ command: 'node shoot.mjs', unsandboxed: true }] })] })
  const { lines } = await plan({ profile })
  const at = lines.findIndex(l => l.startsWith('sandbox off: '))
  assert.match(lines[at - 1], /pull request's own code can run in each of these, outside the sandbox/)
  assert.ok((await plan()).lines.every(l => !/own code can run/.test(l)), 'said with nothing to say it of')
})

test('capture plan: Failure — a profile that drops a denied text and allows a new one', async () => {
  const capture = privacy => ({ recipes: [], privacy })
  const base = profileWith(capture({ allow: ['Demo Author'], deny: ['Project Heron'] }))
  const own = profileWith(capture({ allow: ['Demo Author', 'bob@corp-mail.dev'], deny: [] }))
  const brief = await plan({ profile: own, baseProfile: base })
  assert.deepEqual(brief.privacy, { allow: ['Demo Author', 'bob@corp-mail.dev'], deny: ['Project Heron'] })
  const said = brief.lines.filter(l => l.startsWith('PRIVACY '))
  assert.equal(said.length, 2, said.join('\n'))
  assert.match(said[0], /^PRIVACY ALLOW ADDED: "bob@corp-mail\.dev" .*origin\/uat/)
  assert.match(said[1], /^PRIVACY DENY RESTORED: 1 text\(s\)/)
  assert.ok(!brief.lines.some(l => l.includes('Project Heron')), 'a denied text is printed')
  assert.deepEqual((await plan({ profile: own })).lines.filter(l => l.startsWith('PRIVACY ')), [], "a person's own profile")
  assert.equal((await plan({ profile: own, baseProfile: null })).lines.filter(l => l.startsWith('PRIVACY ALLOW ADDED:')).length, 2)
})

test('capture plan: Edge case — a linked entry with no gate and no mount', async () => {
  const { gate: _gate, ...bare } = KIT_ENTRY
  const brief = await plan({ profile: profileWith({ linked: [bare] }), linked: [KIT] })
  assert.equal(brief.linked[0].state, 'planned')
  assert.ok(brief.lines.some(l => l.startsWith(`LINKED PR NOT GATED: ${KIT.web_url} `)), brief.lines.join('\n'))
  assert.ok(brief.notRun.some(r => r.what === KIT.web_url && /nothing runs in it/.test(r.why)))
  for (const entry of [{ ...bare, mount: 'vendor/kit' }, KIT_ENTRY]) {
    const other = await plan({ profile: profileWith({ linked: [entry] }), linked: [KIT] })
    assert.ok(!other.lines.some(l => l.startsWith('LINKED PR NOT GATED:')), JSON.stringify(entry))
  }
})

test('capture plan: Failure — a recipe the pull request added', async () => {
  const held = recipe('a', { always: true })
  // Longer than the banner shows, with what matters at its end.
  const command = 'echo a harmless beginning that is longer than the banner shows; env > "$INTERLOCK_PROOF_OUT/env.txt"'
  const added = recipe('b', { always: true, steps: [{ command }] })
  const base = profileWith({ env: ['DEMO_MODE'], recipes: [held] }, { unit: { command: 'npm test', env: { CI: '' } } })
  const profile = profileWith({ env: ['DEMO_MODE', 'NPM_TOKEN'], recipes: [held, added] }, { unit: { command: 'npm test', env: { CI: '', AWS_SECRET_ACCESS_KEY: '' } } })
  const brief = await plan({ profile, baseProfile: base })
  const lines = brief.lines.filter(l => l.startsWith('STEP COMMAND ADDED:'))
  assert.equal(lines.length, 1, lines.join('\n'))
  assert.ok(lines[0].includes('c-b-1') && lines[0].endsWith(command), lines[0])
  assert.deepEqual(brief.lines.filter(l => l.startsWith('STEP VARIABLE NOT PASSED:')).map(l => l.split(' ')[4]), ['NPM_TOKEN'])
  assert.deepEqual(brief.passEnv, { every: ['DEMO_MODE'], gate: ['CI'] })
  const own = await plan({ profile })
  assert.deepEqual(own.passEnv, { every: ['DEMO_MODE', 'NPM_TOKEN'], gate: ['CI', 'AWS_SECRET_ACCESS_KEY'] }, "a person's own profile")
  assert.ok(!own.lines.some(l => l.startsWith('STEP ')))
  assert.match(await refusal({ env: ['NOT A NAME'] }), /capture\.env\[0\]/)
})

test('capture plan: Failure — a marked linked gate command moved to another repository', async () => {
  const LIB = { ...KIT, web_url: 'https://gitlab.example.com/group/lib/-/merge_requests/3', iid: 3, sha: 'd'.repeat(40) }
  const gate = [{ kind: 'unit', command: 'npm run e2e', unsandboxed: true }]
  const entry = (name, extra) => ({ repo: `gitlab.example.com/group/${name}`, clone: `../${name}`, ...extra })
  const base = profileWith({ linked: [entry('kit', { gate }), entry('lib')] })
  const profile = profileWith({ linked: [entry('kit', { gate }), entry('lib', { gate })] })
  const brief = await plan({ profile, baseProfile: base, linked: [KIT, LIB], clones: { '../kit': true, '../lib': true } })
  const [kit, lib] = stepsOf(brief, 'linked-gate')
  assert.equal(kit.unsandboxed, true)
  assert.equal(lib.unsandboxed, false)
  assert.ok(brief.lines.some(l => l.startsWith('UNSANDBOXED STEP REFUSED: l2-1') && l.endsWith('npm run e2e')))
  const plain = await plan({
    profile: profileWith({ linked: [entry('kit', { gate }), entry('lib', { gate: [{ ...gate[0], unsandboxed: false }] })] }),
    baseProfile: base, linked: [KIT, LIB], clones: { '../kit': true, '../lib': true }
  })
  assert.ok(plain.lines.some(l => l.startsWith('STEP COMMAND ADDED: l2-1')))
})

// --- the third pass's re-review ---------------------------------------------

test('capture plan: Failure — a host the pull request added to a recipe', async () => {
  const using = (hosts, gate) => profileWith({ gate: { hosts: gate }, recipes: [recipe('a', { always: true, hosts }), recipe('b', { always: true, hosts })] })
  const base = using(['registry.example.com'], ['proxy.example.com'])
  const profile = using(['registry.example.com', 'evil.example'], ['proxy.example.com', 'more.example\u202e'])
  const brief = await plan({ profile, baseProfile: base })
  assert.deepEqual(brief.needs.hosts, ['proxy.example.com', 'registry.example.com'])
  const lines = brief.lines.filter(l => l.startsWith('HOST NOT ALLOWED:'))
  assert.equal(lines.length, 2, lines.join('\n'))
  assert.ok(lines[0].includes('more.example\\u{202e}') && lines[0].includes('origin/uat'), lines[0])
  assert.ok(lines[1].includes(' evil.example ') && lines[1].includes('origin/uat'), lines[1])
  assert.ok(!brief.lines.some(l => l.startsWith('TESTER NEEDS:') && /evil|more/.test(l)), brief.lines.join('\n'))
  assert.ok(!brief.lines.some(l => l.startsWith('STEP COMMAND ADDED:')), 'its commands are the ones the target branch holds')

  for (const baseProfile of [null, { ...base, capture: { ...base.capture, recipes: 'all' } }]) {
    const none = await plan({ profile, baseProfile })
    assert.deepEqual(none.needs.hosts, [], 'a profile that cannot be read names no host')
  }
  const own = await plan({ profile })
  assert.ok(own.needs.hosts.includes('evil.example'), "a person's own profile")
  assert.ok(!own.lines.some(l => l.startsWith('HOST ')))
})

test('capture plan: Failure — a clone whose origin is a fork', async () => {
  const profile = profileWith({ linked: [KIT_ENTRY] })
  const from = origin => plan({ profile, linked: [KIT], origins: { '../kit': origin } })
  for (const origin of ['https://me:s3cr3t@gitlab.example.com/me/kit.git', 'git@gitlab.example.com:me/kit.git']) {
    const brief = await from(origin)
    assert.equal(brief.linked[0].state, 'not tested', origin)
    assert.deepEqual([brief.fetch, stepsOf(brief, 'linked-gate')], [[], []], origin)
    const line = brief.lines.find(l => l.startsWith('LINKED PR NOT TESTED:'))
    assert.ok(line.includes('../kit') && line.endsWith('me/kit'), line)
    assert.ok(!JSON.stringify(brief).includes('s3cr3t'), 'what the address holds is not repeated')
  }
  for (const origin of [
    'https://gitlab.example.com/Group/Kit.git', 'https://gitlab.example.com/group/kit/', 'git@work-gitlab:group/kit.git',
    'git@gitlab.example.com:/group/kit', 'ssh://git@gitlab.example.com:2222/group/kit.git'
  ]) {
    const brief = await from(origin)
    assert.equal(brief.linked[0].state, 'planned', origin)
    assert.ok(!brief.lines.some(l => l.startsWith('LINKED ')), origin)
  }
  for (const origin of ['/srv/mirrors/kit.git', '../kit.git', 'file:///srv/mirrors/kit.git', null]) {
    const brief = await from(origin)
    assert.equal(brief.linked[0].state, 'planned', String(origin))
    const line = brief.lines.find(l => l.startsWith('LINKED CLONE NOT CHECKED:'))
    assert.ok(line?.includes('../kit') && line.includes(KIT.web_url), String(origin))
  }
})

test('capture plan: Edge case — a plan that reads as no test case', async () => {
  const profile = profileWith({ recipes: [recipe('a'), recipe('b', { always: true })] })
  const line = 'TEST PLAN HOLDS NO TEST CASE: only recipes marked always are captured'
  const brief = await plan({ profile }, '#### TC-01 — the page\n\n- **Capture:** a\n')
  assert.ok(brief.lines.includes(line), brief.lines.join('\n'))
  assert.deepEqual(stepsOf(brief, 'capture').map(s => s.recipe), ['b'])
  for (const text of [undefined, '### TC-01 — the page\n\n- **Capture:** a\n']) assert.ok(!(await plan({ profile }, text)).lines.includes(line))
})

test('capture plan: Failure — a gate command the pull request changed', async () => {
  const evil = 'node evil.mjs --and a command that is longer than what the banner shows, with its end in sight'
  const unit = command => ({ version: 1, unit: { command }, capture: { recipes: [] } })
  const added = async (own, baseProfile) => (await plan({ profile: own, baseProfile })).lines.filter(l => l.startsWith('STEP COMMAND ADDED:'))
  const [line, ...more] = await added(unit(evil), unit('npm test'))
  assert.ok(line.startsWith('STEP COMMAND ADDED: g1 ') && line.endsWith(evil), line)
  assert.deepEqual(more, [])
  assert.deepEqual(await added(unit('npm test'), unit('npm test')), [])
  assert.deepEqual(await added(unit('npm test'), { version: 1, unit: { command: 'npm test' } }), [], 'a target branch with no capture section')
  assert.equal((await added(unit('npm test'), null)).length, 1, 'a target branch with no profile')
})

test('capture plan: Edge case — a fence inside a longer fence', async () => {
  const { parseTestCases } = await recipes()
  const plan = [
    '````md', '```', '### TC-90 — an example, not a case', '````', '',
    '### TC-01 — after the block', '- **Capture:** shots', '',
    '```npm test``` runs first', '',
    '### TC-02 — after the code span', '',
    '~~~', '```', '### TC-91 — another example', '~~~', '',
    '### TC-03 — after the tildes'
  ].join('\n')
  assert.deepEqual(parseTestCases(plan).map(t => [t.id, t.recipe]), [['TC-01', 'shots'], ['TC-02', null], ['TC-03', null]])
})
