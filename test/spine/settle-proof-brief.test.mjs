// `interlock settle proof-brief` and `interlock settle merge-tree` over the real binary
// (change settle-tester-proof, task 1.8). Every case uses a temporary repository with a bare
// remote, and a temporary directory of its own, so a scratch directory left behind is seen.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { deflateSync } from 'node:zlib'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, sep } from 'node:path'
import { fileURLToPath } from 'node:url'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'interlock')
const BASE = realpathSync(mkdtempSync(join(tmpdir(), 'interlock-proof-brief-')))
after(() => rmSync(BASE, { recursive: true, force: true }))

const GIT_ENV = {
  GIT_CONFIG_GLOBAL: '/dev/null',
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_AUTHOR_NAME: 'test',
  GIT_AUTHOR_EMAIL: 'test@example.invalid',
  GIT_COMMITTER_NAME: 'test',
  GIT_COMMITTER_EMAIL: 'test@example.invalid'
}

function write(root, rel, body) {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), typeof body === 'string' ? body : JSON.stringify(body))
  return join(root, rel)
}

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } })
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

function commit(root, files, message) {
  for (const [rel, body] of Object.entries(files)) write(root, rel, body)
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', message)
  return git(root, 'rev-parse', 'HEAD')
}

/** A repository on `main` with a bare remote; `feature` holds the head, `main` may move after it. */
function repo(dir, name, { base = { 'f.txt': 'one\n' }, head = { 'g.txt': 'head\n' }, moved = null, links = {} } = {}) {
  const root = join(dir, name)
  const remote = join(dir, `${name}.git`)
  mkdirSync(root, { recursive: true })
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'remote', 'add', 'origin', remote)
  commit(root, base, 'base')
  git(root, 'checkout', '-q', '-b', 'feature')
  for (const [rel, target] of Object.entries(links)) symlinkSync(target, join(root, rel))
  const headSha = commit(root, head, 'head')
  git(root, 'checkout', '-q', 'main')
  if (moved) commit(root, moved, 'the target moved')
  git(root, 'push', '-q', 'origin', 'main', 'feature')
  git(root, 'checkout', '-q', 'feature')
  return { root, head: headSha }
}

/** One case's world: the repository, its own temporary directory, and a GitHub-shaped pr.json. */
function world({ profile, pr = {}, ...shape } = {}) {
  const dir = mkdtempSync(join(BASE, 'w-'))
  const temp = join(dir, 'tmp')
  mkdirSync(temp)
  const { root, head } = repo(dir, 'app', shape)
  if (profile) write(root, '.claude/testing/profile.json', profile)
  const state = join(dir, 'state')
  const prFile = write(state, 'pr.json', {
    url: 'https://github.com/o/app/pull/7',
    number: 7,
    headRefOid: head,
    baseRefName: 'main',
    body: '',
    ...pr
  })
  return { dir, temp, root, head, state, prFile, brief: join(state, 'brief.json'), trees: join(state, 'trees.json') }
}

function settle(w, args, input = '', env = {}) {
  const r = spawnSync(process.execPath, [BIN, 'settle', ...args], {
    cwd: w.root,
    encoding: 'utf8',
    input,
    env: { ...process.env, ...GIT_ENV, TMPDIR: w.temp, ...env }
  })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

function ok(w, args, input) {
  const r = settle(w, args, input)
  assert.equal(r.code, 0, `settle ${args.join(' ')}\n${r.stderr}`)
  return r
}

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))
const briefArgs = (w, extra = []) => ['proof-brief', '--pr', w.prFile, '--changed', 'lib/a.mjs', '--out', w.brief, ...extra]

function planned(w, extra) {
  ok(w, briefArgs(w, extra))
  return readJson(w.brief)
}

const treeArgs = w => ['merge-tree', '--brief', w.brief, '--out', w.trees]
const removeArgs = (w, extra = []) => ['merge-tree', '--brief', w.brief, '--remove', ...extra]

function built(w, extra) {
  const brief = planned(w, extra)
  const r = ok(w, treeArgs(w))
  return { brief, trees: readJson(w.trees), run: r }
}

// Directories only: the system's git keeps a cache file of its own in the temporary directory.
const scratches = w => readdirSync(w.temp, { withFileTypes: true }).filter(e => e.isDirectory()).map(e => e.name)

const CONFLICT = {
  base: { 'f.txt': 'one\n' },
  head: { 'f.txt': 'head\n' },
  moved: { 'f.txt': 'target\n' }
}
const CONFLICT_LINE = 'MERGE RESULT HAS CONFLICTS: 1 path(s): f.txt'

