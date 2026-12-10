// The pure manifest reader behind the `diff.dependencies` signal.
//
// Change `declare-new-dependencies-in-the-design`, design §1 (the module and its path
// rules and parsers) and §3 (what counts as declared); spec `review/merge-confidence`,
// "An added name SHALL count as declared only where the design names it with that exact
// version on one line". The tests are RED until `lib/manifest-diff.mjs` exists.
//
// The module is read with a dynamic import so a missing module fails each test by name
// rather than the whole file at link time.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..')
const MODULE = join(ROOT, 'lib', 'manifest-diff.mjs')

const loaded = await import('../../lib/manifest-diff.mjs').catch(error => ({ missing: error }))

function mod() {
  assert.ok(!loaded.missing, `lib/manifest-diff.mjs must exist: ${loaded.missing && loaded.missing.message}`)
  return loaded
}

const classify = path => mod().classifyDependencyPath(path)
const parse = (format, text) => mod().parseManifest(format, text)

/** The fields of an entry a test pins, whatever else an entry carries. */
const pick = entry => ({
  name: entry.name,
  exact: !!entry.exact,
  local: !!entry.local,
  indirect: !!entry.indirect
})

function entriesOf(format, text) {
  const out = parse(format, text)
  assert.equal(out.ok, true, `${format} text should parse: ${JSON.stringify(out)}`)
  return out.entries
}

const byName = (entries, name) => {
  const hit = entries.find(e => e.name === name)
  assert.ok(hit, `no entry named ${name} in ${JSON.stringify(entries.map(e => e.name))}`)
  return hit
}

/** Whether the design declares `name` at `version`, the way the signal asks. */
const declared = (design, format, name, version) =>
  mod().declaredAt(design, format, name).some(v => mod().sameVersion(v, version))

// --- classifyDependencyPath ----------------------------------------------------------------

test('classifyDependencyPath reads package.json, go.mod and the three pip name rules', () => {
  assert.deepEqual(classify('package.json'), { kind: 'manifest', format: 'npm' })
  assert.deepEqual(classify('go.mod'), { kind: 'manifest', format: 'go' })
  for (const path of ['requirements.txt', 'requirements-dev.txt', 'dev-requirements.txt', 'requirements/base.txt']) {
    assert.deepEqual(classify(path), { kind: 'manifest', format: 'pip' }, path)
  }
})

test('classifyDependencyPath: a nested path is classified on its base name', () => {
  assert.deepEqual(classify('packages/a/package.json'), { kind: 'manifest', format: 'npm' })
  assert.deepEqual(classify('services/api/go.mod'), { kind: 'manifest', format: 'go' })
  assert.deepEqual(classify('backend/requirements.txt'), { kind: 'manifest', format: 'pip' })
  assert.deepEqual(classify('backend/requirements/dev.txt'), { kind: 'manifest', format: 'pip' })
  assert.deepEqual(classify('backend/dev-requirements.txt'), { kind: 'manifest', format: 'pip' })
})

test('classifyDependencyPath names the ten formats it does not read', () => {
  const unread = [
    'Cargo.toml', 'pyproject.toml', 'setup.py', 'setup.cfg', 'pom.xml',
    'build.gradle', 'build.gradle.kts', 'Gemfile', 'composer.json', 'Pipfile'
  ]
  for (const path of unread) {
    const got = classify(path)
    assert.equal(got && got.kind, 'unread', path)
    assert.equal(typeof got.format, 'string', `${path} names its format`)
    assert.ok(got.format.length > 0, `${path} names its format`)
    const nested = classify(`deep/er/${path}`)
    assert.equal(nested && nested.kind, 'unread', `deep/er/${path}`)
  }
})

test('classifyDependencyPath names every lockfile', () => {
  const lockfiles = [
    'package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb',
    'go.sum', 'Cargo.lock', 'poetry.lock', 'uv.lock', 'Pipfile.lock', 'Gemfile.lock', 'composer.lock'
  ]
  for (const path of lockfiles) {
    assert.equal((classify(path) || {}).kind, 'lockfile', path)
    assert.equal((classify(`apps/web/${path}`) || {}).kind, 'lockfile', `apps/web/${path}`)
  }
})

