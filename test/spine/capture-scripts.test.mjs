// The document corrections (proof-capture: "The document corrections SHALL each change one named
// thing and say what they changed").
//
// Each script of `shared/capture/` exports its function, which returns the one line the script
// prints when started as a script:
//   split-slides.mjs     splitSlides(deck, outdir, name)
//   deicc-pdf.mjs        deiccPdf(input, output)
//   fix-preview.mjs      fixPreview(input, output)
//   quicklook-pages.mjs  quicklookPages(document, outdir, { run })
// `run` takes a program and its argument list, as `execFileSync` does, and is all that starts a
// program. The fixtures are built here, and each script is read through `await import`.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const scriptPath = name => fileURLToPath(new URL(`../../shared/capture/${name}.mjs`, import.meta.url))
const load = name => import(`../../shared/capture/${name}.mjs`)
const zip = () => import('../../lib/zip-read.mjs')

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'interlock-capture-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function started(name, ...args) {
  const r = spawnSync(process.execPath, [scriptPath(name), ...args], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.trim()
}

const SLD = [256, 257, 258].map((id, i) => `<p:sldId id="${id}" r:id="rId${i + 2}"/>`)
async function writeDeck(path, slides = 3) {
  const { writeZip } = await zip()
  const parts = {
    '[Content_Types].xml': '<Types/>',
    'ppt/presentation.xml': `<?xml version="1.0"?><p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst>${SLD.slice(0, slides).join('')}</p:sldIdLst><p:sldSz cx="1" cy="1"/></p:presentation>`,
    'ppt/_rels/presentation.xml.rels': '<Relationships/>',
    'ppt/media/image1.png': 'not really an image \u0000\u0001\u0002'
  }
  for (let i = 1; i <= slides; i++) parts[`ppt/slides/slide${i}.xml`] = `<p:sld>slide ${i}</p:sld>`
  writeFileSync(path, writeZip(Object.entries(parts).map(([name, body]) => ({ name, bytes: Buffer.from(body) }))))
  return path
}

async function entries(path) {
  const { readZip } = await zip()
  return new Map(readZip(readFileSync(path)).map(e => [e.name, Buffer.from(e.bytes())]))
}

/** A PDF with a true cross-reference table; object 4 is the colour space, object 5 its profile. */
function pdf(profile = '/N 3') {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 10 10] /Resources << /ColorSpace << /CS0 4 0 R >> >> >>',
    '[/ICCBased 5 0 R]',
    `<< ${profile} /Length 4 >>\nstream\nICC!\nendstream`
  ]
  let out = '%PDF-1.4\n'
  const offsets = objects.map((body, i) => {
    const at = out.length
    out += `${i + 1} 0 obj\n${body}\nendobj\n`
    return at
  })
  const xref = out.length
  out += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map(o => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`
  out += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`
  return Buffer.from(out, 'latin1')
}

/** Every offset of the cross-reference table that `startxref` names points at its own object. */
function assertXref(bytes) {
  const text = bytes.toString('latin1')
  const at = Number(/startxref\s+(\d+)\s+%%EOF/.exec(text)[1])
  assert.ok(text.startsWith('xref', at), 'startxref points at the table')
  const rows = [...text.slice(at, text.indexOf('trailer', at)).matchAll(/(\d{10}) \d{5} ([nf])/g)]
  assert.equal(rows.length, 6)
  rows.forEach((row, n) => {
    if (row[2] === 'n') assert.ok(text.startsWith(`${n} 0 obj`, Number(row[1])), `object ${n}`)
  })
}

const RULE = '.t1 {margin-top:5px; margin-left:10px; margin-bottom:5px; margin-right:10px; display:table; width:400px; height:100px;}'
const page = (rule, body) => `<!DOCTYPE html>\n<html><head><style>\n${rule}\n</style></head>\n<body>${body}</body></html>\n`
const BULLET = '<p><span style="margin-left:-18px; color:#000000;">•</span><span style="color:#000080;">Ship it</span></p>'

test('capture script: Happy path — one copy per slide, every other part the same', async t => {
  const dir = temp(t)
  const deck = await writeDeck(join(dir, 'deck.pptx'))
  const out = join(dir, 'out')
  mkdirSync(out)
  const { splitSlides } = await load('split-slides')
  const line = await splitSlides(deck, out, 'talk')
  assert.equal(typeof line, 'string')
  assert.deepEqual(readdirSync(out).sort(), ['talk-s1.pptx', 'talk-s2.pptx', 'talk-s3.pptx'])
  const original = await entries(deck)
  for (let n = 1; n <= 3; n++) {
    const copy = await entries(join(out, `talk-s${n}.pptx`))
    assert.deepEqual([...copy.keys()].sort(), [...original.keys()].sort())
    const listed = copy.get('ppt/presentation.xml').toString().match(/<p:sldId\s[^>]*>/g)
    assert.deepEqual(listed, [SLD[n - 1]], `copy ${n}`)
    for (const [name, bytes] of original) {
      if (name !== 'ppt/presentation.xml') assert.ok(bytes.equals(copy.get(name)), `${n}: ${name}`)
    }
  }
  const printed = started('split-slides', deck, out, 'again')
  assert.equal(printed.split('\n').length, 1)
})

