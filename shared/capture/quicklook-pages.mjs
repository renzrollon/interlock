// The pages of a document as Quick Look draws them, uncorrected and corrected (design "6"): for
// each slide a directory with `Preview-raw.html` and `Preview-png.html`. It starts `qlmanage` and
// `pdftocairo` and no browser; the project's own step screenshots the pages.
//
//   node quicklook-pages.mjs <document> <outdir>

import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, extname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

import { deiccPdf } from './deicc-pdf.mjs'
import { correctPreview } from './fix-preview.mjs'
import { writeSlideCopies } from './split-slides.mjs'

const start = (program, args) => execFileSync(program, args, { stdio: 'pipe' })

/** `run(program, args)` is all that starts a program. */
export function quicklookPages(document, outdir, { run = start } = {}) {
  const out = resolve(outdir)
  mkdirSync(out, { recursive: true })
  // Never under `out`: a step ended at its allowance leaves this directory, and what is under a
  // recipe's own output directory is published.
  const work = mkdtempSync(join(process.env.INTERLOCK_PROOF_WORK || tmpdir(), 'quicklook-'))
  try {
    const extension = extname(document)
    const name = basename(document, extension)
    // Only a deck is split; another type is converted whole.
    const inputs =
      extension.toLowerCase() === '.pptx' ? writeSlideCopies(document, join(work, 'decks'), name) : [resolve(document)]

    const previews = inputs.map(input => {
      const to = join(work, basename(input, extname(input)))
      mkdirSync(to)
      run('qlmanage', ['-o', to, '-p', input])
      const preview = join(to, `${basename(input)}.qlpreview`)
      if (!existsSync(join(preview, 'Preview.html'))) throw new Error(`qlmanage made no preview of ${basename(input)}`)
      return { preview, pages: join(out, basename(input, extname(input))), to }
    })

    let attachments = 0
    let tables = 0
    let bullets = 0
    for (const { preview, pages, to } of previews) {
      cpSync(preview, pages, { recursive: true })
      rmSync(join(pages, 'Preview.html'))
      let raw = readFileSync(join(preview, 'Preview.html'), 'utf8')
      let corrected = raw
      // The longest name first, so no name is replaced inside another.
      const pdfs = readdirSync(preview).filter(f => /\.pdf$/i.test(f)).sort((a, b) => b.length - a.length)
      for (const file of pdfs) {
        const stem = file.slice(0, -4)
        const flags = ['-png', '-singlefile', '-transp', '-r', '150']
        run('pdftocairo', [...flags, join(preview, file), join(pages, `${stem}.raw`)])
        deiccPdf(join(preview, file), join(to, file))
        run('pdftocairo', [...flags, join(to, file), join(pages, stem)])
        raw = raw.replaceAll(file, `${stem}.raw.png`)
        corrected = corrected.replaceAll(file, `${stem}.png`)
        attachments++
      }
      const fixed = correctPreview(corrected)
      tables += fixed.tables
      bullets += fixed.bullets
      writeFileSync(join(pages, 'Preview-raw.html'), raw)
      writeFileSync(join(pages, 'Preview-png.html'), fixed.html)
    }
    return `${outdir}: ${previews.length} pages of ${basename(document)}, ${attachments} attachments rendered without their colour profile, ${tables} table rules, ${bullets} bullets corrected`
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [document, outdir] = process.argv.slice(2)
  if (!outdir) {
    console.error('usage: quicklook-pages.mjs <document> <outdir>')
    process.exit(2)
  }
  console.log(quicklookPages(document, outdir))
}
