// `interlock agents-md show|check|write|remove` (change
// `offer-a-workflow-block-for-agents-md`, design §8; specs
// `instruction-file/workflow-block`): the verbs run as the real binary against a
// fixture project, asserting exit codes, the `--json` object, text/json parity
// and the success lines. The decisions themselves are pinned in
// instruction-file.test.mjs.
//
// Every test builds its fixture project in a temporary directory outside this
// repository.

import { test, beforeEach, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const REPO = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const BIN = join(REPO, 'cli', 'interlock')
const FIELDS = ['root', 'target', 'reach', 'state', 'found', 'written', 'errors', 'version', 'lines']
const BEGIN = '<!-- BEGIN interlock:workflow -->'
const END = '<!-- END interlock:workflow -->'

let scratch
let root

beforeEach(() => {
  scratch = mkdtempSync(join(tmpdir(), 'interlock-agents-md-cli-'))
  root = join(scratch, 'repo')
  mkdirSync(root)
  spawnSync('git', ['init', '-q'], { cwd: root })
})
afterEach(() => {
  rmSync(scratch, { recursive: true, force: true })
})

const put = (rel, text) => {
  mkdirSync(dirname(join(root, rel)), { recursive: true })
  writeFileSync(join(root, rel), text)
}
const read = rel => readFileSync(join(root, rel), 'utf8')

function run(args, { cwd = root, env } = {}) {
  const r = spawnSync(process.execPath, [BIN, ...args], { cwd, encoding: 'utf8', input: '', ...(env ? { env } : {}) })
  assert.equal(r.error, undefined, `spawn failed: ${r.error && r.error.message}`)
  return { code: r.status, stdout: r.stdout, stderr: r.stderr }
}
const verb = (word, extra = [], opts) => run(['agents-md', word, ...extra], opts)
const jverb = (word, extra = [], opts) => {
  const r = verb(word, [...extra, '--json'], opts)
  return { ...r, out: JSON.parse(r.stdout) }
}
const version = () => run(['--version']).stdout.trim()

test('show prints the block, markers included, and exits 0 with no project file read', () => {
  const r = verb('show')
  assert.equal(r.code, 0)
  const lines = r.stdout.split('\n').filter(l => l !== '')
  assert.equal(lines[0], BEGIN)
  assert.equal(lines[lines.length - 1], END)
  assert.equal(existsSync(join(root, 'AGENTS.md')), false)
})


test('show --json holds the nine keys, null where the verb reads no file, and the block as lines', () => {
  const { code, out } = jverb('show')
  assert.equal(code, 0)
  for (const key of FIELDS) assert.ok(key in out, `show object lacks ${key}`)
  assert.equal(out.root, null)
  assert.equal(out.target, null)
  assert.equal(out.reach, null)
  assert.equal(out.state, null)
  assert.deepEqual(out.found, [])
  assert.deepEqual(out.written, [])
  assert.deepEqual(out.errors, [])
  assert.equal(out.version, version())
  assert.equal(out.lines[0], BEGIN)
  assert.equal(out.lines[out.lines.length - 1], END)
})

test('what show prints is what write puts between the markers', () => {
  put('AGENTS.md', '# Agents\n')
  const shown = verb('show').stdout.split('\n').filter((l, i, a) => !(i === a.length - 1 && l === ''))
  assert.equal(verb('write').code, 0)
  const text = read('AGENTS.md').split('\n')
  const from = text.indexOf(BEGIN)
  const to = text.indexOf(END)
  assert.deepEqual(text.slice(from, to + 1), shown)
})

test('show works where a candidate cannot be read', () => {
  mkdirSync(join(root, 'AGENTS.md'))
  const r = verb('show')
  assert.equal(r.code, 0)
  assert.ok(r.stdout.includes(BEGIN))
})

test('check on an absent block exits 0, names write, and changes no byte', () => {
  put('CLAUDE.md', '# Claude\n')
  const r = verb('check')
  assert.equal(r.code, 0)
  assert.match(r.stdout, /WORKFLOW BLOCK:.*absent/)
  assert.ok(r.stdout.includes('interlock agents-md write'))
  assert.equal(read('CLAUDE.md'), '# Claude\n')
})

test('every verb\'s object holds every field, with root the real path and version the CLI\'s', () => {
  put('AGENTS.md', '# Agents\n')
  for (const word of ['check', 'write', 'remove']) {
    const { code, out } = jverb(word)
    assert.equal(code, 0, word)
    for (const key of FIELDS) assert.ok(key in out, `${word} object lacks ${key}`)
    assert.equal(out.root, realpathSync(root), word)
    assert.equal(out.version, version(), word)
    assert.ok(Array.isArray(out.lines) && Array.isArray(out.found) && Array.isArray(out.written) && Array.isArray(out.errors), word)
  }
})

test('the json lines equal the text form, and both exit with the same code', () => {
  put('AGENTS.md', '# Agents\n')
  const text = verb('check')
  const obj = jverb('check')
  assert.equal(text.code, obj.code)
  assert.deepEqual(obj.out.lines, text.stdout.split('\n').filter(l => l !== ''))
})

test('a broken candidate puts one error entry naming the file and exits 1', () => {
  put('AGENTS.md', `# Agents\n${BEGIN}\nno end marker\n`)
  const { code, out } = jverb('check')
  assert.equal(code, 1)
  assert.equal(out.errors.length, 1)
  assert.equal(out.errors[0].code, 'broken')
  assert.equal(out.errors[0].path, 'AGENTS.md')
  const text = verb('check')
  assert.equal(text.code, 1)
  assert.match(text.stdout, /WORKFLOW BLOCK BROKEN:/)
})

test('a directory named AGENTS.md is unreadable with EISDIR, and target, reach and state are null', () => {
  mkdirSync(join(root, 'AGENTS.md'))
  const { code, out } = jverb('check')
  assert.equal(code, 1)
  assert.equal(out.target, null)
  assert.equal(out.reach, null)
  assert.equal(out.state, null)
  assert.equal(out.errors.length, 1)
  assert.equal(out.errors[0].code, 'unreadable')
  assert.equal(out.errors[0].path, 'AGENTS.md')
  assert.ok(out.errors[0].message.includes('EISDIR'))
  assert.equal(verb('show').code, 0)
})

test('write prints WORKFLOW BLOCK WRITTEN naming the file; json reports current and written', () => {
  put('AGENTS.md', '# Agents\n')
  const { code, out } = jverb('write')
  assert.equal(code, 0)
  assert.equal(out.state, 'current')
  assert.deepEqual(out.written, ['AGENTS.md'])
  assert.deepEqual(out.errors, [])
  assert.ok(out.lines.some(l => l.startsWith('WORKFLOW BLOCK WRITTEN:') && l.includes('AGENTS.md')))
})

test('write in text form prints the WRITTEN line', () => {
  put('AGENTS.md', '# Agents\n')
  const r = verb('write')
  assert.equal(r.code, 0)
  assert.match(r.stdout, /^WORKFLOW BLOCK WRITTEN:.*AGENTS\.md/m)
})

test('remove prints WORKFLOW BLOCK REMOVED naming the file; json reports absent and written', () => {
  put('AGENTS.md', '# Agents\n')
  assert.equal(verb('write').code, 0)
  const { code, out } = jverb('remove')
  assert.equal(code, 0)
  assert.equal(out.state, 'absent')
  assert.deepEqual(out.written, ['AGENTS.md'])
  assert.ok(out.lines.some(l => l.startsWith('WORKFLOW BLOCK REMOVED:') && l.includes('AGENTS.md')))
  assert.equal(read('AGENTS.md'), '# Agents\n')
})

test('a write of a current block writes nothing and exits 0', () => {
  put('AGENTS.md', '# Agents\n')
  verb('write')
  const before = read('AGENTS.md')
  const { code, out } = jverb('write')
  assert.equal(code, 0)
  assert.deepEqual(out.written, [])
  assert.equal(out.state, 'current')
  assert.equal(read('AGENTS.md'), before)
})

test('a remove with no block anywhere writes nothing, exits 0 and says so', () => {
  put('AGENTS.md', '# Agents\n')
  const { code, out } = jverb('remove')
  assert.equal(code, 0)
  assert.deepEqual(out.written, [])
  assert.equal(out.state, 'absent')
  assert.equal(read('AGENTS.md'), '# Agents\n')
})

test('a write outside a project root creates nothing and exits 1 with not-a-project-root', () => {
  const bare = join(scratch, 'bare')
  mkdirSync(bare)
  const { code, out } = jverb('write', [], { cwd: bare })
  assert.equal(code, 1)
  assert.equal(out.errors[0].code, 'not-a-project-root')
  assert.equal(existsSync(join(bare, 'AGENTS.md')), false)
})

test('check --root .. from a subdirectory reads the project above', () => {
  put('AGENTS.md', '# Agents\n')
  mkdirSync(join(root, 'src'))
  const { code, out } = jverb('check', ['--root', '..'], { cwd: join(root, 'src') })
  assert.equal(code, 0)
  assert.equal(out.root, realpathSync(root))
  assert.equal(out.target, 'AGENTS.md')
  assert.equal(out.state, 'absent')
})

test('a missing word prints the four verbs, no object, and exits 1', () => {
  for (const args of [['agents-md'], ['agents-md', '--json']]) {
    const r = run(args)
    assert.equal(r.code, 1)
    const all = r.stdout + r.stderr
    for (const w of ['show', 'check', 'write', 'remove']) assert.ok(all.includes(w), `${w} missing from: ${all}`)
    assert.throws(() => JSON.parse(r.stdout))
  }
})

test('an unknown word prints the four verbs, no object, changes no file, and exits 1', () => {
  put('AGENTS.md', '# Agents\n')
  const r = run(['agents-md', 'install'])
  assert.equal(r.code, 1)
  const all = r.stdout + r.stderr
  for (const w of ['show', 'check', 'write', 'remove']) assert.ok(all.includes(w), `${w} missing from: ${all}`)
  assert.throws(() => JSON.parse(r.stdout))
  assert.equal(read('AGENTS.md'), '# Agents\n')
})

// PR #51: the user's own ~/.claude/CLAUDE.md must not be named as a file above the
// root. The home directory was read from HOME alone, and Windows sets no HOME, so
// there the line named the user's own file. Here `scratch` is the home directory
// and the project is the directory inside it.
test('the user\'s own .claude/CLAUDE.md is not named where HOME is unset and USERPROFILE names the home', () => {
  put('AGENTS.md', '# Agents\n')
  mkdirSync(join(scratch, '.claude'))
  writeFileSync(join(scratch, '.claude', 'CLAUDE.md'), '# user\n')
  const above = r => r.stdout.split('\n').filter(l => l.includes('is in a directory above the root'))

  const noHome = { ...process.env, USERPROFILE: scratch }
  delete noHome.HOME
  const quiet = verb('check', [], { env: noHome })
  assert.equal(quiet.code, 0)
  assert.deepEqual(above(quiet), [])

  // The same file under a directory that is nobody's home is named.
  const elsewhere = { ...process.env, HOME: join(scratch, 'not-home') }
  delete elsewhere.USERPROFILE
  const named = above(verb('check', [], { env: elsewhere }))
  assert.equal(named.length, 1)
  assert.ok(named[0].includes('CLAUDE.md'), named[0])
})
