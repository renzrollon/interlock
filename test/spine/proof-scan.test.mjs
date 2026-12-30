// The scan of the settle tester (proof-comment): what a file or a shown text may not carry.
//
// `lib/proof-scan.mjs` exports `scanFile({ name, bytes, allow, deny, userName, userEmail, home })
// -> { read, hits: [{ kind, field, line }] }`, `cleanShown(text, { home }) -> { text, replaced }`
// and `scanText(text, { allow, deny, userName, userEmail }) -> hits`. A hit never holds the value.
//
// The fixtures are built here. Office archives go through `writeZip([{ name, bytes }])`, read with
// `await import` so this file links before the module lands.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { deflateSync } from 'node:zlib'

const scanModule = () => import('../../lib/proof-scan.mjs')

const NAME = 'Mark Able'
const TOKEN = 'glpat-' + 'Ab3dEf6hIj9kLm2nOp5q'

async function scan(name, bytes, extra = {}) {
  const { scanFile } = await scanModule()
  return scanFile({ name, bytes: Buffer.from(bytes), allow: [], deny: [], userName: NAME, userEmail: 'mark@acme.io', home: '/Users/markable', ...extra })
}

const kinds = r => r.hits.map(h => h.kind).sort()
/** A hit's kind with its field, whether or not the kind already names the field. */
const label = h => (h.field && !String(h.kind).includes(h.field) ? `${h.kind} ${h.field}` : String(h.kind))

async function office(parts) {
  const { writeZip } = await import('../../lib/zip-read.mjs')
  return writeZip(Object.entries(parts).map(([name, body]) => ({ name, bytes: Buffer.from(body) })))
}

const core = creator => `<?xml version="1.0"?><cp:coreProperties xmlns:cp="c" xmlns:dc="d"><dc:creator>${creator}</dc:creator><cp:lastModifiedBy></cp:lastModifiedBy></cp:coreProperties>`
const app = company => `<?xml version="1.0"?><Properties><Company>${company}</Company><Manager></Manager></Properties>`
const slide = text => `<?xml version="1.0"?><p:sld xmlns:p="p" xmlns:a="a">\n<a:t>${text}</a:t>\n</p:sld>`
const deck = (extra = {}, { creator = '', company = '' } = {}) =>
  office({ 'docProps/core.xml': core(creator), 'docProps/app.xml': app(company), 'ppt/slides/slide1.xml': slide('Quarterly plan'), ...extra })

function crc(bytes) {
  let c = 0xffffffff
  for (const b of bytes) {
    c ^= b
    for (let k = 0; k < 8; k++) c = c & 1 ? (c >>> 1) ^ 0xedb88320 : c >>> 1
  }
  return (c ^ 0xffffffff) >>> 0
}
const u32 = n => {
  const b = Buffer.alloc(4)
  b.writeUInt32BE(n)
  return b
}
const chunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), Buffer.from(data)])
  return Buffer.concat([u32(body.length - 4), body, u32(crc(body))])
}
const png = (extra = [], idat = deflateSync(Buffer.alloc(2))) =>
  Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    chunk('IHDR', Buffer.concat([u32(1), u32(1), Buffer.from([8, 0, 0, 0, 0])])),
    ...extra,
    chunk('IDAT', idat),
    chunk('IEND', Buffer.alloc(0))
  ])

const segment = (marker, data) => {
  const body = Buffer.from(data, 'latin1')
  const head = Buffer.from([0xff, marker, 0, 0])
  head.writeUInt16BE(body.length + 2, 2)
  return Buffer.concat([head, body])
}
const jpeg = (...segments) =>
  Buffer.concat([
    Buffer.from([0xff, 0xd8]),
    segment(0xe0, 'JFIF\0\x01\x02\0\0\x01\0\x01\0\0'),
    ...segments,
    segment(0xda, '\x01\x01\0\0\x3f\0'),
    Buffer.from([0x12, 0x34, 0xff, 0xd9])
  ])
const exif = segment(0xe1, 'Exif\0\0MM\0*\0\0\0\x08\0\0')

const pdf = (...objects) =>
  Buffer.concat([
    Buffer.from('%PDF-1.7\n'),
    ...objects.flatMap((o, i) => [Buffer.from(`${i + 1} 0 obj\n`), Buffer.from(o), Buffer.from('\nendobj\n')]),
    Buffer.from('trailer\n<< /Root 1 0 R >>\n%%EOF\n')
  ])