test('classifyDependencyPath: a path under node_modules or vendor is vendored, whatever its name', () => {
  assert.equal((classify('node_modules/left-pad/package.json') || {}).kind, 'vendored')
  assert.equal((classify('web/node_modules/a/b/package.json') || {}).kind, 'vendored')
  assert.equal((classify('vendor/github.com/x/y/go.mod') || {}).kind, 'vendored')
  assert.equal((classify('third/vendor/pkg/Cargo.toml') || {}).kind, 'vendored')
  assert.equal((classify('vendor/pkg/Cargo.lock') || {}).kind, 'vendored')
  assert.equal((classify('node_modules/left-pad/requirements.txt') || {}).kind, 'vendored')
})

test('classifyDependencyPath: only a whole path segment is vendored, and only dependency names are classified there', () => {
  assert.deepEqual(classify('vendors/go.mod'), { kind: 'manifest', format: 'go' })
  assert.deepEqual(classify('my_vendor/package.json'), { kind: 'manifest', format: 'npm' })
  assert.deepEqual(classify('node_modules_cache/package.json'), { kind: 'manifest', format: 'npm' })
  assert.equal(classify('node_modules/left-pad/index.js'), null)
  assert.equal(classify('vendor/pkg/main.go'), null)
})

test('classifyDependencyPath compares with the exact case the package managers read', () => {
  assert.equal(classify('Package.json'), null)
  assert.equal(classify('PACKAGE.JSON'), null)
  assert.equal(classify('Go.mod'), null)
  assert.equal(classify('Requirements.txt'), null)
  assert.equal(classify('cargo.toml'), null)
  assert.equal(classify('Package-lock.json'), null)
})

test('classifyDependencyPath: a name that only resembles a dependency file is not one', () => {
  assert.equal(classify('package.json.bak'), null)
  assert.equal(classify('my-go.mod'), null)
  assert.equal(classify('go.mod.orig'), null)
  assert.equal(classify('mypackage.json'), null)
  assert.equal(classify('requirements.md'), null)
  assert.equal(classify('docs/requirements/readme.md'), null)
  assert.equal(classify('notes.txt'), null)
})

test('classifyDependencyPath: a path that is none of these is null', () => {
  for (const path of ['src/main.mjs', 'README.md', 'lib/merge-confidence.mjs', 'openspec/specs/x/spec.md', '']) {
    assert.equal(classify(path), null, JSON.stringify(path))
  }
})

// --- parseManifest: npm --------------------------------------------------------------------

test('parseManifest npm: the four sections are read, an exact version is exact', () => {
  const text = JSON.stringify({
    name: 'app',
    dependencies: { zod: '3.23.8' },
    devDependencies: { vitest: '1.6.0' },
    optionalDependencies: { fsevents: '2.3.3' },
    peerDependencies: { react: '18.3.1' }
  })
  const entries = entriesOf('npm', text)
  assert.deepEqual(entries.map(e => e.name).sort(), ['fsevents', 'react', 'vitest', 'zod'])
  for (const e of entries) assert.deepEqual([e.exact, !!e.local, !!e.indirect], [true, false, false], e.name)
  assert.equal(byName(entries, 'zod').spec, '3.23.8')
})

test('parseManifest npm: a pre-release or build suffix is still one exact version', () => {
  const entries = entriesOf('npm', JSON.stringify({ dependencies: { a: '1.0.0-beta.2', b: '2.1.0+build.5' } }))
  assert.equal(byName(entries, 'a').exact, true)
  assert.equal(byName(entries, 'b').exact, true)
})

test('parseManifest npm: a range, a tag, an alias, a URL and a git reference are neither exact nor local', () => {
  const specs = {
    caret: '^1.3.0',
    tilde: '~1.3.0',
    star: '*',
    gte: '>=1.0.0',
    short: '1.2',
    tag: 'latest',
    alias: 'npm:other@1.0.0',
    url: 'https://example.com/pkg.tgz',
    git: 'git+https://github.com/x/y.git#abc123',
    shorthand: 'github:user/repo#main'
  }
  const entries = entriesOf('npm', JSON.stringify({ dependencies: specs }))
  assert.equal(entries.length, Object.keys(specs).length)
  for (const [name, spec] of Object.entries(specs)) {
    const e = byName(entries, name)
    assert.equal(e.spec, spec, name)
    assert.deepEqual([!!e.exact, !!e.local], [false, false], name)
  }
})

test('parseManifest npm: workspace:, file:, link: and portal: specifiers are local', () => {
  const specs = { w: 'workspace:*', f: 'file:../f', l: 'link:../l', p: 'portal:../p' }
  const entries = entriesOf('npm', JSON.stringify({ dependencies: specs }))
  for (const name of Object.keys(specs)) assert.equal(byName(entries, name).local, true, name)
})