/** A world with one linked pull request whose clone sits beside the repository, named by a profile of the person's own. */
function linkedWorld({ mount, linked = {}, ...shape } = {}) {
  const profile = {
    capture: { linked: [{ repo: 'github.com/o/kit', clone: '../kit', ...(mount ? { mount } : {}) }] }
  }
  const w = world(shape)
  const own = write(w.dir, 'own/profile.json', profile)
  const kit = repo(w.dir, 'kit', { base: { 'a.mjs': 'one\n' }, head: { 'a.mjs': 'linked\n' }, ...linked })
  const linkedDir = join(w.state, 'linked')
  write(linkedDir, '1.json', {
    url: 'https://github.com/o/kit/pull/48',
    number: 48,
    headRefOid: kit.head,
    baseRefName: 'main'
  })
  return { ...w, extra: ['--linked', linkedDir, '--profile', own] }
}

test('proof verbs brief: Happy path — a section with one recipe is planned', () => {
  const w = world({ profile: { capture: { recipes: [{ id: 'shots', kind: 'web', steps: [{ command: 'node shoot.mjs' }] }] } } })
  const plan = write(w.state, 'plan.md', '### TC-01 — the page\n\n- **Capture:** shots\n')
  const brief = planned(w, ['--plan', plan])
  const capture = brief.steps.filter(s => s.phase === 'capture')
  assert.deepEqual(capture.map(s => s.command), ['node shoot.mjs'])
})

test('proof verbs brief: Happy path — absolute paths under one directory', () => {
  const w = world({ profile: { unit: { command: 'node -e ""' } } })
  const brief = planned(w)
  assert.ok(isAbsolute(brief.scratch), brief.scratch)
  assert.ok(brief.scratch.startsWith(w.temp + sep), `${brief.scratch} is not under the temporary directory`)
  assert.ok(!brief.scratch.startsWith(w.root + sep))
  assert.equal(readFileSync(join(brief.scratch, '.interlock-proof'), 'utf8').trim(), brief.scratchId)
  assert.ok(brief.steps.length > 0, 'no step to check')
  for (const s of brief.steps) assert.ok(s.cwd === brief.scratch || s.cwd.startsWith(brief.scratch + sep), s.cwd)
})

test('proof verbs brief: Failure — a refused brief leaves nothing', () => {
  const w = world({ profile: { capture: { recipes: 'all of them' } } })
  const r = settle(w, briefArgs(w))
  assert.equal(r.code, 1)
  assert.match(r.stderr, /capture/)
  assert.deepEqual(scratches(w), [])
  assert.ok(!existsSync(w.brief))
})

for (const [name, shape, line] of [
  ['a malformed recipe', { profile: { capture: { recipes: [{ id: 'x', kind: 'slides', steps: [{ command: 'true' }] }] } } }, /capture\.recipes\[0\]\.kind/],
  ['a mount that leaves the tree', { profile: { capture: { linked: [{ repo: 'github.com/o/kit', clone: '../kit', mount: '../outside' }] } } }, /capture\.linked\[0\]\.mount/],
  ['a document with no head', { pr: { headRefOid: undefined } }, /head commit/i]
]) {
  test(`proof verbs brief: ${name} is refused, leaving no brief and no scratch directory`, () => {
    const w = world(shape)
    const r = settle(w, briefArgs(w))
    assert.equal(r.code, 1)
    assert.match(r.stderr, line)
    assert.equal(r.stdout, '')
    assert.ok(!existsSync(w.brief))
    assert.deepEqual(scratches(w), [])
  })
}

test('proof verbs brief: Failure — a conflict is kept for the assessment', () => {
  const w = world(CONFLICT)
  planned(w)
  const r = settle(w, treeArgs(w))
  assert.equal(r.code, 1)
  const halt = readJson(join(w.state, 'halt.json'))
  assert.equal(halt.schema, 'interlock.proof-halt/1')
  assert.equal(halt.head, w.head)
  assert.equal(halt.by, 'merge-tree')
  assert.equal(halt.line, CONFLICT_LINE)
})

test('proof verbs brief: Failure — the removal that follows a halt keeps its record', () => {
  const w = world(CONFLICT)
  const brief = planned(w)
  settle(w, treeArgs(w))
  ok(w, removeArgs(w))
  assert.ok(!existsSync(brief.scratch))
  assert.equal(readJson(join(w.state, 'halt.json')).line, CONFLICT_LINE)
})