const stream = (dict, body) =>
  Buffer.concat([Buffer.from(`<< ${dict} /Length ${body.length} >>\nstream\n`), body, Buffer.from('\nendstream')])

test('proof scan: Happy path — clean files', async () => {
  const transcript = 'TAP version 13\nok 1 - adds two numbers\n# tests 1\n# pass 1\n'
  for (const [name, bytes] of [['a.png', png()], ['d.pptx', await deck()], ['unit.log', transcript]]) {
    const r = await scan(name, bytes)
    assert.deepEqual(r.hits, [], name)
    assert.equal(r.read, true, name)
  }
})

test('proof scan: Failure — a deck that names its author', async () => {
  const r = await scan('d.pptx', await deck({}, { creator: 'Jane Doe', company: 'Acme Holdings' }))
  assert.deepEqual(r.hits.map(label).sort(), ['document property Company', 'document property creator'])
  assert.ok(!JSON.stringify(r.hits).includes('Jane') && !JSON.stringify(r.hits).includes('Acme'))
})

test('proof scan: Failure — an image with Exif data, and a PDF with an author', async () => {
  const cases = [
    ['a.jpg', jpeg(exif), /exif/i],
    ['b.png', png([chunk('eXIf', 'MM\0*\0\0\0\x08')]), /exif/i],
    ['c.png', png([chunk('tEXt', 'Comment\0made on my laptop')]), /comment|text/i],
    ['d.pdf', pdf('<< /Type /Catalog >>', '<< /Author (Jane Doe) >>'), /author/i],
    ['e.pptx', await deck({ 'ppt/media/image1.jpeg': jpeg(exif) }), /exif/i]
  ]
  for (const [name, bytes, said] of cases) {
    const r = await scan(name, bytes)
    assert.equal(r.hits.length, 1, name)
    assert.match(label(r.hits[0]), said, name)
  }
  assert.deepEqual((await scan('s.png', png([chunk('tEXt', 'Software\0shooter 1.0')]))).hits, [], 'a Software chunk')
  assert.deepEqual((await scan('ok.jpg', jpeg(segment(0xfe, 'CREATOR: gd')), { allow: ['CREATOR: gd'] })).hits, [], 'an allowed comment')
})

test('proof scan: Failure — text that names a person or carries a token', async () => {
  const mail = await scan('unit.log', 'start\nowner: jane@acme.io\n')
  assert.deepEqual(kinds(mail), ['email address'])
  assert.equal(mail.hits[0].line, 2)
  const named = await scan('d.pptx', await deck({ 'ppt/slides/slide2.xml': slide('by MARK ABLE') }))
  assert.deepEqual(kinds(named), ['git user name'])
  assert.equal(named.hits[0].line, 2)
  const page = await scan('page.html', '<p>\n<a href="https://a.test/x?private_token=abc">x</a>\n</p>\n')
  assert.deepEqual(kinds(page), ['secret'])
  assert.equal(page.hits[0].line, 2)
  const all = JSON.stringify([mail.hits, named.hits, page.hits])
  for (const value of ['jane@', 'MARK', 'abc']) assert.ok(!all.includes(value), value)
})

test('proof scan: Edge case — an allowed value and a denied string', async () => {
  const d = await scan('d.pptx', await deck({}, { creator: 'PptxGenJS' }), { allow: ['PptxGenJS'] })
  assert.deepEqual(d.hits, [])
  const t = await scan('unit.log', 'opened project falcon\n', { deny: ['Project Falcon'] })
  assert.deepEqual(kinds(t), ['denied string'])
  const both = await scan('unit.log', 'opened Project Falcon\n', { deny: ['Project Falcon'], allow: ['Project Falcon'] })
  assert.deepEqual(kinds(both), ['denied string'])
})

test('proof scan: Edge case — a file that cannot be read as its type', async () => {
  const r = await scan('deck.pptx', 'this is not an archive')
  assert.deepEqual(kinds(r), ['could not be read as an Office document'])
})

test('proof scan: a type with no rule is not read and has no hit', async () => {
  for (const name of ['bundle.zip', 'talk.key', 'a.gif', 'a.webp']) {
    const r = await scan(name, `jane@acme.io ${TOKEN}`)
    assert.equal(r.read, false, name)
    assert.deepEqual(r.hits, [], name)
  }
})