test('parseManifest npm: an @scoped name is kept whole', () => {
  const entries = entriesOf('npm', JSON.stringify({ dependencies: { '@app/shared': 'workspace:*', '@types/node': '20.11.0' } }))
  assert.equal(byName(entries, '@app/shared').local, true)
  assert.equal(byName(entries, '@types/node').exact, true)
})

test('parseManifest npm: a manifest with no dependency section reads ok with no entries', () => {
  assert.deepEqual(entriesOf('npm', JSON.stringify({ name: 'app', version: '1.0.0' })), [])
})

test('parseManifest npm: text that is not JSON is not ok and says why', () => {
  const out = parse('npm', '{ "dependencies": { "zod": ')
  assert.equal(out.ok, false)
  assert.equal(typeof out.reason, 'string')
  assert.ok(out.reason.length > 0)
})

// --- parseManifest: pip --------------------------------------------------------------------

test('parseManifest pip: blank lines and comments are skipped', () => {
  const entries = entriesOf('pip', '\n# a comment\n\nflask==3.0.0\n   # indented comment\n')
  assert.deepEqual(entries.map(pick), [{ name: 'flask', exact: true, local: false, indirect: false }])
})

test('parseManifest pip: == and === with a version holding no star are exact', () => {
  const entries = entriesOf('pip', 'a==1.2.3\nb===4.5.6\nc==1.*\nd>=2.0\ne~=1.4\nf\ng!=1.0\n')
  assert.equal(byName(entries, 'a').exact, true)
  assert.equal(byName(entries, 'b').exact, true)
  for (const name of ['c', 'd', 'e', 'f', 'g']) assert.equal(byName(entries, name).exact, false, name)
})

test('parseManifest pip: a trailing comment on a requirement line does not change it', () => {
  const entries = entriesOf('pip', 'flask==3.0.0  # pinned for the template engine\n')
  assert.deepEqual(entries.map(pick), [{ name: 'flask', exact: true, local: false, indirect: false }])
})

test('parseManifest pip: extras and markers do not change the name or the pin', () => {
  const entries = entriesOf('pip', 'requests[security,socks]==2.31.0\npywin32==306 ; sys_platform == "win32"\n')
  assert.deepEqual(entries.map(pick), [
    { name: 'requests', exact: true, local: false, indirect: false },
    { name: 'pywin32', exact: true, local: false, indirect: false }
  ])
})

test('parseManifest pip: the name is folded as the package index folds it', () => {
  const entries = entriesOf('pip', 'Flask_SQLAlchemy==3.1.1\nFoo.Bar__baz-qux==1.0\nPyYAML==6.0.1\n')
  assert.deepEqual(entries.map(e => e.name), ['flask-sqlalchemy', 'foo-bar-baz-qux', 'pyyaml'])
  assert.equal(entries[0].exact, true)
})

test('parseManifest pip: -r, -c and other option lines are skipped and are not requirements', () => {
  const entries = entriesOf(
    'pip',
    '-r base.txt\n-c constraints.txt\n--index-url https://example.com/simple\n--extra-index-url https://example.com/x\nflask==3.0.0\n'
  )
  assert.deepEqual(entries.map(e => e.name), ['flask'])
})

test('parseManifest pip: -e and a path are local', () => {
  const entries = entriesOf('pip', '-e ./libs/foo\n./vendor/bar-1.0-py3-none-any.whl\nflask==3.0.0\n')
  assert.equal(entries.filter(e => e.local).length, 2)
  assert.equal(entries.filter(e => e.local).some(e => e.exact), false)
  const flask = byName(entries, 'flask')
  assert.deepEqual([flask.exact, !!flask.local], [true, false])
})

test('parseManifest pip: a trailing backslash joins the next line', () => {
  const entries = entriesOf('pip', 'flask \\\n  ==3.0.0\nrequests==2.31.0\n')
  assert.deepEqual(entries.map(e => e.name), ['flask', 'requests'])
  assert.equal(byName(entries, 'flask').exact, true)
})

test('parseManifest pip: --hash options on continued lines are removed before the line is parsed', () => {
  const text = [
    'flask==3.0.0 \\',
    '    --hash=sha256:aaaa \\',
    '    --hash=sha256:bbbb',
    'requests==2.31.0 --hash=sha256:cccc',
    ''
  ].join('\n')
  const entries = entriesOf('pip', text)
  assert.deepEqual(entries.map(e => e.name), ['flask', 'requests'])
  assert.equal(byName(entries, 'flask').exact, true)
  assert.equal(byName(entries, 'requests').exact, true)
})