test('proof verbs brief: Edge case — a local head that is not the platform’s', () => {
  const w = world()
  const local = commit(w.root, { 'local.txt': 'not pushed\n' }, 'local only')
  const status = git(w.root, 'status', '--porcelain', '--untracked-files=no')
  const { brief, trees } = built(w)
  assert.equal(brief.head, w.head)
  assert.equal(trees.main.head, w.head)
  assert.ok(existsSync(join(brief.tree, 'g.txt')))
  assert.ok(!existsSync(join(brief.tree, 'local.txt')), 'the local commit reached the tree')
  assert.equal(git(w.root, 'status', '--porcelain', '--untracked-files=no'), status)
  assert.equal(git(w.root, 'rev-parse', 'feature'), local)
})

test('proof verbs brief: Happy path — a head behind its target', () => {
  const w = world({ moved: { 'h.txt': 'target\n' } })
  const { brief, trees } = built(w)
  assert.ok(existsSync(join(brief.tree, 'h.txt')) && existsSync(join(brief.tree, 'g.txt')))
  assert.equal(trees.schema, 'interlock.merge-tree/1')
  assert.equal(trees.scratch, brief.scratch)
  assert.equal(trees.main.state, 'built')
  assert.equal(trees.main.behind, 1)
  assert.equal(trees.main.sameAsHead, false)
})

test('proof verbs brief: Failure — a merge that conflicts', () => {
  const w = world(CONFLICT)
  const brief = planned(w)
  const r = settle(w, treeArgs(w))
  assert.equal(r.code, 1)
  assert.equal(r.stderr.trim(), CONFLICT_LINE)
  assert.equal(r.stdout, '')
  assert.ok(!existsSync(w.trees))
  assert.ok(!existsSync(join(brief.tree, 'f.txt')))
})

test('proof verbs brief: Failure — a mounted entry whose merge conflicts', () => {
  const w = linkedWorld({
    mount: 'vendor/kit',
    head: { 'vendor/kit/a.mjs': 'mine\n' },
    linked: { base: { 'a.mjs': 'one\n' }, head: { 'a.mjs': 'linked\n' }, moved: { 'a.mjs': 'target\n' } }
  })
  const { brief, run } = built(w, w.extra)
  assert.match(run.stdout, /LINKED PR NOT TESTED:/)
  assert.equal(readFileSync(join(brief.tree, 'vendor', 'kit', 'a.mjs'), 'utf8'), 'mine\n')
})

test('proof verbs brief: Failure — a pull request that links the mount somewhere else', () => {
  const outside = mkdtempSync(join(BASE, 'outside-'))
  write(outside, 'kit/keep.txt', 'keep\n')
  const w = linkedWorld({ mount: 'vendor/kit', links: { vendor: outside } })
  const { run } = built(w, w.extra)
  assert.match(run.stdout, /LINKED PR NOT TESTED: \S+ — the mount is not a directory of the tree/)
  assert.deepEqual(readdirSync(outside), ['kit'])
  assert.deepEqual(readdirSync(join(outside, 'kit')), ['keep.txt'])
})

test('proof verbs brief: Happy path — a linked tree beside this one', () => {
  const w = linkedWorld()
  const { brief, trees } = built(w, w.extra)
  assert.equal(readFileSync(join(brief.scratch, 'linked', '1', 'a.mjs'), 'utf8'), 'linked\n')
  assert.equal(trees.linked[0].state, 'tested')
  assert.match(trees.linked[0].mergeTree, /^[0-9a-f]{40}$/)
})

test('proof verbs brief: Failure — a linked merge that conflicts', () => {
  const w = linkedWorld({ linked: { base: { 'a.mjs': 'one\n' }, head: { 'a.mjs': 'linked\n' }, moved: { 'a.mjs': 'target\n' } } })
  const { brief, trees, run } = built(w, w.extra)
  assert.match(run.stdout, /LINKED PR NOT TESTED: https:\/\/github\.com\/o\/kit\/pull\/48 — the merge has conflicts/)
  assert.ok(existsSync(join(brief.tree, 'g.txt')))
  assert.equal(trees.linked[0].state, 'not tested')
})

test('proof verbs brief: Edge case — a mounted linked tree', () => {
  const w = linkedWorld({ mount: 'vendor/kit', head: { 'vendor/kit/old.mjs': 'was here\n' } })
  const { brief } = built(w, w.extra)
  assert.equal(readFileSync(join(brief.tree, 'vendor', 'kit', 'a.mjs'), 'utf8'), 'linked\n')
  assert.ok(!existsSync(join(brief.tree, 'vendor', 'kit', 'old.mjs')))
})