test('proof scan: Edge case — compressed bytes that look like an address', async () => {
  const stored = deflateSync(Buffer.from('a@b.com'), { level: 0 })
  assert.ok(stored.includes('a@b.com'))
  const image = png([], stored)
  for (const [name, bytes] of [
    ['a.png', image],
    ['a.pdf', pdf('<< /Type /Catalog >>', stream('/Filter /FlateDecode', stored))],
    ['a.pptx', await deck({ 'ppt/media/image1.png': image })]
  ]) {
    assert.deepEqual((await scan(name, bytes)).hits, [], name)
  }
})

test('proof scan: Failure — an author in a compressed object, and one in XMP', async () => {
  const inStream = pdf(
    '<< /Type /Catalog >>',
    stream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', deflateSync(Buffer.from('5 0 << /Author (Jane Doe) >>')))
  )
  const xmp = '<x:xmpmeta><rdf:RDF><dc:creator><rdf:Seq><rdf:li>Jane Doe</rdf:li></rdf:Seq></dc:creator></rdf:RDF></x:xmpmeta>'
  const metadata = pdf('<< /Type /Catalog >>', stream('/Type /Metadata /Subtype /XML /Filter /FlateDecode', deflateSync(Buffer.from(xmp))))
  const jpg = jpeg(segment(0xe1, `http://ns.adobe.com/xap/1.0/\0${xmp}`))
  for (const [name, bytes, said] of [['o.pdf', inStream, /author/i], ['m.pdf', metadata, /creator|author/i], ['x.jpg', jpg, /xmp/i]]) {
    const r = await scan(name, bytes)
    assert.ok(r.hits.length >= 1, name)
    assert.ok(r.hits.some(h => said.test(label(h))), `${name}: ${JSON.stringify(r.hits)}`)
  }
})

test('proof scan: Edge case — a stream that cannot be inflated', async () => {
  const bytes = pdf('<< /Type /Catalog >>', stream('/Type /ObjStm /N 1 /First 4 /Filter /FlateDecode', Buffer.from('not deflate data')))
  const r = await scan('b.pdf', bytes)
  assert.equal(r.read, false)
  assert.deepEqual(r.hits, [])
})

test('proof scan: Failure — a secret and a name that colour codes hide', async () => {
  const { cleanShown, scanText } = await scanModule()
  const raw = [
    `a \u001b[31m${TOKEN}\u001b[0m`,
    `b ${TOKEN.slice(0, 12)}\u001b[1m${TOKEN.slice(12)}`,
    `c ${TOKEN.slice(0, 12)}\u200b${TOKEN.slice(12)}`,
    `\u001b[1m${NAME}`
  ].join('\n')
  const clean = cleanShown(raw, { home: '/Users/markable' })
  assert.equal(clean.text.split('[secret]').length - 1, 3, clean.text)
  assert.ok(!clean.text.includes('glpat'))
  assert.equal(clean.replaced, 3)
  const hits = scanText(clean.text, { allow: [], deny: [], userName: NAME, userEmail: 'mark@acme.io' })
  assert.ok(hits.some(h => h.kind === 'git user name'), JSON.stringify(hits))
})

test('proof scan: Edge case — two secrets with nothing between them', async () => {
  const { cleanShown } = await scanModule()
  const raw = 'AKIAABCDEFGHIJKLMNOPghp_Ab3dEf6hIj9kLm2nOp5qRs8t\n/Users/markable/Users/markable\n'
  const once = cleanShown(raw, { home: '/Users/markable' })
  assert.ok(!/AKIA|ghp_|markable/.test(once.text), once.text)
  assert.equal(once.replaced, 2)
  const twice = cleanShown(once.text, { home: '/Users/markable' })
  assert.deepEqual(twice, { text: once.text, replaced: 0 })
})

test('proof scan: cleaning keeps path parts that only begin like the home directory', async () => {
  const { cleanShown } = await scanModule()
  const raw = 'a /Users/markable-old/x and /srv/Users/markable and /Users/markable.bak'
  assert.equal(cleanShown(raw, { home: '/Users/markable' }).text, raw)
  const inside = cleanShown('at /Users/markable/app, in /Users/markable.', { home: '/Users/markable' }).text
  assert.ok(!inside.includes('markable'), inside)
})

test('proof scan: cleaning makes line endings one and removes override characters', async () => {
  const { cleanShown } = await scanModule()
  const r = cleanShown('one\r\ntwo\rthree \u202eeerht \u0007', { home: '/Users/markable' })
  assert.equal(r.text, 'one\ntwo\nthree eerht ')
})