test('parseManifest pip: a package that another package pulled in (# via a package) is indirect', () => {
  const text = [
    'flask==3.0.0 \\',
    '    --hash=sha256:aaaa',
    '    # via -r requirements.in',
    'werkzeug==3.0.1 \\',
    '    --hash=sha256:bbbb',
    '    # via flask',
    'jinja2==3.1.3',
    '    # via',
    '    #   flask',
    '    #   flask-login',
    ''
  ].join('\n')
  const entries = entriesOf('pip', text)
  assert.equal(byName(entries, 'flask').indirect, false)
  assert.equal(byName(entries, 'werkzeug').indirect, true)
  assert.equal(byName(entries, 'jinja2').indirect, true)
  assert.equal(byName(entries, 'werkzeug').exact, true)
})

test('parseManifest pip: an annotation that names a -r or -c file is not indirect, even beside a package', () => {
  const text = [
    'flask==3.0.0',
    '    # via -r requirements.in',
    'click==8.1.7',
    '    # via',
    '    #   -r requirements.in',
    '    #   flask',
    'itsdangerous==2.1.2',
    '    # via -c constraints.txt',
    'plain==1.0.0',
    ''
  ].join('\n')
  const entries = entriesOf('pip', text)
  for (const name of ['flask', 'click', 'itsdangerous', 'plain']) assert.equal(byName(entries, name).indirect, false, name)
})

// --- parseManifest: go ---------------------------------------------------------------------

const GO_MOD = `module example.com/m

go 1.21

require example.com/a v1.2.3

require (
\texample.com/b v1.0.0
\texample.com/c v0.0.0-20230101000000-abcdef123456 // indirect
\texample.com/d v2.0.1+incompatible // indirect
)

replace example.com/a => ../a
replace example.com/z => example.com/y v1.0.0
exclude example.com/q v1.0.0
retract v0.9.0
`

test('parseManifest go: a single require, a block, and every requirement is exact', () => {
  const entries = entriesOf('go', GO_MOD)
  assert.deepEqual(entries.map(e => e.name).sort(), ['example.com/a', 'example.com/b', 'example.com/c', 'example.com/d'])
  for (const e of entries) assert.equal(e.exact, true, e.name)
  assert.equal(byName(entries, 'example.com/a').spec, 'v1.2.3')
  assert.equal(byName(entries, 'example.com/b').spec, 'v1.0.0')
})

test('parseManifest go: a requirement ending in // indirect is indirect, and only that one', () => {
  const entries = entriesOf('go', GO_MOD)
  assert.equal(byName(entries, 'example.com/a').indirect, false)
  assert.equal(byName(entries, 'example.com/b').indirect, false)
  assert.equal(byName(entries, 'example.com/c').indirect, true)
  assert.equal(byName(entries, 'example.com/d').indirect, true)
})

test('parseManifest go: a pseudo-version is the spec, as written', () => {
  const entries = entriesOf('go', GO_MOD)
  assert.equal(byName(entries, 'example.com/c').spec, 'v0.0.0-20230101000000-abcdef123456')
})

test('parseManifest go: replace, exclude and retract are not read', () => {
  const entries = entriesOf('go', GO_MOD)
  const names = entries.map(e => e.name)
  for (const unread of ['example.com/z', 'example.com/y', 'example.com/q', '../a']) {
    assert.ok(!names.includes(unread), `${unread} must not be an entry`)
  }
  assert.equal(entries.length, 4)
})

test('parseManifest go: a go.mod with no require reads ok with no entries', () => {
  assert.deepEqual(entriesOf('go', 'module example.com/m\n\ngo 1.21\n'), [])
})

// --- addedNames ----------------------------------------------------------------------------

const pkg = deps => JSON.stringify({ dependencies: deps })

test('addedNames: a name new to the head is added', () => {
  const out = mod().addedNames('npm', pkg({ a: '1.0.0' }), pkg({ a: '1.0.0', zod: '3.23.8' }))
  assert.equal(out.ok, true)
  assert.deepEqual(out.added.map(e => e.name), ['zod'])
  assert.equal(out.added[0].spec, '3.23.8')
})

