// `lib/instruction-file.mjs` (change `offer-a-workflow-block-for-agents-md`, specs
// `instruction-file/target` and `instruction-file/workflow-block`, design §2 to
// §10): the fixed workflow block, where it goes, how a file is rewritten, and the
// three entry functions the `interlock agents-md` verbs call.
//
// The contract these tests pin. The module does not exist yet; task 2.1 lands it.
//
// Constant:
//
//   BLOCK_TEXT                  the whole block, BEGIN line to END line, lines joined by
//                               a bare line feed, no final line break. Its first line is
//                               `<!-- BEGIN interlock:workflow -->`, its last line is
//                               `<!-- END interlock:workflow -->`, its second line is a
//                               heading.
//
// Pure text functions (no file is read):
//
//   blockState(text, blockText = BLOCK_TEXT)
//                               -> { state, lines }. `state` is one of 'absent', 'current',
//                               'differs', 'broken', 'open-fence'. `lines` holds 1-based
//                               line numbers: [] for absent; [begin, end] for current and
//                               differs; every marker line, in file order, for broken; the
//                               one line that opened the fence for open-fence. Markers match
//                               a line once spaces, tabs and a trailing carriage return are
//                               dropped. A line of three or more backticks or tildes opens a
//                               fence that a line of the same character, at least as long,
//                               closes; markers inside a fence are text. open-fence is
//                               answered only when the text holds no block.
//   addBlock(text, blockText = BLOCK_TEXT)
//                               -> text with the block added at the end, or replaced in
//                               place when text already holds one; the file's first line
//                               break decides the style (LF when it has none).
//   takeOutBlock(text)          -> text without the markers, the lines between them and the
//                               one empty line directly before BEGIN.
//   findImports(text)           -> the paths of `@` imports outside fenced code and outside
//                               a code span, as written, in order.
//
// The three entry functions never throw. Each takes (root, options) and returns one
// object holding exactly the keys root, target, reach, state, found, written, errors,
// version, lines (design §8):
//
//   checkInstructionFile(root, { version, text, ops })
//   writeInstructionFile(root, { version, text, ops })
//   removeInstructionFile(root, { version, text, ops })
//
//   version   the CLI version, echoed as `version`
//   text      the block text to write and compare against (default BLOCK_TEXT)
//   ops       overrides of the file operations, merged over the real ones. The tests use
//             three: `renameSync(from, to)`; `readFileSync(path)`, which every read of a
//             candidate's bytes goes through; and `chmodSync(path, mode)`, which the
//             rewrite calls on its temporary file with the original's mode after the
//             temporary file is written and before the re-read that precedes the rename.
//
// Wording the tests pin by token (a reword that keeps the token stays green):
//
//   INSTRUCTION FILE:        the target, its reach, and the root directory
//   WORKFLOW BLOCK:          the target's state; `absent` and `differs` name
//                            `interlock agents-md write`; `differs` names a hand edit, an
//                            older CLI and a newer CLI and the version passed in
//   a claude-only target     says an agent will "not see" the block that reads only AGENTS.md
//   an unpointed AGENTS.md   says it is "not imported" and names the line to add
//   no import found          says no import was "found in" the Claude file
//   no candidate             names AGENTS.md and says a CLAUDE.md "created first" would win
//   a project-less directory a check says a write "would be refused" there
//   a failed second file     says the file "still holds a block"
//   WORKFLOW BLOCK REMOVED:  names a file it left empty as "empty" and "kept"
//
// Every test builds its fixture project in a temporary directory outside this
// repository, with `git init` run in it unless the test is about a directory that is
// not a project root. A link case is skipped, with a stated reason, on a platform that
// refuses to create a link, and a mode case on a platform without file modes.

import { test, afterEach } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import {
  BLOCK_TEXT,
  addBlock,
  blockState,
  checkInstructionFile,
  findImports,
  removeInstructionFile,
  takeOutBlock,
  writeInstructionFile
} from '../../lib/instruction-file.mjs'
import { LIMITS } from '../../lib/limits.mjs'
import * as claudeEnv from '../../lib/host/claude-env.mjs'

const VERSION = '9.8.7-test'
const BEGIN = '<!-- BEGIN interlock:workflow -->'
const END = '<!-- END interlock:workflow -->'
const BLOCK_LINES = BLOCK_TEXT.split('\n')
const N = BLOCK_LINES.length
const CRLF = s => s.replace(/\n/g, '\r\n')
const TEMP = /^\.interlock-agents-md-.*\.tmp$/

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const made = []
afterEach(() => {
  while (made.length) rmSync(made.pop(), { recursive: true, force: true })
})

function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'agents-md-'))
  made.push(dir)
  return dir
}

function fill(dir, files) {
  for (const [rel, data] of Object.entries(files)) {
    const abs = join(dir, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, data)
  }
}

/** A project root: `git init` run in it, then `files` written. `git: false` skips the init. */
function project(files = {}, { git = true } = {}) {
  const dir = scratch()
  if (git) execFileSync('git', ['init', '-q'], { cwd: dir, stdio: 'ignore' })
  fill(dir, files)
  return dir
}

const bytes = (dir, rel) => readFileSync(join(dir, rel))
const text = (dir, rel) => bytes(dir, rel).toString('utf8')
const check = (dir, extra = {}) => checkInstructionFile(dir, { version: VERSION, ...extra })
const write = (dir, extra = {}) => writeInstructionFile(dir, { version: VERSION, ...extra })
const remove = (dir, extra = {}) => removeInstructionFile(dir, { version: VERSION, ...extra })
const withPrefix = (res, prefix) => res.lines.filter(l => l.startsWith(prefix))
const joined = res => res.lines.join('\n')

function link(dir, to, at) {
  try {
    symlinkSync(to, join(dir, at))
    return true
  } catch {
    return false
  }
}
const isLink = (dir, rel) => lstatSync(join(dir, rel)).isSymbolicLink()
const NO_LINK = 'this platform refuses to create a link'

/** Every file name under dir, skipping .git, that looks like this verb's temporary file. */
function leftovers(dir) {
  const found = []
  const walk = d => {
    for (const e of readdirSync(d, { withFileTypes: true })) {
      if (e.name === '.git') continue
      if (e.isDirectory()) walk(join(d, e.name))
      else if (TEMP.test(e.name)) found.push(join(d, e.name))
    }
  }
  walk(dir)
  return found
}

function failRename(nth, code = 'EACCES') {
  let calls = 0
  return {
    renameSync(from, to) {
      calls += 1
      if (calls === nth) throw Object.assign(new Error('rename refused'), { code })
      return renameSync(from, to)
    }
  }
}

/** A block with its last body line replaced, so it reads `differs`. */
const handEdited = () => [...BLOCK_LINES.slice(0, -2), 'a line edited by hand', END].join('\n')
/** A block with one more line, as a newer CLI might write it. */
const newer = () => [...BLOCK_LINES.slice(0, -1), '- a line a newer CLI added', END].join('\n')

const KEYS = ['errors', 'found', 'lines', 'reach', 'root', 'state', 'target', 'version', 'written']

function assertShape(res, root) {
  assert.deepEqual(Object.keys(res).sort(), KEYS)
  assert.equal(res.version, VERSION)
  assert.ok(Array.isArray(res.lines) && res.lines.every(l => typeof l === 'string' && !/[\r\n]/.test(l)), 'lines are one-line strings')
  if (root) assert.equal(res.root, realpathSync(root))
}

// ---------------------------------------------------------------------------
// The block text
// ---------------------------------------------------------------------------