test('proof scan: Failure — a page and a deck to upload', async () => {
  const page = await scan('page.html', `<p>\nkey ${TOKEN}\n</p>\n`)
  assert.deepEqual(page.hits.map(h => [h.kind, h.line]), [['secret', 2]])
  const d = await scan('d.pptx', await deck({ 'ppt/slides/slide2.xml': slide('/Users/markable/work/chart.png') }))
  assert.deepEqual(kinds(d), ['home directory'])
  const all = JSON.stringify([page.hits, d.hits])
  assert.ok(!all.includes('glpat') && !all.includes('/Users/'))
})

test('proof scan: Edge case — a password that is allowed, and one that only looks alike', async () => {
  const allowed = 'postgres://postgres:postgres@db:5432/app'
  const page = `${allowed}\npostgres://postgres:hunter2@prod/app\npostgres://postgres:p@prod/app\n`
  const r = await scan('page.html', page, { allow: [allowed] })
  assert.deepEqual(r.hits.map(h => [h.kind, h.line]), [['secret', 2], ['secret', 3]])
})

test('proof scan: Edge case — shown text that only looks like a secret', async () => {
  const { cleanShown, scanText } = await scanModule()
  const commit = '0123456789abcdef0123456789abcdef01234567'
  const first = 'sends authorization = undefined when signed out'
  const rest = `sk-loading-spinner-container\n${commit}`
  const clean = cleanShown(`${first}\n${rest}`, { home: '/Users/markable' })
  assert.equal(clean.replaced, 1)
  assert.ok(clean.text.split('\n')[0].includes('[secret]'), clean.text)
  assert.ok(clean.text.endsWith(rest), clean.text)
  assert.deepEqual(scanText(clean.text, { allow: [], deny: [], userName: NAME }), [])
  assert.deepEqual((await scan('unit.log', `${first}\n${rest}\n`)).hits, [], 'a transcript is cleaned, not refused')
})

test('proof scan: Happy path — terminal output that names nobody', async () => {
  const text = 'git@github.com:o/r.git\nleft-pad@1.3.0\nuser@host\ndev@example.com\nmax 3 retries\n'
  const r = await scan('unit.log', text, { userName: 'Max', userEmail: 'max@acme.io' })
  assert.deepEqual(r.hits, [])
})

test('proof scan: Failure — a name as whole words, in another letter case', async () => {
  const r = await scan('unit.log', 'by mark able\nremark ables\n')
  assert.deepEqual(r.hits.map(h => [h.kind, h.line]), [['git user name', 1]])
})

test('proof scan: the repository email counts even at a host that would not', async () => {
  const r = await scan('unit.log', 'DEV@example.com\n', { userEmail: 'dev@example.com' })
  assert.equal(r.hits.length, 1)
})

test('proof scan: Failure — a workbook inside a deck', async () => {
  const workbook = await office({ 'docProps/core.xml': core('Jane Real'), 'xl/workbook.xml': '<workbook/>' })
  const named = await scan('d.pptx', await deck({ 'ppt/embeddings/Workbook1.xlsx': workbook }))
  assert.equal(named.read, true)
  assert.deepEqual(named.hits.map(label), ['document property creator'])
  // As a metafile keeps text, with a zero byte between the letters, where no rule finds the name.
  const emf = Buffer.concat([Buffer.from([1, 0, 0, 0, 0x6c, 0, 0, 0]), Buffer.from('Jane Real', 'utf16le')])
  const drawn = await scan('d.pptx', await deck({ 'ppt/media/image1.emf': emf }))
  assert.equal(drawn.read, false)
  assert.match(drawn.reason, /holds a part the scan cannot read \(\.emf\)/)
})

test('proof scan: a text inside a deck has the rules of a file', async () => {
  const r = await scan('d.pptx', await deck({ 'ppt/embeddings/notes.txt': `from bob@corp-mail.dev\nkey ${TOKEN}\n` }))
  assert.deepEqual([...new Set(kinds(r))], ['email address', 'secret'])
})

test('proof scan: documents nested too deep are left out, and do not hang the scan', async () => {
  let inner = await office({ 'docProps/core.xml': core('Jane Real') })
  for (let i = 0; i < 12; i++) inner = await office({ 'word/embeddings/inner.docx': inner })
  const r = await scan('d.docx', inner)
  assert.equal(r.read, false)
  assert.ok(r.reason, 'no reason was given')
})

test('proof scan: Edge case — an image named by its pixel density', async () => {
  const r = await scan('build.log', 'dist/logo@2x.png 4 kB\ndist/logo@1.5x.3f2a1b.webp 2 kB\n')
  assert.deepEqual(r.hits, [])
  const person = await scan('build.log', 'dist/logo@2x.png\nbob@2x.corp-mail.dev\n')
  assert.deepEqual(person.hits.map(h => [h.kind, h.line]), [['email address', 2]], 'a host that only begins like a density')
})