test('addedNames: a changed version of a name the base holds is not added', () => {
  const out = mod().addedNames('npm', pkg({ zod: '3.22.0' }), pkg({ zod: '3.23.8' }))
  assert.equal(out.ok, true)
  assert.deepEqual(out.added, [])
})

test('addedNames: a switch of a base name to a range is not added', () => {
  const out = mod().addedNames('npm', pkg({ zod: '3.22.0' }), pkg({ zod: '^3.23.8' }))
  assert.equal(out.ok, true)
  assert.deepEqual(out.added, [])
})

test('addedNames: a name moved between sections is not added', () => {
  const base = JSON.stringify({ dependencies: { zod: '3.23.8' } })
  const head = JSON.stringify({ devDependencies: { zod: '3.23.8' } })
  const out = mod().addedNames('npm', base, head)
  assert.equal(out.ok, true)
  assert.deepEqual(out.added, [])
})

test('addedNames: a removed name adds nothing', () => {
  const out = mod().addedNames('npm', pkg({ a: '1.0.0', b: '2.0.0' }), pkg({ a: '1.0.0' }))
  assert.equal(out.ok, true)
  assert.deepEqual(out.added, [])
})

test('addedNames: a new file (null base) adds every name', () => {
  const out = mod().addedNames('npm', null, pkg({ a: '1.0.0', b: '^2.0.0' }))
  assert.equal(out.ok, true)
  assert.deepEqual(out.added.map(e => e.name).sort(), ['a', 'b'])
})

test('addedNames works the same way for pip and go', () => {
  const pip = mod().addedNames('pip', 'flask==3.0.0\n', 'flask==3.0.1\nrequests==2.31.0\n')
  assert.equal(pip.ok, true)
  assert.deepEqual(pip.added.map(e => e.name), ['requests'])
  const go = mod().addedNames('go', 'module m\n\nrequire example.com/a v1.0.0\n', GO_MOD)
  assert.equal(go.ok, true)
  assert.deepEqual(go.added.map(e => e.name).sort(), ['example.com/b', 'example.com/c', 'example.com/d'])
})

test('addedNames: a base that does not parse is not read as an empty base, and names the base side', () => {
  const out = mod().addedNames('npm', '{ not json', pkg({ zod: '3.23.8' }))
  assert.equal(out.ok, false)
  assert.equal(out.side, 'base')
  assert.equal(typeof out.reason, 'string')
  assert.ok(out.reason.length > 0)
})

test('addedNames: a head that does not parse names the head side', () => {
  const out = mod().addedNames('npm', pkg({ zod: '3.23.8' }), '{ not json')
  assert.equal(out.ok, false)
  assert.equal(out.side, 'head')
  assert.ok(out.reason.length > 0)
})

test('addedNames: a new file that does not parse names the head side', () => {
  const out = mod().addedNames('npm', null, 'nope')
  assert.equal(out.ok, false)
  assert.equal(out.side, 'head')
})

// --- sameVersion ---------------------------------------------------------------------------

test('sameVersion drops a leading v and leading = signs, and nothing else', () => {
  const same = mod().sameVersion
  assert.equal(same('v1.4.0', '1.4.0'), true)
  assert.equal(same('1.4.0', 'v1.4.0'), true)
  assert.equal(same('=3.0.0', '3.0.0'), true)
  assert.equal(same('==3.0.0', '3.0.0'), true)
  assert.equal(same('v1.4.0', 'v1.4.0'), true)
  assert.equal(same('1.4.0', '1.4.1'), false)
  assert.equal(same('1.4.0', '1.4.0-beta.1'), false)
  assert.equal(same('1.4', '1.4.0'), false)
})

// --- declaredAt: "declared only where the design names it" ---------------------------------

test('declaredAt: a table row and an inline pin both declare', () => {
  const design = [
    '| Package | Version | Why |',
    '|---|---|---|',
    '| zod | 3.23.8 | validation |',
    '',
    'Add `left-pad@1.3.0` for padding.',
    ''
  ].join('\n')
  assert.deepEqual(mod().declaredAt(design, 'npm', 'zod'), ['3.23.8'])
  assert.deepEqual(mod().declaredAt(design, 'npm', 'left-pad'), ['1.3.0'])
  assert.equal(declared(design, 'npm', 'zod', '3.23.8'), true)
  assert.equal(declared(design, 'npm', 'left-pad', '1.3.0'), true)
})