test('the block is one marked pair with its heading inside', () => {
  assert.equal(BLOCK_LINES[0], BEGIN)
  assert.equal(BLOCK_LINES[N - 1], END)
  assert.match(BLOCK_LINES[1], /^#{1,6} \S/)
  assert.equal(BLOCK_LINES.filter(l => l === BEGIN).length, 1)
  assert.equal(BLOCK_LINES.filter(l => l === END).length, 1)
  assert.doesNotMatch(BLOCK_TEXT, /OPENSPEC:|interlock:testing/)
  assert.ok(!BLOCK_TEXT.endsWith('\n'))
})

test('the block names where the work lives and how a change starts', () => {
  for (const token of ['openspec/specs/', 'openspec/changes/', '/interlock:spec', '/interlock:ship', 'archive']) {
    assert.ok(BLOCK_TEXT.includes(token), `holds ${token}`)
  }
  assert.match(BLOCK_TEXT.replace(/openspec\/(specs|changes)\//g, ''), /openspec/, 'names openspec outside a path')
  assert.match(BLOCK_TEXT, /without the plugin/i)
  assert.match(BLOCK_TEXT, /one task/i, 'a line for an agent handed one task')
})

test('the block holds no digit, no emphasis word, no fence and no test command', () => {
  assert.doesNotMatch(BLOCK_TEXT, /\d/)
  assert.doesNotMatch(BLOCK_TEXT, /\b(IMPORTANT|MUST|NEVER|ALWAYS)\b/)
  assert.doesNotMatch(BLOCK_TEXT, /test/i)
  assert.ok(BLOCK_LINES.every(l => !/^\s*(`{3,}|~{3,})/.test(l)), 'no line begins with a code fence')
})

test('the block is within the line bound interlock limits publishes', () => {
  assert.equal(typeof LIMITS.maxWorkflowBlockLines, 'number')
  assert.ok(N <= LIMITS.maxWorkflowBlockLines, `${N} lines against ${LIMITS.maxWorkflowBlockLines}`)
})

// ---------------------------------------------------------------------------
// Pure text functions
// ---------------------------------------------------------------------------

test('blockState: absent, current and differs, with the marker lines', () => {
  assert.deepEqual(blockState('# a\n'), { state: 'absent', lines: [] })
  assert.deepEqual(blockState(''), { state: 'absent', lines: [] })
  assert.deepEqual(blockState(`# a\n\n${BLOCK_TEXT}\n`), { state: 'current', lines: [3, 2 + N] })
  assert.deepEqual(blockState(`# a\n\n${handEdited()}\n`), { state: 'differs', lines: [3, 2 + N] })
  assert.equal(blockState(`# a\n\n${newer()}\n`).state, 'differs')
})

test('blockState: line endings, spaces and tabs around a marker do not count as a difference', () => {
  assert.equal(blockState(CRLF(`# a\n\n${BLOCK_TEXT}\n`)).state, 'current')
  const padded = BLOCK_TEXT.replace(BEGIN, `${BEGIN}  `).replace(END, `\t${END} \t`)
  assert.equal(blockState(`# a\n\n${padded}\n`).state, 'current')
})

test('blockState: a custom block text is the reference', () => {
  const other = [BEGIN, '## Other', END].join('\n')
  assert.equal(blockState(`${other}\n`, other).state, 'current')
  assert.equal(blockState(`${BLOCK_TEXT}\n`, other).state, 'differs')
})

test('blockState: markers that do not pair are broken, with every marker line', () => {
  const filler = Array.from({ length: 11 }, (_, i) => `line ${i + 1}`).join('\n')
  assert.deepEqual(blockState(`${filler}\n${BEGIN}\ntext\n`), { state: 'broken', lines: [12] })
  assert.deepEqual(blockState(`x\n${END}\n`), { state: 'broken', lines: [2] })
  assert.deepEqual(blockState(`x\n${END}\n${BEGIN}\n`), { state: 'broken', lines: [2, 3] })
  const two = `a\n${BLOCK_TEXT}\n${BLOCK_TEXT}\n`
  assert.deepEqual(blockState(two), { state: 'broken', lines: [2, 1 + N, 2 + N, 1 + 2 * N] })
})

test('blockState: markers shown inside a fenced code block are text', () => {
  assert.deepEqual(blockState(`# a\n\n\`\`\`md\n${BLOCK_TEXT}\n\`\`\`\n`), { state: 'absent', lines: [] })
  assert.deepEqual(blockState(`~~~\n${BLOCK_TEXT}\n~~~\n`), { state: 'absent', lines: [] })
  assert.equal(blockState(`\`\`\`\n${BEGIN}\n\`\`\`\n`).state, 'absent', 'a lone marker in a fence is not broken either')
})

test('blockState: a file with no block that ends inside a fence is open-fence, naming the opening line', () => {
  assert.deepEqual(blockState('l1\nl2\nl3\nl4\n```sh\nx\n'), { state: 'open-fence', lines: [5] })
  assert.deepEqual(blockState('````\ncode\n```\n'), { state: 'open-fence', lines: [1] }, 'a shorter fence does not close a longer one')
  assert.deepEqual(blockState('~~~\ncode\n```\n'), { state: 'open-fence', lines: [1] }, 'another character does not close it')
  assert.deepEqual(blockState('a\n```\nx\n```\n'), { state: 'absent', lines: [] })
  assert.equal(blockState(`${BLOCK_TEXT}\n\`\`\`\nx\n`).state, 'current', 'a file that holds a block is never open-fence')
})

test('addBlock: appends after exactly one empty line, whatever the file ended with', () => {
  assert.equal(addBlock('a\n'), `a\n\n${BLOCK_TEXT}\n`)
  assert.equal(addBlock('a'), `a\n\n${BLOCK_TEXT}\n`)
  assert.equal(addBlock('a\n\n\n'), `a\n\n\n\n${BLOCK_TEXT}\n`)
  assert.equal(addBlock(''), `${BLOCK_TEXT}\n`)
})

test('addBlock: keeps the file CRLF, and replaces a block in place', () => {
  assert.equal(addBlock('a\r\nb\r\n'), `a\r\nb\r\n\r\n${CRLF(BLOCK_TEXT)}\r\n`)
  assert.equal(addBlock(`top\n\n${handEdited()}\nbottom\n`), `top\n\n${BLOCK_TEXT}\nbottom\n`)
  assert.equal(addBlock(`top\r\n\r\n${CRLF(handEdited())}\r\nbottom\r\n`), `top\r\n\r\n${CRLF(BLOCK_TEXT)}\r\nbottom\r\n`)
  const other = [BEGIN, '## Other', END].join('\n')
  assert.equal(addBlock('a\n', other), `a\n\n${other}\n`)
})

test('takeOutBlock: undoes addBlock for a file that ended in one line break, in empty lines, and for an empty file', () => {
  for (const original of ['a\nb\n', 'a\n\n\n', '', '\n']) {
    assert.equal(takeOutBlock(addBlock(original)), original, JSON.stringify(original))
  }
  assert.equal(takeOutBlock(addBlock('a\nb')), 'a\nb\n', 'a last line with no break keeps the one the write added')
  assert.equal(takeOutBlock(`x\n\n${BLOCK_TEXT}\nrest\n`), 'x\nrest\n')
  assert.equal(takeOutBlock(CRLF(`x\n\n${BLOCK_TEXT}\n`)), 'x\r\n')
  assert.equal(takeOutBlock('no block here\n'), 'no block here\n')
})

test('findImports: reads @ paths outside fenced code and code spans', () => {
  assert.deepEqual(findImports('@AGENTS.md\n'), ['AGENTS.md'])
  assert.deepEqual(findImports('See @../AGENTS.md for more\n'), ['../AGENTS.md'])
  assert.deepEqual(findImports('```\n@AGENTS.md\n```\n'), [])
  assert.deepEqual(findImports('use `@AGENTS.md` here\n'), [])
  assert.deepEqual(findImports('`@a.md` and @b.md\n'), ['b.md'])
  assert.deepEqual(findImports('plain text\n'), [])
})

// ---------------------------------------------------------------------------
// The target rule
// ---------------------------------------------------------------------------

function targetOf(files, opts) {
  const dir = project(files, opts)
  const res = check(dir)
  assertShape(res, dir)
  assert.deepEqual(res.errors, [], 'no refusal')
  return { dir, res, target: res.target, reach: res.reach }
}

test('target: the six rows of the table', () => {
  assert.deepEqual(
    (({ target, reach }) => ({ target, reach }))(targetOf({ 'AGENTS.md': '# a\n' })),
    { target: 'AGENTS.md', reach: 'shared' },
    'AGENTS.md alone'
  )
  assert.deepEqual(
    (({ target, reach }) => ({ target, reach }))(targetOf({ 'AGENTS.md': '# a\n', 'CLAUDE.md': '@AGENTS.md\n' })),
    { target: 'AGENTS.md', reach: 'shared' },
    'a Claude file that imports it'
  )
  assert.deepEqual(
    (({ target, reach }) => ({ target, reach }))(targetOf({ 'AGENTS.md': '# a\n', 'CLAUDE.md': '# c\n' })),
    { target: 'CLAUDE.md', reach: 'claude-only' },
    'AGENTS.md that nothing points at'
  )
  assert.deepEqual(
    (({ target, reach }) => ({ target, reach }))(targetOf({ 'CLAUDE.md': '# c\n' })),
    { target: 'CLAUDE.md', reach: 'claude-only' },
    'a Claude file alone'
  )
  const none = targetOf({})
  assert.deepEqual({ target: none.target, reach: none.reach, found: none.res.found }, { target: 'AGENTS.md', reach: 'shared', found: [] }, 'no candidate')
  assert.equal(existsSync(join(none.dir, 'AGENTS.md')), false, 'a check creates nothing')
})

test('target: the same real path is the shared file, whichever name is the link', t => {
  const a = project({ 'AGENTS.md': '# a\n' })
  if (!link(a, 'AGENTS.md', 'CLAUDE.md')) return t.skip(NO_LINK)
  const resA = check(a)
  assert.deepEqual([resA.target, resA.reach], ['AGENTS.md', 'shared'])
  assert.equal(resA.found.length, 1, 'listed once')
  assert.equal(resA.found[0].path, 'AGENTS.md')
  assert.doesNotMatch(joined(resA), /import/i, 'no import is named as missing')

  const b = project({ 'CLAUDE.md': '# c\n' })
  link(b, 'CLAUDE.md', 'AGENTS.md')
  const resB = check(b)
  assert.deepEqual([resB.target, resB.reach], ['AGENTS.md', 'shared'])
  assert.equal(resB.found.length, 1)
  assert.equal(resB.found[0].path, 'AGENTS.md', 'named AGENTS.md although it is the link')
  assert.doesNotMatch(joined(resB), /import/i)
})

test('target: a root CLAUDE.md is chosen before .claude/CLAUDE.md', () => {
  const { target, reach } = targetOf({ 'CLAUDE.md': '# c\n', '.claude/CLAUDE.md': '# d\n' })
  assert.deepEqual([target, reach], ['CLAUDE.md', 'claude-only'])
  const lone = targetOf({ '.claude/CLAUDE.md': '# d\n' })
  assert.deepEqual([lone.target, lone.reach], ['.claude/CLAUDE.md', 'claude-only'])
})

test('target: an import is resolved from the directory of the file that holds it', () => {
  const up = targetOf({ '.claude/CLAUDE.md': '@../AGENTS.md\n', 'AGENTS.md': '# a\n' })
  assert.deepEqual([up.target, up.reach], ['AGENTS.md', 'shared'])
  const wrong = targetOf({ '.claude/CLAUDE.md': '@AGENTS.md\n', 'AGENTS.md': '# a\n' })
  assert.deepEqual([wrong.target, wrong.reach], ['.claude/CLAUDE.md', 'claude-only'], 'that names .claude/AGENTS.md')
  const either = targetOf({ 'CLAUDE.md': '# c\n', '.claude/CLAUDE.md': '@../AGENTS.md\n', 'AGENTS.md': '# a\n' })
  assert.deepEqual([either.target, either.reach], ['AGENTS.md', 'shared'], 'either Claude file importing it is enough')
})

test('target: an import in a fenced block, in a code span or behind a third file does not count', () => {
  const fenced = targetOf({ 'CLAUDE.md': '# c\n\n```\n@AGENTS.md\n```\n', 'AGENTS.md': '# a\n' })
  assert.deepEqual([fenced.target, fenced.reach], ['CLAUDE.md', 'claude-only'])
  const span = targetOf({ 'CLAUDE.md': 'The shared file is `@AGENTS.md` here.\n', 'AGENTS.md': '# a\n' })
  assert.deepEqual([span.target, span.reach], ['CLAUDE.md', 'claude-only'])
  const chain = targetOf({ 'CLAUDE.md': '@docs/rules.md\n', 'docs/rules.md': '@../AGENTS.md\n', 'AGENTS.md': '# a\n' })
  assert.deepEqual([chain.target, chain.reach], ['CLAUDE.md', 'claude-only'])
  assert.match(joined(chain.res), /no import[^\n]*found in[^\n]*CLAUDE\.md/i, 'says none was found in, not that none exists')
})

test('who reads the target: an INSTRUCTION FILE line, who misses a claude-only block, and the import line to add', () => {
  const { res } = targetOf({ 'CLAUDE.md': '# c\n' })
  const line = withPrefix(res, 'INSTRUCTION FILE:')
  assert.equal(line.length, 1)
  assert.ok(line[0].includes('CLAUDE.md') && line[0].includes('claude-only'))
  assert.ok(res.lines.some(l => l.includes('AGENTS.md') && /not see/i.test(l)), 'an agent that reads only AGENTS.md will not see the block')

  const both = targetOf({ 'CLAUDE.md': '# c\n', 'AGENTS.md': '# a\n' }).res
  assert.match(joined(both), /not imported/i)
  assert.ok(joined(both).includes('@AGENTS.md'))

  const nested = targetOf({ '.claude/CLAUDE.md': '# d\n', 'AGENTS.md': '# a\n' }).res
  assert.ok(joined(nested).includes('@../AGENTS.md'), 'spelled from the Claude file')
  assert.ok(!joined(nested).includes('@AGENTS.md'), 'and no line that would name .claude/AGENTS.md')
})

test('a shared target with no Claude file names the Claude Code version, and CLAUDE.local.md', () => {
  assert.equal(claudeEnv.AGENTS_MD_MIN_HOST_VERSION, '2.1.277')
  const lone = targetOf({ 'AGENTS.md': '# a\n' }).res
  assert.ok(lone.lines.some(l => l.includes(claudeEnv.AGENTS_MD_MIN_HOST_VERSION)), 'the version from which AGENTS.md alone is read')

  const files = { 'AGENTS.md': '# a\n', 'CLAUDE.local.md': 'mine\n' }
  const { dir, res } = targetOf(files)
  assert.equal(res.reach, 'shared')
  assert.ok(res.lines.some(l => l.includes('CLAUDE.local.md')), 'says CLAUDE.local.md stops Claude Code reading AGENTS.md')
  const written = write(dir)
  assert.deepEqual(written.errors, [])
  assert.equal(text(dir, 'CLAUDE.local.md'), 'mine\n', 'never written')
  assert.equal(existsSync(join(dir, 'CLAUDE.md')), false)
  assert.equal(existsSync(join(dir, '.claude')), false)
})

test('with no candidate a check names AGENTS.md and the create-a-Claude-file-first move, and writes nothing', () => {
  const { dir, res } = targetOf({})
  assert.ok(res.lines.some(l => l.includes('AGENTS.md')))
  assert.ok(res.lines.some(l => l.includes('CLAUDE.md') && /created first/i.test(l)))
  assert.deepEqual(readdirSync(dir).filter(n => n !== '.git'), [])
})

// ---------------------------------------------------------------------------
// One real path is one file
// ---------------------------------------------------------------------------

function linkedPair(name) {
  // name 'claude-links' makes CLAUDE.md the link; 'agents-links' makes AGENTS.md the link.
  const dir = project(name === 'claude-links' ? { 'AGENTS.md': '# shared\n' } : { 'CLAUDE.md': '# shared\n' })
  const ok = name === 'claude-links' ? link(dir, 'AGENTS.md', 'CLAUDE.md') : link(dir, 'CLAUDE.md', 'AGENTS.md')
  return { dir, ok, real: name === 'claude-links' ? 'AGENTS.md' : 'CLAUDE.md', at: name === 'claude-links' ? 'CLAUDE.md' : 'AGENTS.md' }
}

for (const name of ['claude-links', 'agents-links']) {
  test(`one real path (${name}): written twice, nothing changes the second time and no ELSEWHERE line appears`, t => {
    const { dir, ok, real, at } = linkedPair(name)
    if (!ok) return t.skip(NO_LINK)
    const first = write(dir)
    assertShape(first, dir)
    assert.deepEqual(first.errors, [])
    assert.deepEqual([first.target, first.state, first.written], ['AGENTS.md', 'current', ['AGENTS.md']])
    assert.equal(blockState(text(dir, real)).state, 'current')

    const old = new Date('2001-01-01T00:00:00Z')
    utimesSync(join(dir, real), old, old)
    const before = bytes(dir, real)
    const second = write(dir)
    assert.deepEqual(second.written, [])
    assert.ok(bytes(dir, real).equals(before), 'bytes unchanged')
    assert.equal(statSync(join(dir, real)).mtimeMs, old.getTime(), 'modification time unchanged')
    assert.equal(isLink(dir, at), true, 'still a link')
    assert.ok(/current/.test(joined(second)))

    const after = check(dir)
    assert.equal(after.state, 'current')
    assert.deepEqual(withPrefix(after, 'WORKFLOW BLOCK ELSEWHERE:'), [])
    assert.equal(after.found.length, 1, 'listed once')
  })
}

test('one real path: a remove through the link rewrites the file once and names it once', t => {
  const dir = project({ 'AGENTS.md': `# a\n\n${BLOCK_TEXT}\n` })
  if (!link(dir, 'AGENTS.md', 'CLAUDE.md')) return t.skip(NO_LINK)
  const res = remove(dir)
  assert.deepEqual(res.errors, [])
  assert.deepEqual(res.written, ['AGENTS.md'])
  assert.doesNotMatch(text(dir, 'AGENTS.md'), /interlock:workflow/)
  assert.equal(isLink(dir, 'CLAUDE.md'), true)
  assert.equal(res.state, 'absent')
})

// ---------------------------------------------------------------------------
// The root
// ---------------------------------------------------------------------------

test('root: a write in a subdirectory with no candidate is refused, and a check there says so and succeeds', () => {
  const dir = project({ 'CLAUDE.md': '# c\n' })
  mkdirSync(join(dir, 'src'))
  const sub = join(dir, 'src')
  const refused = write(sub)
  assertShape(refused, sub)
  assert.deepEqual(refused.errors.map(e => e.code), ['not-a-project-root'])
  assert.equal(existsSync(join(sub, 'AGENTS.md')), false)
  assert.equal(text(dir, 'CLAUDE.md'), '# c\n')
  const line = withPrefix(refused, 'WORKFLOW BLOCK NOT WRITTEN:')
  assert.equal(line.length, 1)
  assert.ok(line[0].includes('src') && line[0].includes('--root'), 'names the directory and --root')

  const seen = check(sub)
  assert.deepEqual(seen.errors, [], 'a check exits 0')
  assert.ok(joined(seen).includes('src'))
  assert.match(joined(seen), /would be refused/i)
  assert.equal(existsSync(join(sub, 'AGENTS.md')), false)
})

test('root: a directory with neither .git nor openspec/ is refused; one with openspec/ is a root', () => {
  const bare = project({}, { git: false })
  const refused = write(bare)
  assert.deepEqual(refused.errors.map(e => e.code), ['not-a-project-root'])
  assert.deepEqual(readdirSync(bare), [])

  const spec = project({}, { git: false })
  mkdirSync(join(spec, 'openspec'))
  const ok = write(spec)
  assert.deepEqual(ok.errors, [])
  assert.equal(text(spec, 'AGENTS.md'), `${BLOCK_TEXT}\n`)
})

test('root: a root passed through a link is read as the project, and no candidate reads as outside-root', t => {
  const dir = project({ 'AGENTS.md': '# a\n' })
  const via = scratch()
  try {
    symlinkSync(dir, join(via, 'project'))
  } catch {
    return t.skip(NO_LINK)
  }
  const res = check(join(via, 'project'))
  assertShape(res)
  assert.equal(res.root, realpathSync(dir))
  assert.deepEqual(res.errors, [])
  assert.deepEqual(res.found.map(f => f.path), ['AGENTS.md'])
})

test('root: a write with no candidate in a project root creates AGENTS.md and nothing else', () => {
  const dir = project({})
  const res = write(dir)
  assertShape(res, dir)
  assert.deepEqual(res.errors, [])
  assert.deepEqual(res.written, ['AGENTS.md'])
  assert.equal(text(dir, 'AGENTS.md'), `${BLOCK_TEXT}\n`)
  assert.deepEqual(readdirSync(dir).filter(n => n !== '.git'), ['AGENTS.md'])
})

test('root: no verb creates a Claude file beside a shared file', () => {
  const dir = project({ 'AGENTS.md': '# a\n' })
  for (const run of [check, write, remove]) run(dir)
  assert.equal(existsSync(join(dir, 'CLAUDE.md')), false)
  assert.equal(existsSync(join(dir, '.claude')), false)
})

// ---------------------------------------------------------------------------
// The check
// ---------------------------------------------------------------------------

test('check: absent names the write command and changes nothing', () => {
  const dir = project({ 'CLAUDE.md': '# c\n' })
  const res = check(dir)
  assertShape(res, dir)
  assert.equal(res.state, 'absent')
  const line = withPrefix(res, 'WORKFLOW BLOCK:')
  assert.equal(line.length, 1)
  assert.ok(line[0].includes('absent') && line[0].includes('interlock agents-md write'))
  assert.deepEqual(res.errors, [])
  assert.deepEqual(res.written, [])
  assert.equal(text(dir, 'CLAUDE.md'), '# c\n')
})

test('check: current names no command', () => {
  const dir = project({ 'CLAUDE.md': `# c\n\n${BLOCK_TEXT}\n` })
  const res = check(dir)
  assert.equal(res.state, 'current')
  const line = withPrefix(res, 'WORKFLOW BLOCK:')
  assert.ok(line.length === 1 && line[0].includes('current') && !line[0].includes('interlock agents-md write'))
})

test('check: differs names the write command, a hand edit, an older CLI, a newer CLI and the version', () => {
  for (const edited of [handEdited(), newer()]) {
    const dir = project({ 'AGENTS.md': `# a\n\n${edited}\n` })
    const res = check(dir)
    assert.equal(res.state, 'differs')
    const line = withPrefix(res, 'WORKFLOW BLOCK:').join(' ')
    assert.ok(line.includes('differs') && line.includes('interlock agents-md write'))
    assert.match(line, /hand/i)
    assert.match(line, /older/i)
    assert.match(line, /newer/i)
    assert.ok(line.includes(VERSION))
    assert.equal(res.version, VERSION)
    assert.deepEqual(res.errors, [])
  }
})

test('check: a CRLF file whose block equals the text is current', () => {
  const dir = project({ 'AGENTS.md': CRLF(`# a\n\n${BLOCK_TEXT}\n`) })
  assert.equal(check(dir).state, 'current')
})

test('check: a marker pair shown in a code fence is absent, not broken', () => {
  const dir = project({ 'AGENTS.md': `# a\n\n\`\`\`md\n${BLOCK_TEXT}\n\`\`\`\n` })
  const res = check(dir)
  assert.equal(res.state, 'absent')
  assert.deepEqual(withPrefix(res, 'WORKFLOW BLOCK BROKEN:'), [])
  assert.deepEqual(res.errors, [])
})

test('check: a file that ends inside an open fence is refused, naming the opening line', () => {
  const body = 'l1\nl2\nl3\nl4\n```sh\nx\n'
  const dir = project({ 'AGENTS.md': body })
  const res = check(dir)
  assert.equal(res.state, 'open-fence')
  assert.deepEqual(res.errors.map(e => e.code), ['open-fence'])
  assert.equal(res.errors[0].path, 'AGENTS.md')
  assert.match(res.errors[0].message, /\b5\b/)
})

test('check: a candidate that cannot be read leaves the target, reach and state null', () => {
  const dir = project({})
  mkdirSync(join(dir, 'AGENTS.md'))
  const res = check(dir)
  assertShape(res, dir)
  assert.deepEqual([res.target, res.reach, res.state], [null, null, null])
  assert.equal(res.errors.length, 1)
  assert.equal(res.errors[0].code, 'unreadable')
  assert.equal(res.errors[0].path, 'AGENTS.md')
  assert.match(res.errors[0].message, /EISDIR/)
  const line = withPrefix(res, 'INSTRUCTION FILE NOT READ:')
  assert.ok(line.length === 1 && line[0].includes('AGENTS.md') && line[0].includes('EISDIR'))
})

test('check: a block in a file that is not the target is reported as elsewhere', () => {
  const dir = project({ 'CLAUDE.md': `# c\n@AGENTS.md\n\n${BLOCK_TEXT}\n`, 'AGENTS.md': '# a\n' })
  const res = check(dir)
  assert.deepEqual([res.target, res.state], ['AGENTS.md', 'absent'])
  assert.deepEqual(res.errors, [])
  const line = withPrefix(res, 'WORKFLOW BLOCK ELSEWHERE:')
  assert.ok(line.length === 1 && line[0].includes('CLAUDE.md'))
  assert.deepEqual(res.found.map(f => [f.path, f.state]).sort(), [['AGENTS.md', 'absent'], ['CLAUDE.md', 'current']])
})

// ---------------------------------------------------------------------------
// The write
// ---------------------------------------------------------------------------

test('write: a block added to an existing file leaves the lines before it byte for byte and follows one empty line', () => {
  const lines = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'
  const dir = project({ 'AGENTS.md': lines })
  const res = write(dir)
  assertShape(res, dir)
  assert.deepEqual(res.errors, [])
  assert.equal(text(dir, 'AGENTS.md'), `${lines}\n${BLOCK_TEXT}\n`)
  assert.deepEqual([res.state, res.written, res.target], ['current', ['AGENTS.md'], 'AGENTS.md'])
  const line = withPrefix(res, 'WORKFLOW BLOCK WRITTEN:')
  assert.ok(line.length === 1 && line[0].includes('AGENTS.md'))
  assert.equal(check(dir).state, 'current')
})

test('write: one BEGIN and one END, each alone on its line, with the heading between', () => {
  const dir = project({ 'CLAUDE.md': '# c\n' })
  write(dir)
  const lines = text(dir, 'CLAUDE.md').split('\n')
  assert.equal(lines.filter(l => l === BEGIN).length, 1)
  assert.equal(lines.filter(l => l === END).length, 1)
  const b = lines.indexOf(BEGIN)
  assert.ok(b < lines.indexOf(END))
  assert.match(lines[b + 1], /^#{1,6} \S/)
})

test('write: a differing block is replaced in place, the text above and below kept', () => {
  const dir = project({ 'AGENTS.md': `top\n\n${handEdited()}\nbottom\n` })
  const res = write(dir)
  assert.deepEqual(res.errors, [])
  assert.equal(text(dir, 'AGENTS.md'), `top\n\n${BLOCK_TEXT}\nbottom\n`)
  assert.equal(res.state, 'current')
})

test('write: a file that ends in two empty lines gets exactly three before BEGIN', () => {
  const dir = project({ 'AGENTS.md': 'last\n\n\n' })
  write(dir)
  assert.equal(text(dir, 'AGENTS.md'), `last\n\n\n\n${BLOCK_TEXT}\n`)
})

test('write: two projects with different files get the same text between the markers', () => {
  const pick = s => s.split('\n').slice(s.split('\n').indexOf(BEGIN), s.split('\n').indexOf(END) + 1)
  const one = project({ 'AGENTS.md': '# Rust service\ncargo build\n' })
  const two = project({ 'AGENTS.md': '# A web app\nnpm start\n' })
  write(one)
  write(two)
  assert.deepEqual(pick(text(one, 'AGENTS.md')), pick(text(two, 'AGENTS.md')))
  assert.deepEqual(pick(text(one, 'AGENTS.md')), BLOCK_LINES)
})

test('write: a block that is already current changes nothing and says so', () => {
  const dir = project({ 'AGENTS.md': `# a\n\n${BLOCK_TEXT}\n` })
  const old = new Date('2001-01-01T00:00:00Z')
  utimesSync(join(dir, 'AGENTS.md'), old, old)
  const res = write(dir)
  assert.deepEqual(res.errors, [])
  assert.deepEqual(res.written, [])
  assert.equal(res.state, 'current')
  assert.match(joined(res), /current/)
  assert.equal(statSync(join(dir, 'AGENTS.md')).mtimeMs, old.getTime())
})

test('write: a text over the published bound is refused and nothing is written', () => {
  const bound = LIMITS.maxWorkflowBlockLines
  assert.equal(typeof bound, 'number')
  const long = [BEGIN, '## Too long', ...Array.from({ length: bound }, (_, i) => `- row ${i}`), END].join('\n')
  const count = long.split('\n').length
  const dir = project({})
  const res = write(dir, { text: long })
  assert.deepEqual(res.errors.map(e => e.code), ['over-bound'])
  assert.ok(res.errors[0].message.includes(String(count)) && res.errors[0].message.includes(String(bound)), 'names the count and the bound')
  assert.deepEqual(readdirSync(dir).filter(n => n !== '.git'), [])
  const withFile = project({ 'AGENTS.md': '# a\n' })
  write(withFile, { text: long })
  assert.equal(text(withFile, 'AGENTS.md'), '# a\n')
})

test('write: a file that ends inside an open fence is refused, naming the line, and not changed', () => {
  const body = 'l1\nl2\nl3\nl4\n```sh\nx\n'
  const dir = project({ 'AGENTS.md': body })
  const res = write(dir)
  assert.deepEqual(res.errors.map(e => e.code), ['open-fence'])
  assert.equal(text(dir, 'AGENTS.md'), body)
  const line = withPrefix(res, 'WORKFLOW BLOCK NOT WRITTEN:')
  assert.ok(line.length === 1 && line[0].includes('AGENTS.md') && /\b5\b/.test(line[0]))
  assert.deepEqual(res.written, [])
})

// ---------------------------------------------------------------------------
// Bytes
// ---------------------------------------------------------------------------

test('bytes: LF, CRLF and a byte-order mark are kept outside the markers', () => {
  const lf = project({ 'AGENTS.md': 'a\nb\n' })
  write(lf)
  assert.ok(bytes(lf, 'AGENTS.md').subarray(0, 4).equals(Buffer.from('a\nb\n')))
  assert.doesNotMatch(text(lf, 'AGENTS.md'), /\r/)

  const crlf = project({ 'AGENTS.md': 'a\r\nb\r\n' })
  write(crlf)
  const out = text(crlf, 'AGENTS.md')
  assert.ok(out.startsWith('a\r\nb\r\n'))
  assert.doesNotMatch(out, /[^\r]\n/, 'every line, the block included, ends in CRLF')
  assert.equal(check(crlf).state, 'current')

  const bom = project({ 'AGENTS.md': Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\n')]) })
  write(bom)
  assert.ok(bytes(bom, 'AGENTS.md').subarray(0, 5).equals(Buffer.from([0xef, 0xbb, 0xbf, 0x61, 0x0a])))
  assert.equal(check(bom).state, 'current')
  remove(bom)
  assert.ok(bytes(bom, 'AGENTS.md').equals(Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('a\n')])))
})

test('bytes: write then remove returns the original bytes', () => {
  for (const original of ['a\nb\n', 'a\n\n\n', '', 'a\r\nb\r\n']) {
    const dir = project({ 'AGENTS.md': original })
    assert.deepEqual(write(dir).errors, [])
    const res = remove(dir)
    assert.deepEqual(res.errors, [])
    assert.ok(bytes(dir, 'AGENTS.md').equals(Buffer.from(original)), JSON.stringify(original))
  }
})

test('bytes: an empty file gets the block alone, and comes back empty and kept', () => {
  const dir = project({ 'AGENTS.md': '' })
  write(dir)
  assert.equal(text(dir, 'AGENTS.md'), `${BLOCK_TEXT}\n`)
  const res = remove(dir)
  assert.equal(existsSync(join(dir, 'AGENTS.md')), true)
  assert.equal(text(dir, 'AGENTS.md'), '')
  const line = withPrefix(res, 'WORKFLOW BLOCK REMOVED:').join(' ')
  assert.ok(line.includes('AGENTS.md') && /empty/i.test(line) && /kept/i.test(line), 'says the empty file was kept')
})

test('bytes: a file the write created is left in place, empty, by the remove', () => {
  const dir = project({})
  write(dir)
  const res = remove(dir)
  assert.equal(statSync(join(dir, 'AGENTS.md')).size, 0)
  assert.match(joined(res), /empty/i)
})

test('bytes: a last line with no line break comes back with the one the write added', () => {
  const dir = project({ 'AGENTS.md': 'a\nlast' })
  write(dir)
  assert.equal(text(dir, 'AGENTS.md'), `a\nlast\n\n${BLOCK_TEXT}\n`)
  remove(dir)
  assert.equal(text(dir, 'AGENTS.md'), 'a\nlast\n')
})

test('bytes: a file that is not UTF-8 is unreadable with not-utf8, and its bytes are untouched', () => {
  const bad = Buffer.from([0x61, 0xff, 0x0a])
  const dir = project({ 'AGENTS.md': bad })
  const seen = check(dir)
  assert.deepEqual(seen.errors.map(e => [e.code, e.path]), [['unreadable', 'AGENTS.md']])
  assert.match(seen.errors[0].message, /not-utf8/)
  for (const run of [write, remove]) {
    const res = run(dir)
    assert.equal(res.errors[0].code, 'unreadable')
    assert.deepEqual(res.written, [])
  }
  assert.ok(bytes(dir, 'AGENTS.md').equals(bad))
})

// ---------------------------------------------------------------------------
// The rewrite
// ---------------------------------------------------------------------------

test('rewrite: a mode of 0600 is kept', t => {
  if (process.platform === 'win32') return t.skip('this platform has no file modes')
  const dir = project({ 'AGENTS.md': '# a\n' })
  chmodSync(join(dir, 'AGENTS.md'), 0o600)
  write(dir)
  assert.equal(statSync(join(dir, 'AGENTS.md')).mode & 0o777, 0o600)
  remove(dir)
  assert.equal(statSync(join(dir, 'AGENTS.md')).mode & 0o777, 0o600)
})

test('rewrite: a write and a remove leave no temporary file, and sweep one a killed run left', () => {
  const dir = project({ 'AGENTS.md': '# a\n' })
  const stale = '.interlock-agents-md-4242-deadbeef.tmp'
  writeFileSync(join(dir, stale), 'half a write')
  writeFileSync(join(dir, '.someone-elses.tmp'), 'not ours')
  write(dir)
  assert.deepEqual(leftovers(dir), [], 'swept by the write')
  assert.equal(existsSync(join(dir, '.someone-elses.tmp')), true, 'a file of another tool is left alone')

  writeFileSync(join(dir, stale), 'half a write')
  remove(dir)
  assert.deepEqual(leftovers(dir), [], 'swept by the remove')
})

test('rewrite: a change between the read and the rename is refused, kept, and leaves no temporary file', () => {
  const dir = project({ 'AGENTS.md': '# a\n' })
  const other = 'changed by another writer\n'
  const ops = {
    chmodSync(path, mode) {
      if (TEMP.test(path.split('/').pop())) writeFileSync(join(dir, 'AGENTS.md'), other)
      return chmodSync(path, mode)
    }
  }
  const res = write(dir, { ops })
  assert.deepEqual(res.errors.map(e => [e.code, e.path]), [['changed-during-write', 'AGENTS.md']])
  assert.equal(text(dir, 'AGENTS.md'), other)
  assert.deepEqual(leftovers(dir), [])
  const line = withPrefix(res, 'WORKFLOW BLOCK NOT WRITTEN:')
  assert.ok(line.length === 1 && line[0].includes('AGENTS.md'))
  assert.deepEqual(res.written, [])
})

test('rewrite: a failed rename names the file, keeps it, and leaves no temporary file', () => {
  const dir = project({ 'AGENTS.md': '# a\n' })
  const res = write(dir, { ops: failRename(1) })
  assert.deepEqual(res.errors.map(e => [e.code, e.path]), [['write-failed', 'AGENTS.md']])
  assert.match(res.errors[0].message, /EACCES/)
  assert.equal(text(dir, 'AGENTS.md'), '# a\n')
  assert.deepEqual(leftovers(dir), [])
})

// ---------------------------------------------------------------------------
// Links and refusals
// ---------------------------------------------------------------------------

test('links: a link inside the root is written through and is still a link', t => {
  const dir = project({ 'docs/agents-real.md': '# real\n' })
  if (!link(dir, 'docs/agents-real.md', 'AGENTS.md')) return t.skip(NO_LINK)
  const res = write(dir)
  assert.deepEqual(res.errors, [])
  assert.equal(isLink(dir, 'AGENTS.md'), true)
  assert.equal(text(dir, 'docs/agents-real.md'), `# real\n\n${BLOCK_TEXT}\n`)
  assert.deepEqual(res.found.map(f => [f.path, f.real]), [['AGENTS.md', 'docs/agents-real.md']])
})

test('links: a link out of the root is refused for every verb and nothing changes', t => {
  const outside = scratch()
  writeFileSync(join(outside, 'elsewhere.md'), '# outside\n')
  const dir = project({ 'CLAUDE.md': '# c\n' })
  if (!link(dir, join(outside, 'elsewhere.md'), 'AGENTS.md')) return t.skip(NO_LINK)
  for (const run of [check, write, remove]) {
    const res = run(dir)
    assertShape(res, dir)
    assert.equal(res.errors.length, 1)
    assert.deepEqual([res.errors[0].code, res.errors[0].path], ['outside-root', 'AGENTS.md'])
    assert.deepEqual(res.written, [])
    assert.deepEqual([res.target, res.reach, res.state], [null, null, null])
    assert.equal(withPrefix(res, 'INSTRUCTION FILE OUTSIDE ROOT:').length, 1)
  }
  assert.equal(text(outside, 'elsewhere.md'), '# outside\n')
  assert.equal(text(dir, 'CLAUDE.md'), '# c\n', 'the other candidate was never touched')
  assert.equal(isLink(dir, 'AGENTS.md'), true)
})

test('links: a line naming where a link points is one line, even if the name holds a line break', t => {
  const outside = scratch()
  const odd = join(outside, 'out\nside.md')
  writeFileSync(odd, '# outside\n')
  const dir = project({})
  if (!link(dir, odd, 'AGENTS.md')) return t.skip(NO_LINK)
  const res = check(dir)
  assertShape(res, dir)
  assert.equal(res.errors[0].code, 'outside-root')
  assert.ok(!/[\r\n]/.test(res.errors[0].message))
})

test('links: a dangling link is unreadable with ENOENT and nothing is created', t => {
  const dir = project({ 'CLAUDE.md': '# c\n' })
  if (!link(dir, 'no-such-file.md', 'AGENTS.md')) return t.skip(NO_LINK)
  for (const run of [check, write, remove]) {
    const res = run(dir)
    assert.deepEqual([res.errors[0].code, res.errors[0].path], ['unreadable', 'AGENTS.md'])
    assert.match(res.errors[0].message, /ENOENT/)
    assert.deepEqual(res.written, [])
  }
  assert.equal(existsSync(join(dir, 'no-such-file.md')), false)
  assert.equal(text(dir, 'CLAUDE.md'), '# c\n')
})

test('refusals: a directory named AGENTS.md stops write and remove before any file is touched', () => {
  const dir = project({ 'CLAUDE.md': '# c\n' })
  mkdirSync(join(dir, 'AGENTS.md'))
  for (const run of [write, remove]) {
    const res = run(dir)
    assert.equal(res.errors.length, 1)
    assert.deepEqual([res.errors[0].code, res.errors[0].path], ['unreadable', 'AGENTS.md'])
    assert.match(res.errors[0].message, /EISDIR/)
    assert.deepEqual([res.target, res.reach, res.state], [null, null, null])
    assert.deepEqual(res.written, [])
  }
  assert.equal(text(dir, 'CLAUDE.md'), '# c\n')
})

// ---------------------------------------------------------------------------
// Broken markers
// ---------------------------------------------------------------------------

test('broken: a BEGIN with no END refuses write, names the line, and changes nothing', () => {
  const body = Array.from({ length: 11 }, (_, i) => `line ${i + 1}`).join('\n') + `\n${BEGIN}\nmore\n`
  const dir = project({ 'AGENTS.md': body })
  for (const run of [check, write, remove]) {
    const res = run(dir)
    assert.deepEqual(res.errors.map(e => [e.code, e.path]), [['broken', 'AGENTS.md']])
    const line = withPrefix(res, 'WORKFLOW BLOCK BROKEN:')
    assert.ok(line.length === 1 && line[0].includes('AGENTS.md') && /\b12\b/.test(line[0]))
    assert.deepEqual(res.written, [])
  }
  assert.equal(text(dir, 'AGENTS.md'), body)
})

test('broken: two pairs in one file name both pairs and a remove removes neither', () => {
  const body = `a\n${BLOCK_TEXT}\n${BLOCK_TEXT}\n`
  const dir = project({ 'AGENTS.md': body })
  const res = remove(dir)
  assert.deepEqual(res.errors.map(e => e.code), ['broken'])
  const line = withPrefix(res, 'WORKFLOW BLOCK BROKEN:').join(' ')
  for (const n of [2, 1 + N, 2 + N, 1 + 2 * N]) assert.ok(new RegExp(`\\b${n}\\b`).test(line), `names line ${n}`)
  assert.equal(text(dir, 'AGENTS.md'), body)
})

test('broken: a broken file that is not the target still stops the write to the target', () => {
  const dir = project({ 'CLAUDE.md': `@AGENTS.md\n${END}\n`, 'AGENTS.md': '# a\n' })
  const res = write(dir)
  assert.deepEqual(res.errors.map(e => [e.code, e.path]), [['broken', 'CLAUDE.md']])
  assert.equal(text(dir, 'AGENTS.md'), '# a\n')
  assert.deepEqual(res.written, [])
})

// ---------------------------------------------------------------------------
// Two files: moves and removes
// ---------------------------------------------------------------------------

const MOVE = { 'CLAUDE.md': `# c\n@AGENTS.md\n\n${BLOCK_TEXT}\n`, 'AGENTS.md': '# a\n' }

test('move: a write puts the block in the target and takes it out of the other file, keeping the import', () => {
  const dir = project(MOVE)
  const res = write(dir)
  assertShape(res, dir)
  assert.deepEqual(res.errors, [])
  assert.equal(text(dir, 'AGENTS.md'), `# a\n\n${BLOCK_TEXT}\n`)
  assert.equal(text(dir, 'CLAUDE.md'), '# c\n@AGENTS.md\n')
  assert.deepEqual(res.written, ['AGENTS.md', 'CLAUDE.md'])
  const line = withPrefix(res, 'WORKFLOW BLOCK WRITTEN:').join(' ')
  assert.ok(line.includes('AGENTS.md') && line.includes('CLAUDE.md'), 'names the file the block was taken out of')
  const after = check(dir)
  assert.deepEqual([after.state, withPrefix(after, 'WORKFLOW BLOCK ELSEWHERE:')], ['current', []])
})

test('move: when the second rename fails the block is in two files, the second is named, and the next write finishes it', () => {
  const dir = project(MOVE)
  const res = write(dir, { ops: failRename(2) })
  assert.deepEqual(res.errors.map(e => [e.code, e.path]), [['write-failed', 'CLAUDE.md']])
  assert.deepEqual(res.written, ['AGENTS.md'])
  assert.equal(text(dir, 'AGENTS.md'), `# a\n\n${BLOCK_TEXT}\n`)
  assert.equal(text(dir, 'CLAUDE.md'), MOVE['CLAUDE.md'], 'the old file is byte-identical to before')
  assert.ok(res.lines.some(l => l.includes('CLAUDE.md') && /still holds a block/i.test(l)))
  assert.deepEqual(leftovers(dir), [])

  const next = write(dir)
  assert.deepEqual(next.errors, [])
  assert.doesNotMatch(text(dir, 'CLAUDE.md'), /interlock:workflow/)
})

test('remove across two files: the second rewrite fails, exit-1 state, and the file that still holds a block is named', () => {
  const dir = project({ 'CLAUDE.md': `# c\n\n${BLOCK_TEXT}\n`, 'AGENTS.md': `# a\n\n${BLOCK_TEXT}\n` })
  const res = remove(dir, { ops: failRename(2) })
  assert.deepEqual(res.errors.map(e => [e.code, e.path]), [['write-failed', 'AGENTS.md']])
  assert.deepEqual(res.written, ['CLAUDE.md'])
  assert.equal(text(dir, 'CLAUDE.md'), '# c\n')
  assert.equal(text(dir, 'AGENTS.md'), `# a\n\n${BLOCK_TEXT}\n`)
  assert.ok(res.lines.some(l => l.includes('AGENTS.md') && /still holds a block/i.test(l)))
  assert.deepEqual(leftovers(dir), [])
  assert.deepEqual(remove(dir).errors, [], 'the next remove finishes')
  assert.doesNotMatch(text(dir, 'AGENTS.md'), /interlock:workflow/)
})

test('remove: with no block anywhere it writes nothing, says so, and succeeds', () => {
  const dir = project({ 'CLAUDE.md': '# c\n', 'AGENTS.md': '# a\n' })
  const res = remove(dir)
  assert.deepEqual(res.errors, [])
  assert.deepEqual(res.written, [])
  assert.match(joined(res), /no block|nothing to remove/i)
  assert.equal(text(dir, 'CLAUDE.md'), '# c\n')
  assert.equal(text(dir, 'AGENTS.md'), '# a\n')

  const empty = project({})
  assert.deepEqual(remove(empty).errors, [])
  assert.deepEqual(readdirSync(empty).filter(n => n !== '.git'), [], 'creates no file')
})

// ---------------------------------------------------------------------------
// Fields
// ---------------------------------------------------------------------------

test('fields: every verb returns the nine keys, with root the real path and version the one passed in', () => {
  const dir = project({ 'AGENTS.md': '# a\n' })
  for (const run of [check, write, remove]) assertShape(run(dir), dir)
})

test('fields: after a write state is current and written names the target; after a remove state is absent', () => {
  const dir = project({ 'AGENTS.md': '# a\n' })
  const w = write(dir)
  assert.deepEqual([w.state, w.written, w.errors], ['current', ['AGENTS.md'], []])
  assert.ok(withPrefix(w, 'WORKFLOW BLOCK WRITTEN:')[0].includes('AGENTS.md'))
  const r = remove(dir)
  assert.deepEqual([r.state, r.written, r.errors], ['absent', ['AGENTS.md'], []])
  assert.ok(withPrefix(r, 'WORKFLOW BLOCK REMOVED:')[0].includes('AGENTS.md'))
})

test('fields: found holds one entry per existing candidate, with a state each; each error holds code, path and message', () => {
  const dir = project({ 'CLAUDE.md': '# c\n', 'AGENTS.md': `# a\n\n${handEdited()}\n` })
  const res = check(dir)
  assert.deepEqual(res.found.map(f => [f.path, f.real, f.state]), [['CLAUDE.md', 'CLAUDE.md', 'absent'], ['AGENTS.md', 'AGENTS.md', 'differs']])
  const broken = project({ 'AGENTS.md': `${BEGIN}\n` })
  const err = check(broken).errors[0]
  assert.deepEqual(Object.keys(err).sort(), ['code', 'message', 'path'])
  assert.equal(typeof err.message, 'string')
})

// PR #51 round 0, F-928e95bd: the code-span strip and the trailing-punctuation
// trim in findImports were quadratic on one long line. Two of the lines below are
// the ones the old code took seconds on, measured: a word and then a run of
// backticks with no closer (a line of backticks alone opens a fence and is never
// scanned for spans), and a token holding a long run of punctuation that does not
// end it (the end-anchored trim started again at every character of the run). The
// bound is wide so a loaded runner passes.
test('findImports: one long hostile line is read in linear time', () => {
  const n = 256 * 1024
  for (const [name, line, want] of [
    ['backticks with no closer', '`'.repeat(n), []],
    ['a word, then backticks with no closer', `x${'`'.repeat(n)}`, []],
    ['a token ending in punctuation', `@a${'.'.repeat(n)}`, ['a']],
    ['punctuation before a last letter', `@${'.'.repeat(n)}x`, [`${'.'.repeat(n)}x`]],
    ['unequal runs', '`` `'.repeat(n / 4), []]
  ]) {
    const t = performance.now()
    const got = findImports(`${line}\n`)
    const ms = performance.now() - t
    assert.deepEqual(got, want, name)
    assert.ok(ms < 2000, `${name}: ${Math.round(ms)} ms`)
  }
})

test('findImports: a code span closes only on a run of the same length (CommonMark)', () => {
  assert.deepEqual(findImports('``a ` @x.md`` @y.md\n'), ['y.md'])
  assert.deepEqual(findImports('``a``` @w.md\n'), ['w.md'])
  assert.deepEqual(findImports('` no closer @z.md\n'), ['z.md'])
  assert.deepEqual(findImports('```a``` and @v.md\n'), ['v.md'])
  assert.deepEqual(findImports('(see @AGENTS.md).\n'), ['AGENTS.md'])
})

// PR #51 host probe: Claude Code reads AGENTS.md only when no CLAUDE.md,
// .claude/CLAUDE.md or CLAUDE.local.md is in the working directory or any
// directory above it, the user's own ~/.claude/CLAUDE.md aside. A project
// nested under a directory with a Claude file had a shared target whose lines
// said Claude Code reads it, and it did not.

/** A project with only `AGENTS.md`, nested in a parent that holds `parentFiles`. */
function nested(parentFiles) {
  const parent = scratch()
  fill(parent, parentFiles)
  const root = join(parent, 'proj')
  mkdirSync(root)
  execFileSync('git', ['init', '-q'], { cwd: root, stdio: 'ignore' })
  fill(root, { 'AGENTS.md': '# a\n' })
  return { parent, root }
}

const aboveLines = res => res.lines.filter(l => l.includes('is in a directory above the root'))

test('target: a Claude file in a directory above the root is named as stopping Claude Code reading AGENTS.md', () => {
  for (const rel of ['CLAUDE.md', '.claude/CLAUDE.md', 'CLAUDE.local.md']) {
    const { parent, root } = nested({ [rel]: '# parent\n' })
    const res = check(root, { home: join(parent, 'not-home') })
    assert.equal(res.reach, 'shared', rel)
    assert.equal(res.target, 'AGENTS.md', rel)
    const found = aboveLines(res)
    assert.equal(found.length, 1, `${rel}: ${joined(res)}`)
    assert.ok(found[0].includes(rel.split('/').pop()), found[0])
    assert.ok(found[0].includes('@AGENTS.md'), 'the line names the import that brings AGENTS.md back')
    assert.deepEqual(res.errors, [])
  }
})

test('target: a write under a Claude file above the root writes AGENTS.md and leaves the file above byte-identical', () => {
  const { parent, root } = nested({ 'CLAUDE.md': '# parent\n' })
  const before = bytes(parent, 'CLAUDE.md')
  const res = write(root, { home: join(parent, 'not-home') })
  assert.deepEqual([res.reach, res.written, res.errors], ['shared', ['AGENTS.md'], []])
  assert.equal(aboveLines(res).length, 1)
  assert.equal(blockState(text(root, 'AGENTS.md')).state, 'current')
  assert.ok(bytes(parent, 'CLAUDE.md').equals(before))
})

test('target: the user\'s own ~/.claude/CLAUDE.md above the root does not count', () => {
  const { parent, root } = nested({ '.claude/CLAUDE.md': '# user\n' })
  assert.deepEqual(aboveLines(check(root, { home: parent })), [])
  assert.equal(aboveLines(check(root, { home: join(parent, 'not-home') })).length, 1)
})

test('target: a Claude file at the root makes a file above the root not worth a line', () => {
  const { parent, root } = nested({ 'CLAUDE.md': '# parent\n' })
  fill(root, { 'CLAUDE.md': '# c\n@AGENTS.md\n' })
  const res = check(root, { home: join(parent, 'not-home') })
  assert.equal(res.reach, 'shared')
  assert.deepEqual(aboveLines(res), [])
})