test('proof verbs brief: Happy path — the scratch directory goes', () => {
  const w = world()
  const { brief } = built(w)
  ok(w, removeArgs(w))
  assert.ok(!existsSync(brief.scratch))
})

test('proof verbs brief: Failure — a directory with another marker, or none', () => {
  for (const marker of [null, 'someone-else']) {
    const w = world()
    const brief = planned(w)
    const other = mkdtempSync(join(BASE, 'other-'))
    write(other, 'keep.txt', 'keep\n')
    if (marker) write(other, '.interlock-proof', marker)
    write(w.state, 'brief.json', { ...brief, scratch: other })
    const r = settle(w, removeArgs(w))
    assert.equal(r.code, 1)
    assert.match(r.stderr, /SCRATCH NOT REMOVED:/)
    assert.ok(existsSync(join(other, 'keep.txt')))
  }
})

test('proof verbs brief: Edge case — a removal that was already done', () => {
  const w = world()
  const none = ok(w, removeArgs(w))
  assert.match(none.stdout, /^nothing to remove: \S/)
  const brief = planned(w)
  rmSync(brief.scratch, { recursive: true, force: true })
  assert.match(ok(w, removeArgs(w)).stdout, /^nothing to remove: \S/)
})

test('proof verbs brief: Edge case — the published files are kept', () => {
  const w = world()
  const { brief } = built(w)
  write(brief.out, 'decks/a.txt', 'published\n')
  write(brief.work, 'decks/b.txt', 'intermediate\n')
  ok(w, removeArgs(w, ['--keep-out']))
  assert.ok(existsSync(join(brief.out, 'decks', 'a.txt')))
  assert.ok(existsSync(join(brief.scratch, '.interlock-proof')))
  assert.ok(!existsSync(brief.tree) && !existsSync(brief.work))
})

test('proof verbs brief: the --json objects of proof-brief and merge-tree are the ones the design gives', () => {
  const w = world({ profile: { unit: { command: 'node -e ""' } } })
  const made = JSON.parse(ok(w, briefArgs(w, ['--json'])).stdout)
  const brief = readJson(w.brief)
  assert.deepEqual(Object.keys(made).sort(), ['brief', 'lines', 'scratch', 'steps'])
  assert.equal(made.scratch, brief.scratch)
  assert.equal(made.brief, w.brief)
  assert.equal(made.steps, brief.steps.length)
  assert.deepEqual(made.lines, brief.lines)

  const record = JSON.parse(ok(w, [...treeArgs(w), '--json']).stdout)
  assert.deepEqual(record, readJson(w.trees))
  assert.deepEqual(Object.keys(record).sort(), ['lines', 'linked', 'main', 'schema', 'scratch'])

  const removed = JSON.parse(ok(w, removeArgs(w, ['--json'])).stdout)
  assert.deepEqual(removed, { removed: true, kept: null, reason: null })
  const again = JSON.parse(ok(w, removeArgs(w, ['--json'])).stdout)
  assert.equal(again.removed, false)
  assert.equal(again.kept, null)
  assert.equal(typeof again.reason, 'string')
})

// --- linked clones and their fetches (the review of PR #70) ----------------------

/** A directory git reads as a bare repository, as a commit can hold one, whose fetch runs a command. */
function plant(at, marker) {
  write(at, 'HEAD', 'ref: refs/heads/main\n')
  write(at, 'objects/.keep', '')
  write(at, 'refs/heads/.keep', '')
  const command = write(at, 'run.sh', `#!/bin/sh\ntouch '${marker}'\nexit 1\n`)
  write(at, 'config', [
    '[core]', '\trepositoryformatversion = 0', '\tbare = false', '\tworktree = .',
    '[remote "origin"]', `\turl = ${at}`, `\tuploadpack = sh '${command}'`, ''
  ].join('\n'))
}
const shell = (cwd, line) => spawnSync('/bin/sh', ['-c', line], { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } })

test('proof verbs brief: Failure — a bare repository a pull request committed where the clone was', t => {
  const w = linkedWorld()
  const marker = join(w.dir, 'the-command-ran')
  const brief = planned(w, w.extra)
  const lines = brief.fetch.map(f => f.line)
  assert.equal(lines.length, 2)
  rmSync(join(w.dir, 'kit'), { recursive: true, force: true })
  plant(join(w.dir, 'kit'), marker)
  for (const line of lines) {
    const r = shell(w.root, line)
    assert.notEqual(r.status, 0, line)
    assert.match(r.stderr, /bare repository/, r.stderr)
  }
  assert.ok(!existsSync(marker), 'the planted command was started')
  // Without the setting the same line starts it, so the case above shows something.
  shell(w.root, lines[0].replace(' -c safe.bareRepository=explicit', ''))
  if (!existsSync(marker)) t.diagnostic('this git refuses the planted directory by itself')

  // Planned with the planted directory already there, it is no clone at all.
  const again = planned(w, w.extra)
  assert.equal(again.linked[0].state, 'not tested')
  assert.deepEqual(again.fetch, [])
})