test('declaredAt: a name inside a longer name does not declare', () => {
  const design = 'We use zod-to-json-schema 3.23.8 and @zod/mini 3.23.8 here.\n'
  assert.deepEqual(mod().declaredAt(design, 'npm', 'zod'), [])
  assert.equal(declared(design, 'npm', 'zod', '3.23.8'), false)
})

test('declaredAt: a name inside a longer name of every shape is not matched', () => {
  for (const line of [
    'xzod 3.23.8',
    'zod2 3.23.8',
    'my_zod 3.23.8',
    'zod_x 3.23.8',
    'a/zod 3.23.8',
    'zod/mini 3.23.8',
    '@zod 3.23.8',
    'zod.js 3.23.8',
    'pre-zod 3.23.8',
    'zod-lite 3.23.8'
  ]) {
    assert.deepEqual(mod().declaredAt(`${line}\n`, 'npm', 'zod'), [], line)
  }
})

test('declaredAt: a name followed by @ and a version is matched', () => {
  assert.deepEqual(mod().declaredAt('Pin zod@3.23.8 in the manifest.\n', 'npm', 'zod'), ['3.23.8'])
})

test('declaredAt: @app/shared matches itself and not shared', () => {
  const design = 'The workspace package @app/shared 1.0.0 is linked.\n'
  assert.deepEqual(mod().declaredAt(design, 'npm', 'shared'), [])
  assert.deepEqual(mod().declaredAt(design, 'npm', 'app'), [])
  assert.deepEqual(mod().declaredAt(design, 'npm', '@app/shared'), ['1.0.0'])
})

test('declaredAt: a mention with no version on its line does not declare', () => {
  const design = 'we add zod for validation\nIts version is 3.23.8 and it is chosen later.\n'
  assert.deepEqual(mod().declaredAt(design, 'npm', 'zod'), [])
  assert.equal(declared(design, 'npm', 'zod', '3.23.8'), false)
})

test('declaredAt: a version before the name on the line is not collected', () => {
  assert.deepEqual(mod().declaredAt('3.23.8 is the release that carries zod\n', 'npm', 'zod'), [])
})

test('declaredAt: a single-part number after the name is not a version', () => {
  assert.deepEqual(mod().declaredAt('zod 3 is the major line\n', 'npm', 'zod'), [])
})

test('declaredAt: two versions after the name on one line are both collected', () => {
  const got = mod().declaredAt('Move zod 3.22.0 to 3.23.8 in package.json\n', 'npm', 'zod')
  assert.equal(got.length, 2)
  assert.deepEqual(got, ['3.22.0', '3.23.8'])
})

test('declaredAt: a version on another line does not count for this line', () => {
  const design = 'zod is chosen for validation\n\n| other | 3.23.8 |\n'
  assert.deepEqual(mod().declaredAt(design, 'npm', 'zod'), [])
})

test('declaredAt: a name declared at another version alone is listed, and does not equal the manifest’s', () => {
  const design = '| example.com/lib | v1.2.0 | http client |\n'
  const got = mod().declaredAt(design, 'go', 'example.com/lib')
  assert.equal(got.length, 1)
  assert.equal(mod().sameVersion(got[0], 'v1.2.0'), true)
  assert.equal(declared(design, 'go', 'example.com/lib', 'v1.4.0'), false)
})

test('declaredAt: a leading v does not make two versions differ', () => {
  const design = 'Require example.com/lib at 1.4.0 for the client.\n'
  assert.equal(declared(design, 'go', 'example.com/lib', 'v1.4.0'), true)
  const withV = '| example.com/lib | v1.4.0 |\n'
  assert.equal(declared(withV, 'go', 'example.com/lib', '1.4.0'), true)
})

test('declaredAt: a module path that continues with a slash is another module', () => {
  const design = '| example.com/lib/v2 | v2.0.0 |\n'
  assert.deepEqual(mod().declaredAt(design, 'go', 'example.com/lib'), [])
})

test('declaredAt: a pip name is matched as the package index spells it, and the version is kept as written', () => {
  const underscored = '| Flask_SQLAlchemy | 3.1.1 | ORM |\n'
  assert.deepEqual(mod().declaredAt(underscored, 'pip', 'flask-sqlalchemy'), ['3.1.1'])
  const dashed = '| flask-sqlalchemy | 3.1.1 | ORM |\n'
  assert.deepEqual(mod().declaredAt(dashed, 'pip', 'Flask_SQLAlchemy'), ['3.1.1'])
  assert.equal(declared(underscored, 'pip', 'flask-sqlalchemy', '3.1.1'), true)
})

