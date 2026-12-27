#!/usr/bin/env node
// The README's badges, drawn as SVGs the Pages deploy publishes beside the site,
// so no badge service can break them. (The CI badge is GitHub's own.)
//
// Development and CI tooling only. `scripts/` is not in package.json `files`,
// so this never ships. .github/workflows/pages.yml runs it on every deploy,
// including the daily one and the one that follows each release, and writes to
// site/badges/:
//
//   npm.svg             the version in package.json, which is the released one:
//                       a deploy follows each release, and no network is read
//   claude-code.svg, license.svg, site.svg   fixed text
//   downloads.svg       the package's all-time npm downloads
//   downloads.json      the same count as a shields.io endpoint document.
//                       READMEs already published to npm read it through
//                       https://img.shields.io/endpoint, and the next deploy
//                       carries its count forward when npm fails.
//
// npm has no all-time endpoint: a point query covers at most 18 months. The
// total is the sum of yearly windows from the package's creation date (the
// registry's `time.created`) to today.
//
// It never fails a deploy. When npm cannot be read, the count the live site
// already serves is carried forward, and a GitHub `::warning::` says so; when
// that cannot be read either, no downloads file is written and the warning says
// that badge will be missing until the next deploy. The others are always drawn. Degradation is spoken.
//
// Usage:
//   node scripts/readme-badges.mjs --dir site/badges

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export const PACKAGE = '@renzrollon/interlock'
export const LIVE_URL = 'https://renzrollon.github.io/interlock/badges/downloads.json'
const REGISTRY = 'https://registry.npmjs.org/'
const DOWNLOADS = 'https://api.npmjs.org/downloads/point/'
const COLOR = '1d5bd6' // color-accent, light: the brand's one hue
const BLUE = '007ec6' // shields.io's blue and green, as these badges had them
const GREEN = '97ca00'
const WINDOW_DAYS = 365 // npm caps a point query at 18 months
const DAY = 86400000

const ymd = ms => new Date(ms).toISOString().slice(0, 10)

/** Inclusive [start, end] date windows of at most WINDOW_DAYS, covering start..end. */
export function windows (start, end) {
  const out = []
  let from = Date.parse(start)
  const last = Date.parse(end)
  if (!(from <= last)) throw new Error(`no window from ${start} to ${end}`)
  while (from <= last) {
    const to = Math.min(from + (WINDOW_DAYS - 1) * DAY, last)
    out.push([ymd(from), ymd(to)])
    from = to + DAY
  }
  return out
}

/** The badge text: 999, 1.9k, 12k, 1.2M. Rounded down, so it never overstates. */
export function formatCount (n) {
  const short = (v, unit) => {
    const fixed = v < 10 ? Math.floor(v * 10) / 10 : Math.floor(v)
    return `${fixed}${unit}`
  }
  if (n < 1000) return String(n)
  if (n < 1e6) return short(n / 1e3, 'k')
  return short(n / 1e6, 'M')
}

/** The shields.io endpoint document (https://shields.io/badges/endpoint-badge). */
export function badge (total) {
  return { schemaVersion: 1, label: 'downloads', message: formatCount(total), color: COLOR, cacheSeconds: 3600 }
}

// Verdana advance widths in em, for the characters the badges use.
// textLength holds the text to this width, so a fallback font still fits.
const EM = {
  a: 0.601, b: 0.623, c: 0.521, d: 0.623, e: 0.596, g: 0.623, h: 0.633, i: 0.274, k: 0.592, l: 0.274,
  m: 0.973, n: 0.633, o: 0.607, p: 0.623, r: 0.427, s: 0.521, t: 0.394, u: 0.633, v: 0.592, w: 0.818,
  z: 0.525, C: 0.698, I: 0.421, M: 0.843, T: 0.616, '.': 0.364, '/': 0.454, ' ': 0.352, '≥': 0.818
}
const DIGIT_EM = 0.636
const WIDEST_EM = 1
const FONT_PX = 11

