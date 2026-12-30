// The corrections `text-insets` and `bullets` (design "6") of a Quick Look preview page.
// Quick Look adds the insets of middle-anchored text outside its box, and offsets a bullet twice
// and paints it black.
//
//   node fix-preview.mjs <in.html> <out.html>

import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

import { declaredCorrections } from '../../lib/capture-recipes.mjs'

const PX = String.raw`(-?[\d.]+)(?:px)?`
const declaration = (name, value) => String.raw`\s*${name}\s*:\s*${value}\s*;`
const TABLE_RULE = new RegExp(
  String.raw`\{${declaration('margin-top', PX)}${declaration('margin-left', PX)}${declaration('margin-bottom', PX)}` +
    String.raw`${declaration('margin-right', PX)}${declaration('display', 'table')}${declaration('width', PX)}` +
    String.raw`${declaration('height', PX)}\s*\}`,
  'g'
)
// A one-character span with a text span after it.
const BULLET = /<span\b([^<>]*)>([•–▪●-])<\/span>(?=\s*<span\b([^<>]*)>[^<])/g

const px = n => `${Math.round(n * 1000) / 1000}px`
const attribute = (attributes, name) => new RegExp(String.raw`(?<![\w-])${name}\s*=\s*"([^"]*)"`).exec(attributes)?.[1] ?? ''

const declarations = text =>
  new Map(
    text
      .split(';')
      .map(d => [d.slice(0, d.indexOf(':')).trim().toLowerCase(), d.slice(d.indexOf(':') + 1).trim()])
      .filter(([name, value]) => name && value)
  )

/** The declarations of each class rule of the page's style sheets. */
function classRules(html) {
  const rules = new Map()
  for (const [, css] of html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/g)) {
    for (const [, name, body] of css.matchAll(/\.([\w-]+)\s*\{([^{}]*)\}/g)) {
      rules.set(name, new Map([...(rules.get(name) ?? []), ...declarations(body)]))
    }
  }
  return rules
}

/** What a span is styled with: its classes' rules, then its own `style`. */
function styleOf(attributes, rules) {
  const classes = attribute(attributes, 'class').split(/\s+/)
  return new Map([...classes.flatMap(c => [...(rules.get(c) ?? [])]), ...declarations(attribute(attributes, 'style'))])
}

/** -> { html, tables, bullets }. Of `apply` only the two corrections of this file are read. */
export function correctPreview(input, apply = ['text-insets', 'bullets']) {
  let tables = 0
  let bullets = 0
  const boxed = input.replace(TABLE_RULE, (rule, top, left, bottom, right, width, height) => {
    if (!apply.includes('text-insets')) return rule
    const w = px(Number(width) - Number(left) - Number(right))
    const h = px(Number(height) - Number(top) - Number(bottom))
    if (![top, left, bottom, right].some(Number)) return rule
    tables++
    return rule.replace(/(?<![\w-])width\s*:[^;]*/, `width:${w}`).replace(/(?<![\w-])height\s*:[^;]*/, `height:${h}`)
  })
  const rules = classRules(boxed)
  const html = boxed.replace(BULLET, (span, attributes, glyph, next) => {
    if (!apply.includes('bullets')) return span
    const margin = parseFloat(styleOf(attributes, rules).get('margin-left'))
    if (!(margin < 0)) return span
    bullets++
    const own = declarations(attribute(attributes, 'style'))
    own.set('display', 'inline-block').set('width', px(-margin)).set('margin-left', '0px')
    own.set('color', styleOf(next, rules).get('color') ?? 'inherit')
    const style = [...own].map(([name, value]) => `${name}:${value};`).join(' ')
    const others = attributes.replace(/\s*(?<![\w-])style\s*=\s*"[^"]*"/, '')
    return `<span${others} style="${style}">${glyph}</span>`
  })
  return { html, tables, bullets }
}

export function fixPreview(input, output, apply) {
  const bytes = readFileSync(input)
  const { html, tables, bullets } = correctPreview(bytes.toString('utf8'), apply)
  writeFileSync(output, tables || bullets ? html : bytes)
  return `${output}: ${tables} table rules, ${bullets} bullets corrected`
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
  const [input, output] = process.argv.slice(2)
  if (!output) {
    console.error('usage: fix-preview.mjs <in.html> <out.html>')
    process.exit(2)
  }
  const declared = declaredCorrections(process.env)
  if (!declared.includes('text-insets') && !declared.includes('bullets')) {
    console.error('fix-preview.mjs: the recipe declares neither text-insets nor bullets')
    process.exit(2)
  }
  console.log(fixPreview(input, output, declared))
}