test('declaredAt: the line is never folded, so a pip version is not turned into dashes', () => {
  const got = mod().declaredAt('Flask_SQLAlchemy 3.1.1\n', 'pip', 'flask-sqlalchemy')
  assert.deepEqual(got, ['3.1.1'])
  assert.ok(!got.some(v => v.includes('-')))
})

test('declaredAt: a design with no mention gives the empty list', () => {
  assert.deepEqual(mod().declaredAt('Nothing here names a package.\n', 'npm', 'zod'), [])
  assert.deepEqual(mod().declaredAt('', 'npm', 'zod'), [])
})

// --- the module imports nothing ------------------------------------------------------------

test('the module’s source holds no import', () => {
  assert.ok(existsSync(MODULE), 'lib/manifest-diff.mjs must exist')
  const source = readFileSync(MODULE, 'utf8')
  assert.doesNotMatch(source, /^\s*import[\s{*'"]/m, 'no static import')
  assert.doesNotMatch(source, /\bimport\s*\(/, 'no dynamic import')
  assert.doesNotMatch(source, /\brequire\s*\(/, 'no require')
})

// --- PR #54 review fixes (change declare-new-dependencies-in-the-design, tasks §4) ----------
//
// The time-bound tests feed the pull request's own text in the shape that took quadratic time
// before: each measured several seconds at this size, and each scan is now linear. The bound
// is far above the linear cost and far below the quadratic one.

const TIME_BOUND_MS = 1000

/** Run `fn`, assert it finished under the bound, and return its result. */
function underBound(label, fn) {
  const started = performance.now()
  const out = fn()
  const took = performance.now() - started
  assert.ok(took < TIME_BOUND_MS, `${label} took ${Math.round(took)} ms, over ${TIME_BOUND_MS} ms`)
  return out
}

test('parseManifest pip: an -e target that is a URL or a VCS reference is not local (M1)', () => {
  const entries = entriesOf('pip', '-e git+https://host.example/x/pkg.git#egg=pkg\n--editable=https://host.example/p.zip\n')
  assert.equal(entries.length, 2)
  for (const e of entries) assert.deepEqual([!!e.local, !!e.exact], [false, false], e.name)
  assert.equal(entries[0].name, 'git+https://host.example/x/pkg.git#egg=pkg')
})

test('parseManifest pip: an -e target that is a path, or the current directory, is still local (M1)', () => {
  const entries = entriesOf('pip', '-e .\n-e ./libs/foo\n--editable ../bar\n-e file:///srv/pkg\n')
  assert.equal(entries.length, 4)
  for (const e of entries) assert.equal(e.local, true, e.name)
})

test('parseManifest pip: a line of prose is not a requirement, and names its line (M9)', () => {
  const out = parse('pip', 'flask==3.0.0\nthe system shall log in.\n')
  assert.equal(out.ok, false)
  assert.equal(out.reason, 'line 2 is not a requirement')
})

test('parseManifest pip: each specifier opening is still a requirement (M9)', () => {
  const text = [
    'a==1.0', 'b===1.0', 'c!=1.0', 'd~=1.4', 'e<2', 'f<=2', 'g>1', 'h>=1', 'i (>=1.0)',
    'j @ git+https://host.example/j.git','k', 'l[extra]', 'm ; python_version < "3.9"', 'n [x] == 1.0'
  ].join('\n')
  const entries = entriesOf('pip', `${text}\n`)
  assert.deepEqual(entries.map(e => e.name), ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l', 'm', 'n'])
  assert.equal(byName(entries, 'n').exact, true)
})

test('parseManifest go: a require-block line of 100k slashes and an inner CR reads under the time bound (M2)', () => {
  const text = `module m\n\nrequire (\n\texample.com/a v1.0.0 ${'/'.repeat(100_000)}\rx\n)\n`
  const entries = underBound('a 100k-slash go line', () => entriesOf('go', text))
  assert.deepEqual(entries.map(e => [e.name, e.spec]), [['example.com/a', 'v1.0.0']])
})

test('parseManifest go: a single require with 100k spaces and an inner CR reads under the time bound (M2)', () => {
  const text = `module m\n\nrequire${' '.repeat(100_000)}example.com/a v1.0.0 // x\ry\n`
  const entries = underBound('a 100k-space require line', () => entriesOf('go', text))
  assert.deepEqual(entries.map(e => e.name), ['example.com/a'])
})

test('parseManifest go: // indirect is still read after another comment, and not inside a longer word (M2)', () => {
  const text = 'module m\n\nrequire (\n\ta.com/x v1.0.0 // pinned // indirect\n\ta.com/y v1.0.0 // indirectly\n)\n'
  const entries = entriesOf('go', text)
  assert.equal(byName(entries, 'a.com/x').indirect, true)
  assert.equal(byName(entries, 'a.com/y').indirect, false)
})

test('declaredAt: a version token followed by 100k dots reads under the time bound (M3)', () => {
  const got = underBound('a 100k-dot version', () => mod().declaredAt(`zod 1.2.3-a${'.'.repeat(100_000)}b\n`, 'npm', 'zod'))
  assert.equal(got.length, 1)
  assert.ok(got[0].startsWith('1.2.3-a'))
  assert.ok(!got[0].endsWith('.'), 'the trailing dots are trimmed')
})

test('declaredAt: a run of 100k = signs reads under the time bound (F-745e134b)', () => {
  const got = underBound('a 100k = run', () => mod().declaredAt(`zod ${'='.repeat(100_000)}\n`, 'npm', 'zod'))
  assert.deepEqual(got, [])
})

test('declaredAt: the version scan keeps the v and = prefix, the boundary and the trailing trim', () => {
  const cases = [
    ['zod =1.2.3 v2.0.0', ['=1.2.3', 'v2.0.0']],
    ['zod 1.2.3-', ['1.2.3']],
    ['zod 1.2.3-beta.1.', ['1.2.3-beta.1']],
    ['zod ==== 1.2', ['1.2']],
    ['zod x1.2.3 1.2.3', ['1.2.3']],
    ['zod@1.2.3+build.5', ['1.2.3+build.5']],
    ['zod 1.2.3.-a', ['1.2.3']]
  ]
  for (const [line, want] of cases) assert.deepEqual(mod().declaredAt(`${line}\n`, 'npm', 'zod'), want, line)
})

test('indexDesign: 5,000 names against a 300 KB design read under the time bound, and agree with declaredAt (M4)', () => {
  const rows = []
  for (let i = 0, size = 0; size < 300_000; i++) {
    const row = `| pkg-${i % 6000} | 1.${i}.0 | filler text for the design line ${i} |`
    rows.push(row)
    size += row.length + 1
  }
  const design = rows.join('\n')
  const names = Array.from({ length: 5000 }, (_, i) => `pkg-${i}`)
  for (const format of ['npm', 'pip']) {
    const got = underBound(`5,000 ${format} names`, () => {
      const index = mod().indexDesign(design, format)
      return names.map(name => index.declaredAt(name))
    })
    for (const i of [0, 17, 4999]) assert.deepEqual(got[i], mod().declaredAt(design, format, names[i]), `${format} ${names[i]}`)
    assert.ok(got[17].includes('1.17.0'), `pkg-17 is declared at 1.17.0: ${got[17]}`)
  }
})

test('indexDesign: a name with a character outside the token set is matched as the line scan matched it', () => {
  const index = mod().indexDesign('| example.com/~user/mod | v1.2.0 |\n| a@b | 2.0.0 |\n', 'go')
  assert.deepEqual(index.declaredAt('example.com/~user/mod'), ['v1.2.0'])
  assert.deepEqual(index.declaredAt('a@b'), ['2.0.0'])
  assert.deepEqual(index.declaredAt('example.com/~user'), [])
})

test('declaredAt: a 100k-character name that overlaps itself reads under the time bound (M10)', () => {
  const name = 'a'.repeat(100_000)
  const got = underBound('a self-overlapping name', () => mod().declaredAt(`${'a'.repeat(400_000)}x 1.0.0\n`, 'npm', name))
  assert.deepEqual(got, [])
})

test('pointsIntoVendored: a local target through node_modules or vendor, and no other (M11)', () => {
  const into = mod().pointsIntoVendored
  for (const spec of ['file:vendor/wrapper', 'link:../node_modules/x', 'portal:./vendor', './vendor/bar-1.0-py3-none-any.whl', 'file:///srv/vendor/pkg']) {
    assert.equal(into(spec), true, spec)
  }
  for (const spec of ['workspace:*', 'file:../shared', 'link:./vendors/x', './libs/foo', '.', 'file:my_vendor']) {
    assert.equal(into(spec), false, spec)
  }
})