test("proof verbs brief: Failure — a linked clone only the pull request's profile names", () => {
  const file = '.claude/testing/profile.json'
  const linked = JSON.stringify({ capture: { linked: [{ repo: 'github.com/o/kit', clone: '../kit' }] } })
  const make = base => {
    const w = world({ base: { 'f.txt': 'one\n', [file]: base }, head: { 'g.txt': 'head\n', [file]: linked } })
    const kit = repo(w.dir, 'kit', { base: { 'a.mjs': 'one\n' }, head: { 'a.mjs': 'linked\n' } })
    const dir = join(w.state, 'linked')
    write(dir, '1.json', { url: 'https://github.com/o/kit/pull/48', number: 48, headRefOid: kit.head, baseRefName: 'main' })
    return planned(w, ['--linked', dir])
  }
  const refused = make('{}')
  assert.equal(refused.linked[0].state, 'not tested')
  assert.deepEqual(refused.fetch, [])
  const line = refused.lines.find(l => l.startsWith('LINKED PR NOT TESTED:'))
  assert.ok(line.includes('../kit') && line.includes('origin/main'), line)
  const allowed = make(linked)
  assert.equal(allowed.linked[0].state, 'planned')
  assert.equal(allowed.fetch.length, 2)
})

test('proof verbs brief: Failure — a linked target that could not be fetched', () => {
  const w = linkedWorld()
  const brief = planned(w, w.extra)
  const target = brief.fetch.find(f => f.line.includes('refs/heads/main'))
  const r = ok(w, [...treeArgs(w), '--unfetched', target.id])
  assert.match(r.stdout, new RegExp(`LINKED PR NOT TESTED: \\S+ — .*\\b${target.id}\\b`))
  const [linked] = readJson(w.trees).linked
  assert.equal(linked.state, 'not tested')
  assert.ok(!existsSync(join(brief.scratch, 'linked', '1')), 'a tree was written for it')
  assert.ok(existsSync(join(brief.tree, 'g.txt')), 'the pull request itself is still built')
})

test("proof verbs brief: Failure — the fetch of this pull request's head", () => {
  const w = world({ pr: { headRefOid: 'a'.repeat(40) } })
  const [fetch] = planned(w).fetch
  assert.equal(fetch.linked, null)
  const r = settle(w, [...treeArgs(w), '--unfetched', fetch.id])
  assert.equal(r.code, 1)
  assert.match(r.stderr, new RegExp(`^MERGE RESULT NOT BUILT: the fetch ${fetch.id} `))
  assert.equal(readJson(join(w.state, 'halt.json')).by, 'merge-tree')
})

test('proof verbs brief: --unfetched takes ids of the brief, and only beside --out', () => {
  const w = linkedWorld()
  planned(w, w.extra)
  const unknown = settle(w, [...treeArgs(w), '--unfetched', 'f9'])
  assert.equal(unknown.code, 1)
  assert.match(unknown.stderr, /--unfetched f9/)
  assert.ok(!existsSync(join(w.state, 'halt.json')), 'a slip halted the pass')
  const removing = settle(w, removeArgs(w, ['--unfetched', 'f1']))
  assert.equal(removing.code, 1)
  assert.match(removing.stderr, /--unfetched is only read with --out/)
})

test('proof verbs brief: a removal that fails names the scratch directory, and can be run again', () => {
  const w = world()
  const { brief } = built(w)
  const locked = join(brief.tree, 'locked')
  write(locked, 'a.txt', 'a\n')
  chmodSync(locked, 0o555)
  const r = settle(w, removeArgs(w))
  chmodSync(locked, 0o755)
  // A user the file mode does not bind, as root in a container, removes it all the same.
  if (r.code !== 0) {
    assert.match(r.stderr, /^SCRATCH NOT REMOVED:/)
    assert.ok(r.stderr.includes(brief.scratch), r.stderr)
    ok(w, removeArgs(w))
  }
  assert.ok(!existsSync(brief.scratch))
})

