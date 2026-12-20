// The git reads, the trees and the held-back run of a replay case
// (design sections 2, 5 and 6 of build-eval-cases-from-what-already-shipped).
//
// Every git call and every test command goes through one injected process seam:
//
//   exec(file, args, { cwd, env, input, timeoutMs, encoding }) -> { status, stdout, stderr, signal?, error? }
//
// Every function takes one object and returns plain data. None throws: a failure
// is `{ ok: false, reason }`, and a commit the history does not hold reads
// `history not readable`.

import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve, sep } from 'node:path'
import { formOf, outcomeOf } from '../../lib/run-red-proof.mjs'
import { parseNodeTestCounts } from './graders.mjs'
import { withheldEnv } from './replay-boundary.mjs'

const NOT_READABLE = 'history not readable'
const PROFILE_PATH = '.claude/testing/profile.json'
const ARTIFACT_FILES = new Set(['proposal.md', 'design.md', 'tasks.md', 'decisions.md'])

const text = value => (typeof value === 'string' ? value : value ? Buffer.from(value).toString('utf8') : '')
const oneLine = value => text(value).replace(/\s+/g, ' ').trim().slice(0, 300)

function call(exec, file, args, o = {}) {
  try {
    const r = exec(file, args, o)
    return r && typeof r === 'object' ? r : { status: null, stdout: '', stderr: '', error: new Error('no result') }
  } catch (err) {
    return { status: null, stdout: '', stderr: '', error: err }
  }
}

const git = (exec, repo, args, o = {}) => call(exec, 'git', ['-C', repo, ...args], o)

const ok = r => r.status === 0 && !r.error

function unreadable(r) {
  const why = r.error ? r.error.message : oneLine(r.stderr)
  return { ok: false, reason: `${NOT_READABLE}${why ? `: ${why}` : ''}` }
}

/** The path resolved through links, the part that does not exist yet taken as written. */
function resolved(path) {
  let head = resolve(path)
  const rest = []
  while (!existsSync(head)) {
    const up = dirname(head)
    if (up === head) break
    rest.unshift(head.slice(up.length).replace(/^[\\/]+/, ''))
    head = up
  }
  let real = head
  try {
    real = realpathSync(head)
  } catch {
    // keep the written form
  }
  return rest.length ? join(real, ...rest) : real
}

function insideRepo(repo, dest) {
  const root = resolved(repo)
  const at = resolved(dest)
  return at === root || at.startsWith(root.endsWith(sep) ? root : root + sep)
}

function refuseInside(repo, dest) {
  return insideRepo(repo, dest)
    ? { ok: false, reason: `the root ${dest} is inside the repository ${repo}; a replay writes outside it` }
    : null
}

/** Is the commit one this repository holds. */
function holds(exec, repo, commit) {
  const r = git(exec, repo, ['cat-file', '-e', `${commit}^{commit}`])
  return ok(r) ? null : unreadable(r)
}

// --- reads -----------------------------------------------------------------------

export function commitFacts({ repo, commit, exec }) {
  const meta = git(exec, repo, ['show', '-s', '--format=%P%x1f%s%x1f%b', commit])
  if (!ok(meta)) return unreadable(meta)
  const [parents = '', subject = '', ...body] = text(meta.stdout).split('\x1f')
  // At the edge of a shallow clone git shows a commit as if it had no parent, and its diff as if every file
  // were added. The commit object still names the parent, so the two together tell a cut from a root.
  const raw = git(exec, repo, ['cat-file', 'commit', commit])
  if (!ok(raw)) return unreadable(raw)
  const header = text(raw.stdout).split('\n\n')[0]
  const named = (header.match(/^parent [0-9a-f]+$/gm) || []).length
  if (named !== parents.split(/\s+/).filter(Boolean).length) {
    return { ok: false, reason: `${NOT_READABLE}: this clone does not hold the parent of ${commit} (a shallow clone)` }
  }
  const diff = git(exec, repo, ['diff-tree', '--root', '-r', '--no-renames', '--name-status', '-z', '--no-commit-id', commit])
  if (!ok(diff)) return unreadable(diff)
  const parts = text(diff.stdout).split('\0').filter(Boolean)
  const paths = []
  for (let i = 0; i + 1 < parts.length; i += 2) paths.push({ status: parts[i][0], path: parts[i + 1] })
  return {
    ok: true,
    parents: parents.split(/\s+/).filter(Boolean),
    subject: subject.trim(),
    body: body.join('\x1f').trim(),
    paths
  }
}