test('capture script: Happy path — a tagged colour space becomes the device one', async t => {
  const dir = temp(t)
  const input = join(dir, 'in.pdf')
  writeFileSync(input, pdf())
  const output = join(dir, 'out.pdf')
  const { deiccPdf } = await load('deicc-pdf')
  const line = await deiccPdf(input, output)
  assert.match(line, /1 ICC colour spaces -> Device/)
  const after = readFileSync(output)
  assert.match(after.toString('latin1'), /4 0 obj\s+\/DeviceRGB\s+endobj/)
  assert.ok(!after.includes('ICCBased'))
  assertXref(after)
  assert.match(started('deicc-pdf', input, join(dir, 'two.pdf')), /1 ICC colour spaces -> Device/)
})

test('capture script: the alternate name of the profile wins, else its channel count', async t => {
  const dir = temp(t)
  const { deiccPdf } = await load('deicc-pdf')
  for (const [profile, want] of [['/N 4 /Alternate /DeviceGray', 'DeviceGray'], ['/N 4', 'DeviceCMYK'], ['/N 1', 'DeviceGray']]) {
    const input = join(dir, 'in.pdf')
    writeFileSync(input, pdf(profile))
    await deiccPdf(input, join(dir, 'out.pdf'))
    const after = readFileSync(join(dir, 'out.pdf'))
    assert.match(after.toString('latin1'), new RegExp(`4 0 obj\\s+/${want}\\s+endobj`), profile)
    assertXref(after)
  }
})