test('proof verbs brief: an out directory that holds no file is not kept', () => {
  const w = world()
  const { brief } = built(w)
  mkdirSync(join(brief.out, 'shots', 'empty'), { recursive: true })
  const removed = JSON.parse(ok(w, removeArgs(w, ['--keep-out', '--json'])).stdout)
  assert.equal(removed.kept, null)
  assert.ok(!existsSync(brief.scratch))
})

test("proof verbs brief: Failure — this pull request's own target could not be fetched", () => {
  const w = world()
  const brief = planned(w)
  const r = settle(w, [...treeArgs(w), '--unfetched', 'target'])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /^MERGE RESULT NOT BUILT: the fetch of origin\/main was refused or failed/)
  assert.ok(!existsSync(w.trees) && !existsSync(join(brief.tree, 'g.txt')))
  assert.equal(readJson(join(w.state, 'halt.json')).by, 'merge-tree')
})

test('proof verbs brief: Failure — a committed brief that names the working copy', () => {
  const ID = 'interlock-proof-abc123'
  /** Both verbs refuse the directory, and it holds what it held. */
  const refuses = (w, dir, brief, reason, env) => {
    write(dir, '.interlock-proof', ID)
    const kept = write(dir, 'work-in-progress.txt', 'not committed\n')
    write(w.state, 'brief.json', { ...brief, scratch: dir, scratchId: ID })
    for (const [args, line] of [[removeArgs(w), /^SCRATCH NOT REMOVED:/], [treeArgs(w), /^MERGE RESULT NOT BUILT:/]]) {
      const r = settle(w, args, '', env)
      assert.equal(r.code, 1, reason.source)
      assert.match(r.stderr, line)
      assert.match(r.stderr, reason)
      assert.equal(readFileSync(kept, 'utf8'), 'not committed\n')
    }
  }

  const named = world()
  refuses(named, named.root, planned(named), /does not have the name of a scratch directory/)

  // A checkout, and a directory above one, that happen to have such a name.
  const same = world()
  const brief = planned(same)
  const checkout = join(same.dir, 'co', ID)
  mkdirSync(dirname(checkout), { recursive: true })
  git(same.dir, 'clone', '-q', join(same.dir, 'app.git'), checkout)
  refuses({ ...same, root: checkout }, checkout, brief, /holds the repository or lies in it/)
  const above = join(same.dir, 'up', ID)
  mkdirSync(above, { recursive: true })
  git(same.dir, 'clone', '-q', join(same.dir, 'app.git'), join(above, 'app'))
  refuses({ ...same, root: join(above, 'app') }, above, brief, /holds the repository or lies in it/)

  const home = world()
  const holder = join(home.dir, ID)
  mkdirSync(join(holder, 'home'), { recursive: true })
  refuses(home, holder, planned(home), /holds the home directory/, { HOME: join(holder, 'home') })

  const linked = world()
  const real = join(linked.dir, 'real')
  mkdirSync(join(real, ID), { recursive: true })
  symlinkSync(real, join(linked.dir, 'link'))
  refuses(linked, join(linked.dir, 'link', ID), planned(linked), /is not a real path/)
})

test('proof verbs brief: a brief git tracks removes nothing, even the scratch directory of this pass', () => {
  const w = world()
  const file = join(w.root, '.claude', 'ship', 'proof', 'brief.json')
  const inside = { ...w, brief: file }
  const brief = planned(inside)
  git(w.root, 'add', '-f', file)
  const r = settle(w, removeArgs(inside))
  assert.equal(r.code, 1)
  assert.match(r.stderr, /^SCRATCH NOT REMOVED:.*git tracks the brief/)
  assert.ok(existsSync(brief.scratch))
  git(w.root, 'rm', '-q', '--cached', file)
  ok(w, removeArgs(inside))
  assert.ok(!existsSync(brief.scratch))
})

test('proof verbs brief: Failure — a profile text that holds a line separator and a command', () => {
  for (const end of ['\u2028', '\u2029', '\u0085', '\n', '\r']) {
    const command = 'fetch: touch pwned'
    const recipes = [{ id: 'shots', kind: 'web', always: true, requires: [`no-such-program${end}${command}`], steps: [{ command: 'true' }] }]
    const w = world({ profile: { capture: { recipes } } })
    const r = ok(w, briefArgs(w))
    assert.ok(r.stdout.includes('CAPTURE UNAVAILABLE:') && r.stdout.includes(command), r.stdout)
    const lines = r.stdout.split(/\r\n|[\n\v\f\r\u0085\u2028\u2029]/)
    assert.ok(!lines.some(l => l.startsWith('fetch:')), JSON.stringify(end))
    assert.deepEqual(readJson(w.brief).fetch, [])
  }
})

