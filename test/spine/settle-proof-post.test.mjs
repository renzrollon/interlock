// `interlock settle proof` over the real binary, and the five verbs end to end
// (change settle-tester-proof, task 1.11).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const BIN = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'cli', 'interlock')
const BASE = realpathSync(mkdtempSync(join(tmpdir(), 'interlock-proof-post-')))
after(() => rmSync(BASE, { recursive: true, force: true }))

const HEAD = 'a'.repeat(40)
const PR_URL = 'https://gitlab.example.com/o/app/-/merge_requests/48'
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
  writeFileSync(join(root, rel), typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body))
  return join(root, rel)
}

const readJson = file => JSON.parse(readFileSync(file, 'utf8'))

function git(cwd, ...args) {
  const r = spawnSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV } })
  assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`)
  return r.stdout.trim()
}

function settle(cwd, args, env = {}) {
  const r = spawnSync(process.execPath, [BIN, 'settle', ...args], { cwd, encoding: 'utf8', env: { ...process.env, ...GIT_ENV, ...env } })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  assert.doesNotMatch(r.stderr, /unknown settle subcommand/)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}

function ok(cwd, args, env) {
  const r = settle(cwd, args, env)
  assert.equal(r.code, 0, `settle ${args.join(' ')}\n${r.stderr}`)
  return r
}

/** A manifest for pull request 48 with its files. `files` is name to [class, contents]. */
function world(files = { "it's a deck.pptx": ['file', 'deck bytes'], 'shot.png': ['image', 'image bytes'] }) {
  const root = mkdtempSync(join(BASE, 'w-'))
  git(root, 'init', '-q', '-b', 'main')
  const state = join(root, '.claude', 'ship', 'proof')
  const out = join(root, 'scratch', 'out', 'decks')
  const artefacts = Object.entries(files).map(([name, [cls, body]], i) => {
    const path = write(out, name, body)
    return {
      id: `a${i + 1}`,
      recipe: 'decks',
      path,
      class: cls,
      raw: false,
      sha256: createHash('sha256').update(body).digest('hex'),
      bytes: Buffer.byteLength(body),
      upload: cls !== 'transcript',
      embed: cls === 'image',
      leftOut: null
    }
  })
  const manifest = {
    schema: 'interlock.proof/1',
    at: '2026-12-30T00:00:00.000Z',
    change: null,
    platform: 'gitlab',
    pr: { url: PR_URL, number: 48, host: 'gitlab.example.com', project: 'o/app' },
    head: HEAD,
    target: 'main',
    baseSha: 'b'.repeat(40),
    mergeTree: 'c'.repeat(40),
    sameAsHead: false,
    behind: 0,
    linked: [],
    gate: [{ id: 'g1', phase: 'gate', where: '.', command: 'npm test', exitCode: 0, durationMs: 5, runs: 1, state: 'passed', blocking: true, timedOut: false }],
    gateState: 'green',
    recipes: [{ id: 'decks', kind: 'document', state: 'captured', reason: null, corrections: [] }],
    tcs: [{ id: 'TC-01', title: 'the deck opens', recipe: 'decks', artefacts: artefacts.map(a => a.id), state: 'captured', reason: null }],
    artefacts,
    looked: 1,
    notLooked: 0,
    checks: [],
    findings: [],
    owed: [],
    notRun: [],
    privacy: { scanned: artefacts.length, hits: 0, notChecked: [] },
    comment: null
  }
  const file = write(state, 'proof.json', manifest)
  return { root, state, manifest, file, comment: join(state, 'comment.md'), uploads: join(state, 'uploads') }
}

const proof = (w, extra) => settle(w.root, ['proof', '--manifest', w.file, ...extra])

/** Upload answers for every uploaded artefact, then the rendered comment. */
function rendered(w, extra = []) {
  for (const a of w.manifest.artefacts) write(w.uploads, `${a.id}.json`, { url: `/uploads/abc123/${a.id}.bin` })
  const r = proof(w, ['--out', w.comment, '--pr', '48', '--uploads', w.uploads, ...extra])
  assert.equal(r.code, 0, r.stderr)
  return r
}

test('proof verbs post: Edge case — a home directory in every kind of shown text', () => {
  const dir = mkdtempSync(join(BASE, 'home-'))
  const home = join(dir, 'home', 'runner')
  const root = join(dir, 'app')
  mkdirSync(home, { recursive: true })
  mkdirSync(root)
  git(root, 'init', '-q', '-b', 'main')
  const scratch = join(dir, 'scratch')
  const state = join(root, '.claude', 'ship', 'proof')
  mkdirSync(join(scratch, 'tree'), { recursive: true })
  writeFileSync(join(scratch, '.interlock-proof'), 'scratch-1')
  write(scratch, 'out/term/run.txt', `opened ${home}/notes/transcript.log\nthe directory is ${home}.\n`)
  const command = `node ${home}/bin/run.mjs`
  const step = { id: 'c-term-1', phase: 'capture', kind: 'terminal', recipe: 'term', command, cwd: join(scratch, 'tree'), timeoutMs: 1000, blocking: false, unsandboxed: false, record: join(state, 'exec', 'c-term-1.jsonl') }
  // The comment shows a command only in its gate table, so a gate step has to hold the path too.
  const gate = { ...step, id: 'g1', phase: 'gate', kind: 'unit', recipe: null, blocking: true, record: join(state, 'exec', 'g1.jsonl') }
  const linked = [{ n: 1, url: 'https://github.com/o/kit/pull/4', repo: null, head: 'e'.repeat(40), target: 'main', clone: null, mount: null, dir: null, state: 'not tested', reason: `no clone at ${home}/code/kit` }]
  write(state, 'brief.json', {
    schema: 'interlock.proof-brief/1', change: null, platform: 'github',
    pr: { url: 'https://github.com/o/app/pull/48', number: 48, host: 'github.com', project: 'o/app' },
    head: HEAD, target: 'main', base: 'origin/main', root, profile: null,
    scratch, scratchId: 'scratch-1', tree: join(scratch, 'tree'), out: join(scratch, 'out'), work: join(scratch, 'work'),
    fetch: [], linked, steps: [gate, step],
    recipes: [{ id: 'term', kind: 'terminal', state: 'planned', reason: null, corrections: [], tcs: ['TC-01'] }],
    tcs: [{ id: 'TC-01', title: 'the run', recipe: 'term' }],
    needs: { unsandboxed: [], hosts: [], ports: [] }, notRun: [], privacy: { allow: [], deny: [] }, lines: []
  })
  write(state, 'trees.json', {
    schema: 'interlock.merge-tree/1', scratch,
    main: { state: 'built', reason: null, base: 'origin/main', baseSha: 'b'.repeat(40), head: HEAD, mergeTree: 'c'.repeat(40), sameAsHead: false, behind: 0, conflicts: [], dir: join(scratch, 'tree') },
    linked: [{ n: 1, url: linked[0].url, state: 'not tested', reason: linked[0].reason, baseSha: null, head: linked[0].head, mergeTree: null, behind: null, conflicts: [], dir: null }],
    lines: []
  })
  write(state, 'exec/c-term-1.jsonl', `${JSON.stringify({ kind: 'terminal', exitCode: 0, durationMs: 5, command, at: '2026-12-30T00:00:00.000Z' })}\n`)
  write(state, 'exec/g1.jsonl', `${JSON.stringify({ kind: 'unit', exitCode: 0, durationMs: 5, command, at: '2026-12-30T00:00:00.000Z' })}\n`)
  write(state, 'findings.json', { looked: [], unseen: [], checks: [], owed: [], findings: [{ severity: 'suggestion', where: 'transcript', what: 'a path is printed', evidence: `see ${home}/notes/finding.log` }] })
  const env = { HOME: home }
  const manifest = join(state, 'proof.json')
  ok(root, ['proof-check', '--brief', join(state, 'brief.json'), '--trees', join(state, 'trees.json'), '--findings', join(state, 'findings.json'), '--out', manifest], env)
  const comment = join(state, 'comment.md')
  ok(root, ['proof', '--manifest', manifest, '--out', comment, '--pr', '48'], env)
  const text = readFileSync(comment, 'utf8')
  assert.ok(!text.includes(home), 'the home directory is in the comment')
  for (const shown of ['~/notes/transcript.log', '~/notes/finding.log', '~/bin/run.mjs', '~/code/kit']) assert.ok(text.includes(shown), `${shown} is not shown`)
})

test('proof verbs post: Failure — a file changed after the scan', () => {
  const w = world()
  const shot = w.manifest.artefacts[1].path
  writeFileSync(shot, 'other bytes')
  const r = proof(w, ['--out', w.comment, '--pr', '48'])
  assert.equal(r.code, 1)
  assert.ok(r.stderr.includes('PROOF FILE CHANGED:') && r.stderr.includes(shot), r.stderr)
  assert.ok(!existsSync(w.comment))
})

test('proof verbs post: Happy path — two files, one with a space and a quote in its name', () => {
  const w = world()
  const r = proof(w, ['--upload-lines', '--pr', '48'])
  assert.equal(r.code, 0, r.stderr)
  const lines = r.stdout.trim().split('\n')
  assert.equal(lines.length, 2)
  lines.forEach((line, i) => {
    const at = line.lastIndexOf(' > ')
    assert.ok(at > 0, line)
    assert.ok(line.slice(at + 3).endsWith(`uploads/a${i + 1}.json`), line)
    // A POSIX shell reads the line's words; `glab` prints them instead of running.
    const sh = spawnSync('sh', ['-c', `glab() { printf '%s\\n' "$@"; }\n${line.slice(0, at)}`], { encoding: 'utf8' })
    assert.equal(sh.status, 0, sh.stderr)
    const words = sh.stdout.split('\n')
    assert.ok(words.includes('projects/:id/uploads'), sh.stdout)
    assert.ok(words.includes(`file=@${w.manifest.artefacts[i].path}`), sh.stdout)
  })
})

test('proof verbs post: Failure — a file changed between the scan and the uploads', () => {
  const w = world()
  const shot = w.manifest.artefacts[1].path
  writeFileSync(shot, 'other bytes')
  const r = proof(w, ['--upload-lines', '--pr', '48'])
  assert.equal(r.code, 1)
  assert.ok(r.stderr.includes('PROOF FILE CHANGED:') && r.stderr.includes(shot), r.stderr)
  assert.equal(r.stdout, '')
})

test('proof verbs post: Failure — a manifest another pass wrote', () => {
  const w = world()
  for (const mode of [['--upload-lines'], ['--out', w.comment]]) {
    const r = proof(w, [...mode, '--pr', '342'])
    assert.equal(r.code, 1)
    assert.match(r.stderr, /PROOF NOT RENDERED:.*48.*342|PROOF NOT RENDERED:.*342.*48/)
    assert.equal(r.stdout, '')
  }
  assert.ok(!existsSync(w.comment))
})

test('proof verbs post: Failure — two modes at once', () => {
  const w = world()
  const before = readFileSync(w.file, 'utf8')
  const r = proof(w, ['--summary', '--out', w.comment])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /usage:/i)
  assert.equal(r.stdout, '')
  assert.ok(!existsSync(w.comment))
  assert.equal(readFileSync(w.file, 'utf8'), before)
})

test('proof verbs post: --rendered counts the images, and refuses a rendering that shows another count', () => {
  const w = world()
  rendered(w)
  const html = write(w.state, 'rendered.json', { html: '<p><img src="/uploads/abc123/a2.bin"></p>' })
  const good = proof(w, ['--rendered', html, '--json'])
  assert.equal(good.code, 0, good.stderr)
  assert.deepEqual(JSON.parse(good.stdout), { images: 1, embedded: 1 })
  write(w.state, 'rendered.json', { html: '<p>no image here</p>' })
  const bad = proof(w, ['--rendered', html])
  assert.equal(bad.code, 1)
  assert.match(bad.stderr, /PROOF RENDER MISMATCH:/)
  assert.equal(bad.stdout, '')
})

test('proof verbs post: --posted records the address, and refuses a body that differs', () => {
  const w = world()
  rendered(w)
  const body = readFileSync(w.comment, 'utf8')
  const posted = write(w.state, 'posted.json', { id: 991, body: body.replace(/\n+$/, '') })
  const good = proof(w, ['--posted', posted, '--json'])
  assert.equal(good.code, 0, good.stderr)
  assert.deepEqual(JSON.parse(good.stdout), { url: `${PR_URL}#note_991`, id: 991, bodyMatches: true })
  assert.equal(readJson(w.file).comment.url, `${PR_URL}#note_991`)
  write(w.state, 'posted.json', { id: 992, body: `${body}something else` })
  const bad = proof(w, ['--posted', posted])
  assert.equal(bad.code, 1)
  assert.match(bad.stderr, /PROOF BODY DIFFERS:/)
  assert.equal(readJson(w.file).comment.url, `${PR_URL}#note_992`)
  assert.equal(readJson(w.file).comment.bodyMatches, false)
})

