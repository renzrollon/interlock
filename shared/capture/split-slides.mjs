// The correction `one-slide-copies` (design "6"): Quick Look reuses fill images across the slides
// of one deck, so each slide is rendered from a copy whose presentation part lists only it.
// Every other part of a copy has the bytes of the original.
//
//   node split-slides.mjs <deck.pptx> <outdir> <name>   ->  <outdir>/<name>-s<N>.pptx

import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

import { declaredCorrections } from '../../lib/capture-recipes.mjs'
import { readZip, writeZip } from '../../lib/zip-read.mjs'

const PRESENTATION = 'ppt/presentation.xml'
const SLIDE_LIST = /(<((?:\w+:)?)sldIdLst\b[^>]*>)([\s\S]*?)(<\/\2sldIdLst>)/
const SLIDE = /<((?:\w+:)?sldId)\b(?:[^>]*?\/>|[^>]*>[\s\S]*?<\/\1>)/g

/** The copies written, in slide order. */
export function writeSlideCopies(deck, outdir, name) {
  const parts = readZip(readFileSync(deck)).map(entry => ({ name: entry.name, bytes: entry.bytes() }))
  const xml = parts.find(p => p.name === PRESENTATION)?.bytes.toString('utf8')
  const list = xml && SLIDE_LIST.exec(xml)
  const slides = list ? list[3].match(SLIDE) : null
  if (!slides) throw new Error(`${deck} lists no slide in ${PRESENTATION}`)
  mkdirSync(outdir, { recursive: true })
  return slides.map((slide, i) => {
    const one = Buffer.from(xml.replace(SLIDE_LIST, (all, open, prefix, body, close) => `${open}${slide}${close}`), 'utf8')
    const copy = join(outdir, `${name}-s${i + 1}.pptx`)
    writeFileSync(copy, writeZip(parts.map(p => (p.name === PRESENTATION ? { name: p.name, bytes: one } : p))))
    return copy
  })
}

export function splitSlides(deck, outdir, name) {
  const copies = writeSlideCopies(deck, outdir, name)
  return `${outdir}: ${copies.length} one-slide copies of ${deck}`
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [deck, outdir, name] = process.argv.slice(2)
  if (!name) {
    console.error('usage: split-slides.mjs <deck.pptx> <outdir> <name>')
    process.exit(2)
  }
  if (!declaredCorrections(process.env).includes('one-slide-copies')) {
    console.error('split-slides.mjs: the recipe does not declare one-slide-copies')
    process.exit(2)
  }
  console.log(splitSlides(deck, outdir, name))
}
