// The correction `colour-profile` (design "6"): Quick Look tags a deck's sRGB values with a gamma
// 1.8 profile, so every fill reads lighter. Each `[/ICCBased n 0 R]` colour space becomes the
// device space the profile stands for, and the cross-reference table is rebuilt.
//
//   node deicc-pdf.mjs <in.pdf> <out.pdf>
//
// It reads a PDF with a classic cross-reference table, which is what Quick Look writes.

import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { declaredCorrections } from '../../lib/capture-recipes.mjs'

const OBJECT = /(?<![\d.])(\d+)[ \t\r\n]+(\d+)[ \t\r\n]+obj\b/g
const ICC = /\[\s*\/ICCBased\s+(\d+)\s+\d+\s+R\s*\]/g
const BY_CHANNELS = { 1: 'DeviceGray', 3: 'DeviceRGB', 4: 'DeviceCMYK' }

/** -> [{ number, generation, head, rest }]: `rest` is the stream and what closes the object. */
function objectsOf(text) {
  const objects = []
  OBJECT.lastIndex = 0
  for (let match = OBJECT.exec(text); match; match = OBJECT.exec(text)) {
    const marks = /\bendobj\b|\bstream\r?\n/g
    marks.lastIndex = OBJECT.lastIndex
    let mark = marks.exec(text)
    let split = null
    if (mark && mark[0] !== 'endobj') {
      split = mark.index
      // A direct length steps over the data, which may hold any of these words.
      const length = /\/Length\s+(\d+)(?!\s+\d+\s+R)(?![\d])/.exec(text.slice(match.index, split))
      const past = length ? split + mark[0].length + Number(length[1]) : -1
      const exact = past >= 0 && /^\s*endstream/.test(text.slice(past, past + 12))
      const end = text.indexOf('endstream', exact ? past : split)
      marks.lastIndex = end < 0 ? text.length : end
      mark = marks.exec(text)
    }
    if (!mark) throw new Error(`object ${match[1]} is not closed`)
    const stop = mark.index + mark[0].length
    objects.push({
      number: Number(match[1]),
      generation: Number(match[2]),
      start: match.index,
      head: text.slice(match.index, split ?? stop),
      rest: split === null ? '' : text.slice(split, stop)
    })
    OBJECT.lastIndex = stop
  }
  return objects
}

/** -> { bytes, replaced }. The input's own bytes when there is nothing to replace. */
export function deicc(bytes) {
  const text = bytes.toString('latin1')
  const objects = objectsOf(text)
  const byNumber = new Map(objects.map(o => [o.number, o]))
  let replaced = 0
  for (const object of objects) {
    object.head = object.head.replace(ICC, (all, profile) => {
      const dictionary = byNumber.get(Number(profile))?.head ?? ''
      const name =
        /\/Alternate\s*\/(Device(?:RGB|Gray|CMYK))\b/.exec(dictionary)?.[1] ?? BY_CHANNELS[/\/N\s+(\d+)/.exec(dictionary)?.[1]]
      if (!name) return all
      replaced++
      return `/${name}`
    })
  }
  if (!replaced) return { bytes, replaced }

  const trailerAt = text.lastIndexOf('trailer')
  const trailer = trailerAt < 0 ? null : /<<([\s\S]*)>>/.exec(text.slice(trailerAt, text.indexOf('startxref', trailerAt)))?.[1]
  if (!trailer) throw new Error('no trailer: a PDF with a cross-reference stream is not supported')

  let out = text.slice(0, objects[0].start)
  const offsets = new Map()
  for (const o of objects) {
    offsets.set(o.number, [out.length, o.generation])
    out += `${o.head}${o.rest}\n`
  }
  const size = Math.max(...offsets.keys()) + 1
  const xref = out.length
  out += `xref\n0 ${size}\n0000000000 65535 f \n`
  for (let n = 1; n < size; n++) {
    const entry = offsets.get(n)
    out += entry ? `${String(entry[0]).padStart(10, '0')} ${String(entry[1]).padStart(5, '0')} n \n` : '0000000000 00000 f \n'
  }
  const kept = trailer.replace(/\/(?:Size|Prev|XRefStm)\s+\d+/g, '').trim()
  out += `trailer\n<< /Size ${size} ${kept} >>\nstartxref\n${xref}\n%%EOF\n`
  return { bytes: Buffer.from(out, 'latin1'), replaced }
}

export function deiccPdf(input, output) {
  const { bytes, replaced } = deicc(readFileSync(input))
  writeFileSync(output, bytes)
  return `${output}: ${replaced} ICC colour spaces -> Device`
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [input, output] = process.argv.slice(2)
  if (!output) {
    console.error('usage: deicc-pdf.mjs <in.pdf> <out.pdf>')
    process.exit(2)
  }
  if (!declaredCorrections(process.env).includes('colour-profile')) {
    console.error('deicc-pdf.mjs: the recipe does not declare colour-profile')
    process.exit(2)
  }
  console.log(deiccPdf(input, output))
}