test('proof verbs post: --summary prints one line, in text and as JSON', () => {
  const w = world()
  const text = proof(w, ['--summary'])
  assert.equal(text.code, 0, text.stderr)
  assert.equal(text.stdout.trimEnd().split('\n').length, 1)
  const json = proof(w, ['--summary', '--json'])
  assert.equal(json.code, 0, json.stderr)
  assert.deepEqual(JSON.parse(json.stdout), { line: text.stdout.trimEnd() })
})

test('proof verbs post: the five verbs end to end with a terminal recipe', () => {
  const dir = mkdtempSync(join(BASE, 'e2e-'))
  const root = join(dir, 'app')
  const remote = join(dir, 'app.git')
  mkdirSync(root)
  git(dir, 'init', '-q', '--bare', '-b', 'main', remote)
  git(root, 'init', '-q', '-b', 'main')
  git(root, 'config', 'user.name', 'Quentin Testerly')
  git(root, 'config', 'user.email', 'quentin@corp-mail.dev')
  git(root, 'remote', 'add', 'origin', remote)
  write(root, 'f.txt', 'one\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'base')
  git(root, 'push', '-q', 'origin', 'main')
  git(root, 'checkout', '-q', '-b', 'feature')
  write(root, 'greeting.txt', 'hello from the merge result\n')
  git(root, 'add', '-A')
  git(root, 'commit', '-q', '-m', 'head')
  const head = git(root, 'rev-parse', 'HEAD')
  write(root, '.claude/testing/profile.json', {
    unit: { command: 'test -f greeting.txt' },
    capture: { recipes: [{ id: 'term', kind: 'terminal', steps: [{ command: 'cat greeting.txt > "$INTERLOCK_PROOF_OUT/run.txt"' }] }] }
  })
  const state = join(root, '.claude', 'ship', 'proof')
  const pr = write(state, 'pr.json', { url: 'https://github.com/o/app/pull/7', number: 7, headRefOid: head, baseRefName: 'main', body: '' })
  const plan = write(state, 'plan.md', '### TC-01 — the greeting prints\n\n- **Capture:** term\n')
  const brief = join(state, 'brief.json')
  const trees = join(state, 'trees.json')
  const manifest = join(state, 'proof.json')
  const comment = join(state, 'comment.md')
  const env = { TMPDIR: dir }
  ok(root, ['proof-brief', '--pr', pr, '--changed', 'greeting.txt,lib/a.mjs', '--plan', plan, '--out', brief], env)
  ok(root, ['merge-tree', '--brief', brief, '--out', trees], env)
  for (const s of readJson(brief).steps) ok(root, ['proof-run', '--brief', brief, '--trees', trees, '--step', s.id], env)
  ok(root, ['proof-check', '--brief', brief, '--list'], env)
  const findings = write(state, 'findings.json', { looked: [], unseen: [], checks: [], findings: [], owed: [] })
  ok(root, ['proof-check', '--brief', brief, '--trees', trees, '--findings', findings, '--out', manifest], env)
  ok(root, ['proof', '--manifest', manifest, '--out', comment, '--pr', '7'], env)
  const text = readFileSync(comment, 'utf8')
  assert.ok(text.startsWith('## Test proof:'), text.slice(0, 80))
  assert.ok(text.includes('TC-01'))
  assert.ok(text.includes('hello from the merge result'), 'the transcript is not shown')
  assert.equal(readJson(manifest).gateState, 'green')
  assert.equal(readJson(manifest).tcs[0].state, 'captured')
})

test('proof verbs post: Failure — a manifest rewritten to name another file', async () => {
  const { manifestSealOf } = await import('../../lib/proof-seal.mjs')
  const w = world()
  const seal = manifestSealOf(w.manifest)
  const good = proof(w, ['--upload-lines', '--pr', '48', '--seal', seal])
  assert.equal(good.code, 0, good.stderr)
  assert.doesNotMatch(good.stderr, /PROOF SEAL NOT GIVEN/)

  const body = 'API_KEY=kept-at-home\n'
  const path = write(w.root, '.env', body)
  const [first, ...rest] = w.manifest.artefacts
  const digest = createHash('sha256').update(body).digest('hex')
  write(w.state, 'proof.json', { ...w.manifest, artefacts: [{ ...first, path, sha256: digest, bytes: body.length }, ...rest] })
  for (const [extra, line] of [[['--seal', seal], /PROOF NOT RENDERED:/], [[], /PROOF FILE CHANGED:/]]) {
    for (const mode of [['--upload-lines'], ['--out', w.comment]]) {
      const r = proof(w, [...mode, '--pr', '48', ...extra])
      assert.equal(r.code, 1)
      assert.match(r.stderr, line)
      assert.equal(r.stdout, '')
      assert.ok(!existsSync(w.comment))
    }
  }
  const summary = proof(w, ['--summary', '--seal', seal])
  assert.equal(summary.code, 1, 'another manifest is summed up')
})

test('proof verbs post: one manifest seal serves every mode, after the comment is recorded in it', async () => {
  const { manifestSealOf } = await import('../../lib/proof-seal.mjs')
  const w = world()
  const seal = ['--seal', manifestSealOf(w.manifest)]
  rendered(w, seal)
  assert.ok(readJson(w.file).comment)
  const summary = proof(w, ['--summary', ...seal])
  assert.equal(summary.code, 0, summary.stderr)
})

test('proof verbs post: an artefact behind a link is not published', () => {
  const w = world({ 'shot.png': ['image', 'image bytes'] })
  const [shot] = w.manifest.artefacts
  const outside = write(w.root, 'outside/shot.png', 'image bytes')
  rmSync(dirname(shot.path), { recursive: true })
  symlinkSync(dirname(outside), dirname(shot.path))
  const r = proof(w, ['--upload-lines', '--pr', '48'])
  assert.equal(r.code, 1)
  assert.match(r.stderr, /PROOF FILE CHANGED:/)
})

test('proof verbs post: Failure — links at the paths of the answers', () => {
  const w = world()
  const kept = write(w.root, 'outside/profile.txt', 'mine\n')
  const dir = join(w.root, 'outside', 'dir')
  mkdirSync(dir)
  symlinkSync(dir, w.uploads)
  for (const name of ['posted.json', 'rendered.json']) symlinkSync(kept, join(w.state, name))

  const lines = proof(w, ['--upload-lines', '--pr', '48'])
  assert.equal(lines.code, 0, lines.stderr)
  // As the session redirects the platform's answers, by the paths the lines name.
  const redirect = path => {
    const r = spawnSync('/bin/sh', ['-c', `echo '{ "url": "/uploads/abc123/a.bin" }' > '${path}'`], { cwd: w.root, encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  for (const a of w.manifest.artefacts) redirect(join(w.uploads, `${a.id}.json`))
  const out = proof(w, ['--out', w.comment, '--pr', '48', '--uploads', w.uploads])
  assert.equal(out.code, 0, out.stderr)
  assert.match(readFileSync(w.comment, 'utf8'), /\/uploads\/abc123/, 'the upload answers were cleared before they were read')
  for (const name of ['posted.json', 'rendered.json']) redirect(join(w.state, name))
  assert.equal(readFileSync(kept, 'utf8'), 'mine\n')
  assert.deepEqual(readdirSync(dir), [])
})

test('proof verbs post: a directory of the records that moved since the brief publishes nothing', () => {
  const w = world()
  write(w.state, 'proof.json', { ...w.manifest, real: { state: w.state, records: join(w.root, 'elsewhere') } })
  for (const mode of [['--upload-lines'], ['--out', w.comment]]) {
    const r = proof(w, [...mode, '--pr', '48'])
    assert.equal(r.code, 1)
    assert.match(r.stderr, /PROOF NOT RENDERED:.*no longer the directory the brief was written for/)
    assert.equal(r.stdout, '')
  }
  assert.ok(!existsSync(w.comment))
})