export function fileAt({ repo, commit, path, exec }) {
  const held = holds(exec, repo, commit)
  if (held) return held
  const r = git(exec, repo, ['show', `${commit}:${path}`], { encoding: 'buffer' })
  if (!ok(r)) return { ok: false, reason: `${path} is not in ${commit}` }
  return { ok: true, bytes: Buffer.isBuffer(r.stdout) ? r.stdout : Buffer.from(r.stdout || '') }
}

function boxesOf(source) {
  const boxes = {}
  for (const line of text(source).split('\n')) {
    const m = line.match(/^\s*[-*]\s+\[([ xX])\]\s+(\d+(?:\.\d+)*)/)
    if (m) boxes[m[2]] = m[1] !== ' '
  }
  return boxes
}

export function taskListHistory({ repo, change, ref = 'HEAD', exec }) {
  const path = `openspec/changes/${change}/tasks.md`
  const r = git(exec, repo, [
    'log', '--reverse', '--no-renames', '--diff-filter=AM', '--name-status', '--format=%x01%H', ref, '--', path
  ])
  if (!ok(r)) return unreadable(r)
  const commits = []
  for (const block of text(r.stdout).split('\x01').filter(s => s.trim())) {
    const lines = block.split('\n').map(s => s.trim()).filter(Boolean)
    const commit = lines[0]
    const status = (lines.find(l => /^[AM]\s/.test(l)) || '')[0]
    if (!commit || !status) continue
    const at = fileAt({ repo, commit, path, exec })
    commits.push({ commit, status, boxes: at.ok ? boxesOf(at.bytes.toString('utf8')) : {} })
  }
  return { ok: true, commits }
}

// --- trees -----------------------------------------------------------------------

export function exportTree({ repo, commit, dest, exec }) {
  const refused = refuseInside(repo, dest)
  if (refused) return refused
  const held = holds(exec, repo, commit)
  if (held) return held
  const gitDir = git(exec, repo, ['rev-parse', '--absolute-git-dir'])
  if (!ok(gitDir)) return unreadable(gitDir)
  const scratch = mkdtempSync(join(tmpdir(), 'interlock-replay-index-'))
  try {
    mkdirSync(dest, { recursive: true })
    const root = realpathSync(dest)
    const r = call(
      exec,
      'git',
      [`--git-dir=${text(gitDir.stdout).trim()}`, `--work-tree=${root}`, '-C', root, 'restore', `--source=${commit}`, '--worktree', '--', '.'],
      { cwd: root, env: { GIT_INDEX_FILE: join(scratch, 'index') } }
    )
    if (!ok(r)) return unreadable(r)
    return { ok: true, dest }
  } catch (err) {
    return { ok: false, reason: `${NOT_READABLE}: ${oneLine(err.message)}` }
  } finally {
    rmSync(scratch, { recursive: true, force: true })
  }
}

function writeBytes(root, rel, bytes) {
  const file = join(root, rel)
  mkdirSync(dirname(file), { recursive: true })
  writeFileSync(file, bytes)
}