test("capture script: Happy path — insets move inside the box and a bullet takes its run's colour", async t => {
  const dir = temp(t)
  const input = join(dir, 'in.html')
  writeFileSync(input, page(RULE, BULLET))
  const output = join(dir, 'out.html')
  const { fixPreview } = await load('fix-preview')
  const line = await fixPreview(input, output)
  assert.match(line, /1 table rules?, 1 bullets? corrected/)
  const html = readFileSync(output, 'utf8')
  assert.match(html, /width:\s*380px/)
  assert.match(html, /height:\s*90px/)
  const bullet = /<span[^>]*>•<\/span>/.exec(html)[0]
  assert.match(bullet, /#000080/)
  assert.ok(!bullet.includes('#000000'), bullet)
  assert.ok(!/margin-left:\s*-/.test(bullet), bullet)
  assert.match(bullet, /display:\s*inline-block/)
  assert.match(bullet, /width:\s*18px/)
  assert.ok(html.includes('<span style="color:#000080;">Ship it</span>'))
})

test('capture script: Edge case — a page with nothing to correct', async t => {
  const dir = temp(t)
  const input = join(dir, 'in.html')
  writeFileSync(input, page('.p1 {margin:0px; width:400px;}', '<p><span style="color:#000080;">A - b</span></p>\r\n'))
  const output = join(dir, 'out.html')
  const { fixPreview } = await load('fix-preview')
  assert.match(await fixPreview(input, output), /0 table rules, 0 bullets corrected/)
  assert.ok(readFileSync(output).equals(readFileSync(input)))
  assert.match(started('fix-preview', input, output), /0 table rules, 0 bullets corrected/)
})

test('capture script: Edge case — the pages script runs the tools in order', async t => {
  const dir = temp(t)
  const deck = await writeDeck(join(dir, 'deck.pptx'), 2)
  const out = join(dir, 'out')
  mkdirSync(out)
  const calls = []
  const tagged = []
  const run = (...args) => {
    const argv = args.flat().filter(word => typeof word === 'string')
    calls.push(argv)
    const tool = basename(argv[0])
    if (tool === 'qlmanage') {
      const to = argv[argv.indexOf('-o') + 1]
      const preview = join(to, `${basename(argv.at(-1))}.qlpreview`)
      mkdirSync(preview, { recursive: true })
      writeFileSync(join(preview, 'Preview.html'), page(RULE, `<img src="Attachment1.pdf">${BULLET}`))
      writeFileSync(join(preview, 'Attachment1.pdf'), pdf())
    }
    if (tool === 'pdftocairo') {
      tagged.push(readFileSync(argv.at(-2)).includes('ICCBased'))
      writeFileSync(`${argv.at(-1)}.png`, 'png')
    }
    return ''
  }
  const { quicklookPages } = await load('quicklook-pages')
  await quicklookPages(deck, out, { run })

  const tools = calls.map(argv => basename(argv[0]))
  assert.deepEqual([...new Set(tools)].sort(), ['pdftocairo', 'qlmanage'], 'no call starts a browser')
  assert.equal(tools.filter(x => x === 'qlmanage').length, 2)
  assert.deepEqual(tools.slice(0, 2), ['qlmanage', 'qlmanage'])
  assert.deepEqual(tagged, [true, false, true, false], 'before and after the colour correction, per attachment')
  for (const argv of calls.filter(a => basename(a[0]) === 'pdftocairo')) {
    for (const flag of ['-png', '-singlefile', '-transp']) assert.ok(argv.includes(flag), flag)
    assert.equal(argv[argv.indexOf('-r') + 1], '150')
  }
  const written = readdirSync(out, { recursive: true }).map(String)
  for (const name of ['Preview-raw.html', 'Preview-png.html']) {
    assert.equal(written.filter(p => basename(p) === name).length, 2, name)
  }
})

test('capture script: the pages script works outside the published directory, in the recipe\'s own when there is one', async t => {
  const dir = temp(t)
  const deck = await writeDeck(join(dir, 'deck.pptx'), 1)
  const out = join(dir, 'out')
  const work = join(dir, 'work')
  mkdirSync(work)
  const { quicklookPages } = await load('quicklook-pages')
  const before = process.env.INTERLOCK_PROOF_WORK
  t.after(() => (before === undefined ? delete process.env.INTERLOCK_PROOF_WORK : (process.env.INTERLOCK_PROOF_WORK = before)))
  for (const set of [work, undefined]) {
    if (set) process.env.INTERLOCK_PROOF_WORK = set
    else delete process.env.INTERLOCK_PROOF_WORK
    let used = null
    let published = null
    const run = (program, args) => {
      used = args[args.indexOf('-o') + 1]
      // What a step ended here would leave under `out`.
      published = readdirSync(out, { recursive: true })
      throw new Error('ended')
    }
    assert.throws(() => quicklookPages(deck, out, { run }), /ended/)
    assert.ok(used && !used.startsWith(`${out}/`), `${used} is under the published directory`)
    assert.equal(used.startsWith(`${work}/`), Boolean(set), used)
    assert.deepEqual(published, [])
  }
  assert.deepEqual(readdirSync(work), [], 'the work directory is left')
})

test('capture script: Failure — a recipe that declares one correction of four', async t => {
  const dir = temp(t)
  const deck = await writeDeck(join(dir, 'deck.pptx'), 2)
  const tagged = []
  const run = (tool, argv) => {
    if (tool === 'qlmanage') {
      const preview = join(argv[argv.indexOf('-o') + 1], `${basename(argv.at(-1))}.qlpreview`)
      mkdirSync(preview, { recursive: true })
      writeFileSync(join(preview, 'Preview.html'), page(RULE, `<img src="Attachment1.pdf">${BULLET}`))
      writeFileSync(join(preview, 'Attachment1.pdf'), pdf())
      return
    }
    tagged.push(readFileSync(argv.at(-2)).includes('ICCBased'))
    writeFileSync(`${argv.at(-1)}.png`, 'png')
  }
  const { quicklookPages } = await load('quicklook-pages')
  const line = quicklookPages(deck, join(dir, 'one'), { run, corrections: ['colour-profile'] })
  assert.deepEqual(readdirSync(join(dir, 'one')), ['deck'], 'the deck is not split')
  assert.deepEqual(tagged.splice(0), [true, false])
  const html = readFileSync(join(dir, 'one', 'deck', 'Preview-png.html'), 'utf8')
  assert.ok(html.includes(RULE) && html.includes(BULLET), html)
  assert.match(line, /without their colour profile, 0 table rules, 0 bullets corrected; not declared, so not applied: one-slide-copies, text-insets, bullets$/)

  assert.match(quicklookPages(deck, join(dir, 'none'), { run, corrections: [] }), /with their colour profile.*not applied: one-slide-copies, colour-profile, text-insets, bullets$/)
  assert.deepEqual(tagged.splice(0), [true, true])
  assert.doesNotMatch(quicklookPages(deck, join(dir, 'all'), { run }), /not declared/)

  // A step's own scripts are held to the same list, which it finds in its environment.
  const html1 = join(dir, 'in.html')
  writeFileSync(html1, page(RULE, BULLET))
  writeFileSync(join(dir, 'in.pdf'), pdf())
  const as = (declared, name, ...args) => spawnSync(process.execPath, [scriptPath(name), ...args], { encoding: 'utf8', env: { ...process.env, INTERLOCK_PROOF_CORRECTIONS: declared } })
  const refusals = [
    ['fix-preview', [html1, join(dir, 'x.html')], /neither text-insets nor bullets/, 'x.html'],
    ['split-slides', [deck, join(dir, 'x-decks'), 'deck'], /one-slide-copies/, 'x-decks']
  ]
  for (const [name, args, why, left] of refusals) {
    const r = as('colour-profile', name, ...args)
    assert.equal(r.status, 2, name)
    assert.match(r.stderr, why)
    assert.ok(!readdirSync(dir).includes(left), `${name} wrote ${left}`)
  }
  assert.equal(as('bullets', 'deicc-pdf', join(dir, 'in.pdf'), join(dir, 'x.pdf')).status, 2)
  assert.equal(as('colour-profile', 'deicc-pdf', join(dir, 'in.pdf'), join(dir, 'y.pdf')).status, 0)
  assert.match(as('bullets', 'fix-preview', html1, join(dir, 'y.html')).stdout, /0 table rules, 1 bullets corrected/)
})