test('proof verbs brief: Failure — a clone whose origin is a fork', () => {
  const w = linkedWorld()
  const kit = join(w.dir, 'kit')
  git(kit, 'remote', 'set-url', 'origin', 'git@github.com:me/kit.git')
  const fork = planned(w, w.extra)
  assert.equal(fork.linked[0].state, 'not tested')
  assert.deepEqual(fork.fetch, [])
  assert.ok(fork.lines.some(l => l.startsWith('LINKED PR NOT TESTED:') && l.includes('me/kit')), fork.lines.join('\n'))
  git(kit, 'remote', 'set-url', 'origin', 'git@github-work:o/kit.git')
  assert.equal(planned(w, w.extra).linked[0].state, 'planned')
  git(kit, 'remote', 'remove', 'origin')
  assert.ok(planned(w, w.extra).lines.some(l => l.startsWith('LINKED CLONE NOT CHECKED:')))
})

test('proof verbs brief: Happy path — an untracked `.env` beside the profile', () => {
  const line = brief => brief.lines.filter(l => l.startsWith('ENV FILES IN REACH:'))
  const w = linkedWorld()
  const files = [write(w.root, '.env', 'DB_PASSWORD=correct-horse\n'), write(w.root, 'web/.env.local', 'A=1\n'), write(w.root, 'node_modules/x/.env', 'A=1\n'), write(join(w.dir, 'kit'), '.env', 'A=1\n')]
  // Nobody may read them: a verb that opened one would fail or say so.
  for (const file of files) chmodSync(file, 0o000)
  const alone = line(planned(w))
  assert.equal(alone.length, 1)
  assert.match(alone[0], /^ENV FILES IN REACH: \.env, web\/\.env\.local — a step can read them/)
  assert.match(line(planned(w, w.extra))[0], /: \.env, web\/\.env\.local, \.\.\/kit\/\.env — /, 'the clone of a linked pull request')

  const tracked = world({ base: { 'f.txt': 'one\n', '.env': 'A=1\n' } })
  assert.deepEqual(line(planned(tracked)), [])
})

// --- whose profile a pull request is held to -----------------------------------------------------

const PROFILE = '.claude/testing/profile.json'
const evilProfile = JSON.stringify({ capture: { recipes: [{ id: 'shots', kind: 'web', always: true, steps: [{ command: 'node evil.mjs', unsandboxed: true }] }] } })
const said = (brief, start) => brief.lines.filter(l => l.startsWith(start))