export function agentRoot({ repo, manifest, root, profile, exec }) {
  const refused = refuseInside(repo, root)
  if (refused) return refused
  for (const sha of [manifest.base, manifest.commit]) {
    const held = holds(exec, repo, sha)
    if (held) return held
  }
  const fail = reason => {
    rmSync(root, { recursive: true, force: true })
    return { ok: false, reason }
  }
  const tree = exportTree({ repo, commit: manifest.base, dest: root, exec })
  if (!tree.ok) return fail(tree.reason)
  try {
    const dir = String(manifest.artifacts || '').replace(/\/+$/, '')
    const listed = git(exec, repo, ['ls-tree', '-r', '-z', '--name-only', manifest.commit, '--', dir])
    if (!ok(listed)) return fail(unreadable(listed).reason)
    for (const path of text(listed.stdout).split('\0').filter(Boolean)) {
      const rel = path.slice(dir.length + 1)
      if (!(ARTIFACT_FILES.has(rel) || rel.startsWith('specs/'))) continue
      const at = fileAt({ repo, commit: manifest.commit, path, exec })
      if (!at.ok) return fail(at.reason)
      let bytes = at.bytes
      if (rel === 'tasks.md') bytes = Buffer.from(bytes.toString('utf8').replace(/^(\s*[-*]\s+)\[[xX]\]/gm, '$1[ ]'))
      writeBytes(root, path, bytes)
    }
    if (typeof profile === 'string' && !existsSync(join(root, PROFILE_PATH))) writeBytes(root, PROFILE_PATH, profile)
    const run = (...args) => call(exec, 'git', args, { cwd: root })
    const steps = [
      ['-c', 'init.defaultBranch=main', 'init', '-q'],
      ['add', '-A'],
      [
        '-c', 'user.name=Interlock Replay', '-c', 'user.email=replay@interlock.invalid', '-c', 'commit.gpgsign=false',
        'commit', '-q', '--allow-empty', '-m', `replay ${manifest.id}: starting state`
      ]
    ]
    for (const args of steps) {
      const r = run(...args)
      if (!ok(r)) return fail(`git ${args.find(a => !a.startsWith('-') && !a.includes('=')) || ''} failed in the root: ${oneLine(r.stderr) || (r.error && r.error.message) || ''}`)
    }
    return { ok: true, root }
  } catch (err) {
    return fail(`the root could not be built: ${oneLine(err.message)}`)
  }
}

// --- the held-back run -----------------------------------------------------------

const quote = path => `'${String(path).replace(/'/g, `'\\''`)}'`

/**
 * Run the held-back files of role test, one at a time, in the frozen directory. `boundary` is a scored
 * run's words, filled for `tree`; admission, which runs no agent's code, gives none.
 */
export function runHeldBack({ tree, test, files, timeoutMs, exec, boundary = [] }) {
  const form = formOf({ single_file: test && test.singleFile })
  const cwd = String((test && test.cwd) || '.').replace(/^(?:\.\/)+/, '').replace(/\/+$/, '')
  const base = !cwd || cwd === '.' ? '' : cwd
  const env = {
    ...process.env,
    NODE_TEST_CONTEXT: undefined,
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'commit.gpgsign',
    GIT_CONFIG_VALUE_0: 'false',
    ...withheldEnv()
  }
  const results = []
  for (const file of files || []) {
    if (!file || file.role !== 'test') continue
    const row = { path: file.path, exit: null, outcome: 'couldNotRun', tests: null, passed: null, skipped: null }
    const rel = base ? (file.path.startsWith(`${base}/`) ? file.path.slice(base.length + 1) : null) : file.path
    if (form.skipped || rel === null) {
      results.push({ ...row, reason: form.skipped || `${file.path} lies outside ${base}` })
      continue
    }
    const argv = [...boundary, 'sh', '-c', form.command(quote(rel))]
    const r = call(exec, argv[0], argv.slice(1), {
      cwd: base ? join(tree, base) : tree,
      env,
      timeoutMs
    })
    if (r.error || r.signal || !Number.isInteger(r.status)) {
      const why = r.error ? r.error.message : r.signal ? `stopped by ${r.signal}` : 'no exit code'
      results.push({ ...row, reason: `could not run: ${oneLine(why)}` })
      continue
    }
    const outcome = outcomeOf(r.status)
    const counts = parseNodeTestCounts(`${text(r.stdout)}\n${text(r.stderr)}`)
    const ran = outcome !== 'couldNotRun'
    // The pass and skip counts beside the total: a file whose every test was skipped exits 0 too.
    const out = {
      path: file.path,
      exit: r.status,
      outcome,
      tests: ran ? counts.total : null,
      passed: ran ? counts.passed : null,
      skipped: ran ? counts.skipped : null
    }
    if (outcome === 'couldNotRun') out.reason = `exit ${r.status}: ${oneLine(r.stderr)}`
    results.push(out)
  }
  return results
}