const textWidth = text => Math.ceil(FONT_PX * [...text].reduce((w, c) => w + (EM[c] ?? (/\d/.test(c) ? DIGIT_EM : WIDEST_EM)), 0))
const escapeXml = s => s.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`)

/**
 * The badge as an SVG, in the flat style of the shields.io badges beside it.
 * The color is a separate argument, never the document's: a carried-forward
 * document is read over the network, so only its two strings are used, escaped.
 */
export function svg ({ label, message }, color = COLOR) {
  const [lw, mw] = [textWidth(label), textWidth(message)]
  const [left, right] = [lw + 10, mw + 10]
  const width = left + right
  const text = (s, x, w) => {
    const at = `x="${x}" textLength="${w}"`
    return `<text ${at} y="15" fill="#010101" fill-opacity=".3" aria-hidden="true">${escapeXml(s)}</text><text ${at} y="14">${escapeXml(s)}</text>`
  }
  const title = escapeXml(`${label}: ${message}`)
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="20" role="img" aria-label="${title}">` +
    `<title>${title}</title>` +
    '<linearGradient id="s" x2="0" y2="100%"><stop offset="0" stop-color="#bbb" stop-opacity=".1"/><stop offset="1" stop-opacity=".1"/></linearGradient>' +
    `<clipPath id="r"><rect width="${width}" height="20" rx="3" fill="#fff"/></clipPath>` +
    `<g clip-path="url(#r)"><rect width="${left}" height="20" fill="#555"/><rect x="${left}" width="${right}" height="20" fill="#${color}"/><rect width="${width}" height="20" fill="url(#s)"/></g>` +
    `<g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="${FONT_PX}">` +
    text(label, left / 2, lw) + text(message, left + right / 2, mw) +
    '</g></svg>\n'
}

/** The badges that need no network, by file name. */
export function fixedBadges (version) {
  return {
    'npm.svg': svg({ label: 'npm', message: `v${version}` }, BLUE),
    'claude-code.svg': svg({ label: 'Claude Code', message: '≥ 2.1.154' }, BLUE),
    'license.svg': svg({ label: 'license', message: 'MIT' }, GREEN),
    'site.svg': svg({ label: 'site', message: 'renzrollon.github.io/interlock' })
  }
}

async function json (fetchImpl, url) {
  const res = await fetchImpl(url, { headers: { accept: 'application/json' } })
  if (!res.ok) throw new Error(`${url} answered ${res.status}`)
  return res.json()
}

/** All-time downloads of `pkg` up to `today`, read from the registry and the downloads API. */
export async function allTime ({ fetchImpl = fetch, pkg = PACKAGE, today = ymd(Date.now()) } = {}) {
  const meta = await json(fetchImpl, REGISTRY + pkg.replace('/', '%2F'))
  const created = meta?.time?.created
  if (typeof created !== 'string') throw new Error(`the registry gave no creation date for ${pkg}`)
  let total = 0
  for (const [from, to] of windows(created.slice(0, 10), today)) {
    const point = await json(fetchImpl, `${DOWNLOADS}${from}:${to}/${pkg}`)
    if (!Number.isInteger(point?.downloads)) throw new Error(`no download count for ${from}:${to}: ${point?.error ?? 'malformed reply'}`)
    total += point.downloads
  }
  return total
}

/**
 * What to write, and what to say about it. Never throws: a deploy must not
 * fail for a badge, and every fallback is named in `warning`.
 */
export async function resolveBadge ({ fetchImpl = fetch, today, liveUrl = LIVE_URL } = {}) {
  try {
    const total = await allTime({ fetchImpl, today })
    return { doc: badge(total), total }
  } catch (err) {
    try {
      const prev = await json(fetchImpl, liveUrl)
      if (prev?.schemaVersion !== 1 || typeof prev.label !== 'string' || typeof prev.message !== 'string') throw new Error('not an endpoint document')
      return { doc: prev, warning: `npm downloads unreadable (${err.message}); carried forward the live count, ${prev.message}` }
    } catch (err2) {
      return { doc: null, warning: `npm downloads unreadable (${err.message}) and no live count to carry forward (${err2.message}); the downloads badge is missing until the next deploy` }
    }
  }
}

async function main (argv) {
  const dir = argv[0] === '--dir' ? argv[1] : undefined
  if (!dir) {
    process.stderr.write('usage: node scripts/readme-badges.mjs --dir <directory>\n')
    return 2
  }
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  const files = fixedBadges(version)
  const { doc, total, warning } = await resolveBadge()
  if (warning) process.stdout.write(`::warning title=downloads badge::${warning}\n`)
  if (doc) {
    files['downloads.svg'] = svg(doc)
    files['downloads.json'] = JSON.stringify(doc) + '\n'
  }
  mkdirSync(dir, { recursive: true })
  for (const [name, body] of Object.entries(files)) writeFileSync(join(dir, name), body)
  process.stdout.write(`wrote ${Object.keys(files).join(', ')} to ${dir}: npm v${version}, downloads ${doc ? doc.message : 'missing'}${total === undefined ? '' : ` (${total} all time)`}\n`)
  return 0
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2))
}