test('proof scan: Failure — data after the end of an image', async () => {
  const zeros = Buffer.alloc(16)
  for (const [name, clean] of [['a.png', png()], ['a.jpg', jpeg()]]) {
    assert.deepEqual(kinds(await scan(name, Buffer.concat([clean, jpeg(exif)]))), ['data after the end of the image'], name)
    assert.deepEqual((await scan(name, Buffer.concat([clean, zeros]))).hits, [], `${name} with padding`)
  }
})

test('proof scan: Failure — an address in a private chunk', async () => {
  const address = 'quentin@corp-mail.dev'
  const images = [
    ['a.png', png([chunk('prVt', `\0\x01${address}\0`)])],
    ['b.png', png([chunk('tEXt', `Software\0${address}`)])],
    ['c.jpg', jpeg(segment(0xe4, `NOTE\0${address}`))],
    ['d.pptx', await deck({ 'ppt/media/image1.png': png([chunk('prVt', address)]) })]
  ]
  for (const [name, bytes] of images) assert.deepEqual(kinds(await scan(name, bytes)), ['email address in its data'], name)
  assert.deepEqual(kinds(await scan('e.png', png([chunk('prVt', 'a denied word')]), { deny: ['denied word'] })), ['denied string in its data'])
  // What a picture or a colour profile holds is no text.
  const plain = png([chunk('pHYs', Buffer.alloc(9, 1)), chunk('iDOT', Buffer.alloc(28, 2)), chunk('tEXt', 'Software\0shooter 1.0')], Buffer.from(address))
  assert.deepEqual((await scan('f.png', plain)).hits, [])
  assert.deepEqual((await scan('g.jpg', jpeg(segment(0xe2, 'ICC_PROFILE\0\x01\x01'), segment(0xee, 'Adobe\0d\0\0\0\0\0')))).hits, [])
})

test('proof scan: Failure — a document with a comment or a leftover behind its end', async () => {
  const { writeZip } = await import('../../lib/zip-read.mjs')
  const clean = await deck()
  const comment = Buffer.concat([clean, Buffer.from('made on my laptop')])
  comment.writeUInt16LE('made on my laptop'.length, clean.length - 2)
  // An editor that writes in place leaves the old part in front: its archive, without the directory, before this one.
  const old = Buffer.from(writeZip([{ name: 'ppt/slides/old.xml', bytes: Buffer.from('written by Quentin'), stored: true }])).subarray(0, 66)
  const stale = Buffer.concat([old, clean])
  const end = stale.length - 22
  const start = stale.readUInt32LE(end + 16) + old.length
  stale.writeUInt32LE(start, end + 16)
  for (let at = start; at < end; at += 46 + stale.readUInt16LE(at + 28)) stale.writeUInt32LE(stale.readUInt32LE(at + 42) + old.length, at + 42)
  const left = 'data that is no part of the document'
  for (const [name, bytes, want] of [
    ['clean.pptx', clean, []], ['comment.pptx', comment, [left]], ['left.docx', Buffer.concat([clean, Buffer.from('left over')]), [left]],
    ['stale.pptx', stale, [left]], ['padded.xlsx', Buffer.concat([clean, Buffer.alloc(8)]), []]
  ]) assert.deepEqual(kinds(await scan(name, bytes)), want, name)
})

test("proof scan: a unit's instance and a package's version are no address", async () => {
  const text = 'started getty@tty1.service, dbus@1.socket and tool@2.0.0-next.rc'
  assert.deepEqual(kinds(await scan('run.txt', Buffer.from(text))), [])
  assert.deepEqual(kinds(await scan('run.txt', Buffer.from(`${text}, asked quentin@corp-mail.dev`))), ['email address'])
})

test('proof scan: a document that says its parts are huge is left out, and not inflated', async () => {
  const bytes = await deck()
  const start = bytes.readUInt32LE(bytes.length - 22 + 16)
  bytes.writeUInt32LE(300 * 1024 * 1024, start + 24)
  assert.deepEqual(await scan('a.pptx', bytes), { read: false, hits: [], reason: 'its parts are larger than what the scan reads' })
  const { readZip } = await import('../../lib/zip-read.mjs')
  assert.throws(() => readZip(bytes, { most: 1024 }), /larger than what is read/)
  assert.equal(readZip(bytes).length, 3, 'a caller with no bound still lists them')
})