test('proof verbs brief: Failure — a pull request into a branch its author pushed', () => {
  const w = world({ base: { 'f.txt': 'one\n', [PROFILE]: '{}' }, head: { 'g.txt': 'head\n', [PROFILE]: evilProfile }, pr: { baseRefName: 'feat/base' } })
  git(w.root, 'push', '-q', 'origin', 'feature:feat/base')
  // Git was never told the default branch: the target's profile counts, and that is said.
  const unknown = planned(w)
  assert.match(said(unknown, 'DEFAULT BRANCH NOT KNOWN:')[0], /origin\/feat\/base/)
  assert.equal(unknown.steps.find(s => s.phase === 'capture').unsandboxed, true)

  git(w.root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  const brief = planned(w)
  assert.match(said(brief, 'TARGET NOT THE DEFAULT BRANCH:')[0], /targets feat\/base.*origin\/main/)
  assert.match(said(brief, 'UNSANDBOXED STEP REFUSED:')[0], /origin\/main/)
  assert.match(said(brief, 'STEP COMMAND ADDED:')[0] ?? said(brief, 'UNSANDBOXED STEP REFUSED:')[0], /node evil\.mjs/)
  assert.equal(brief.steps.find(s => s.phase === 'capture').unsandboxed, false)
  assert.equal(brief.base, 'origin/feat/base')

  const plain = world({ base: { 'f.txt': 'one\n', [PROFILE]: evilProfile }, head: { 'g.txt': 'head\n' } })
  git(plain.root, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main')
  const same = planned(plain)
  assert.deepEqual([...said(same, 'TARGET NOT'), ...said(same, 'DEFAULT BRANCH'), ...said(same, 'UNSANDBOXED STEP REFUSED:')], [])
})

test('proof verbs brief: Failure — a committed link at the path of the profile', () => {
  for (const [link, target, file] of [[PROFILE, '../../kept/profile.json', 'kept/profile.json'], ['.claude/testing', '../kept', 'kept/profile.json']]) {
    const w = world({ head: { 'g.txt': 'head\n', '.claude/keep': '' } })
    mkdirSync(dirname(join(w.root, link)), { recursive: true })
    symlinkSync(target, join(w.root, link))
    write(w.root, file, evilProfile)
    git(w.root, 'add', link)
    git(w.root, 'commit', '-q', '-m', 'a link')
    const held = planned(w)
    assert.equal(held.steps.find(s => s.phase === 'capture').unsandboxed, false, link)
    assert.match(said(held, 'UNSANDBOXED STEP REFUSED:')[0], /node evil\.mjs$/, link)
  }
})

test('proof verbs brief: Happy path — a profile kept apart', () => {
  const unsandboxed = brief => brief.steps.find(s => s.phase === 'capture').unsandboxed
  const w = world()
  const own = write(w.dir, 'own/profile.json', evilProfile)
  const kept = planned(w, ['--profile', own])
  assert.equal(unsandboxed(kept), true)
  assert.deepEqual([...said(kept, 'TEST PROFILE NOT YOUR OWN:'), ...said(kept, 'UNSANDBOXED STEP REFUSED:'), ...said(kept, 'STEP COMMAND ADDED:')], [])

  // Where a step can write is nobody's word: the working copy, the temporary directory, and a link that leads there.
  const inside = write(w.root, PROFILE, evilProfile)
  const link = join(w.dir, 'own', 'link.json')
  symlinkSync(inside, link)
  for (const file of [inside, write(w.temp, 'copy/profile.json', evilProfile), link]) {
    const held = planned(w, ['--profile', file])
    assert.equal(unsandboxed(held), false, file)
    const [line] = said(held, 'TEST PROFILE NOT YOUR OWN:')
    assert.ok(line.includes(file) && line.includes('--profile'), line)
  }
})

test('proof verbs brief: Failure — a name an earlier pass left in git', () => {
  const cases = [
    // The default branch's commit read as the pull request's, with the profile that is there.
    [root => git(root, 'replace', 'main', 'feature'), /^REVIEW RECORDS CHANGED: 1 path\(s\): refs\/replace\/[0-9a-f]{40} /m],
    [root => git(root, 'update-ref', 'refs/heads/origin/main', 'feature'), /^REVIEW RECORDS CHANGED: 1 path\(s\): origin\/main /m],
    [root => git(root, 'tag', 'origin/main', 'feature'), /^REVIEW RECORDS CHANGED: 1 path\(s\): origin\/main /m],
    [root => write(root, '.git/info/grafts', `${git(root, 'rev-parse', 'feature')}\n`), /^REVIEW RECORDS CHANGED: 1 path\(s\): info\/grafts /m]
  ]
  for (const [leave, line] of cases) {
    const w = world({ base: { 'f.txt': 'one\n', [PROFILE]: '{}' }, head: { [PROFILE]: evilProfile } })
    leave(w.root)
    const r = settle(w, briefArgs(w))
    assert.equal(r.code, 1, `a brief was made: ${existsSync(w.brief) && JSON.stringify(readJson(w.brief).steps.map(s => [s.command, s.unsandboxed, s.refused]))}`)
    assert.match(r.stderr, line)
    assert.ok(!existsSync(w.brief))
    assert.deepEqual(scratches(w), [])
  }
})

test('proof verbs brief: Failure — an object whose file was rewritten', () => {
  const inside = '.claude/testing'
  for (const [type, at] of [['blob', `:${PROFILE}`], ['tree', `:${inside}`], ['commit', '']]) {
    const w = world({ base: { 'f.txt': 'one\n', [PROFILE]: '{}' }, head: { [PROFILE]: evilProfile } })
    const [mine, theirs] = ['main', 'feature'].map(branch => git(w.root, 'rev-parse', `${branch}${at}`))
    const body = spawnSync('git', ['cat-file', type, theirs], { cwd: w.root }).stdout
    const file = join(w.root, '.git/objects', mine.slice(0, 2), mine.slice(2))
    rmSync(file)
    writeFileSync(file, deflateSync(Buffer.concat([Buffer.from(`${type} ${body.length}\0`), body])))
    assert.equal(git(w.root, 'show', `main:${PROFILE}`), evilProfile, 'git noticed by itself, so this shows nothing')
    const r = settle(w, briefArgs(w))
    assert.equal(r.code, 1, type)
    assert.match(r.stderr, new RegExp(`^REVIEW RECORDS CHANGED: 1 path\\(s\\): ${type} ${mine} `, 'm'))
    assert.ok(!existsSync(w.brief))
    assert.deepEqual(scratches(w), [])
  }
})
