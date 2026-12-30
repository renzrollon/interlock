// The scan of the settle tester (design "5", change settle-tester-proof): bytes in,
// hits out. A file is read by its type, and what has no rule is not read, so it is not
// sent. A hit is `{ kind, field, line }` and never holds the value that was found.
// Pure: no filesystem, no git, no network and no clock.

import { inflateSync } from 'node:zlib'

import { secretsIn } from './batch-issue.mjs'
import { readZip, TOO_LARGE, zipLeftovers } from './zip-read.mjs'

const SECRET = '[secret]'
const OFFICE = new Set(['pptx', 'docx', 'xlsx'])
// How many documents may stand one inside the other: a deck, a sheet in it, a document in that.
const MAX_NESTED = 3
const NO_RULE = new Set(['zip', 'key', 'gif', 'webp'])
const TRANSCRIPT = new Set(['txt', 'log'])
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const JPEG_MAGIC = Buffer.from([0xff, 0xd8])
// The most a compressed PDF stream may inflate to before it counts as unreadable.
const MAX_INFLATED = 64 * 1024 * 1024
// The most the parts of one Office document may inflate to. The upload bound is far below it.
const MAX_DOCUMENT = 256 * 1024 * 1024

const extensionOf = name => /\.([^./\\]+)$/.exec(name)?.[1].toLowerCase() ?? ''
const hit = (kind, field = null, line = null) => ({ kind, field, line })
const escapeRegExp = text => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
const allowed = (value, allow) => allow.some(a => a.toLowerCase() === value.toLowerCase())

/** Null when the bytes are not UTF-8 text. */
function utf8(bytes) {
  if (bytes.includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

// ---------------------------------------------------------------------------
// Shown text
// ---------------------------------------------------------------------------

const LINE_ENDS = /\r\n?|[\u2028\u2029]/g
// CSI, the string sequences (OSC, DCS, SOS, PM, APC) and the short ones. None runs
// past the end of its line.
const ESCAPES =
  /(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]|(?:\u001b\]|\u009d)[^\u0007\u001b\n]*(?:\u0007|\u001b\\)?|\u001b[PX^_][^\u001b\n]*(?:\u001b\\)?|\u001b[ -/]*[0-~]/g
// Controls but tab and newline, the bidirectional and zero-width characters, and the
// rest that a page draws as nothing.
const INVISIBLE =
  /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u00ad\u034f\u061c\u115f\u1160\u17b4\u17b5\u180b-\u180f\u200b-\u200f\u202a-\u202e\u2060-\u206f\u3164\ufe00-\ufe0f\ufeff\uffa0\ufff0-\ufffb\u{1bca0}-\u{1bca3}\u{1d173}-\u{1d17a}\u{e0000}-\u{e0fff}]/gu

const strip = text => text.replace(ESCAPES, '').replace(INVISIBLE, '')

/** The home directory as whole path parts, or null when there is none to look for. */
function homePattern(home) {
  const path = String(home ?? '').replace(/[/\\]+$/, '')
  if (!path) return null
  // A `.` after it is allowed only where it ends a sentence.
  return new RegExp(String.raw`(?<![\p{L}\p{N}._-])${escapeRegExp(path)}(?!\.*[\p{L}\p{N}_-])`, 'giu')
}

/**
 * `{ text, replaced }`: line endings made one, escape sequences and invisible
 * characters removed, then secrets replaced and the home directory written `~`. The
 * last two repeat until nothing changes, because one replacement can uncover the next.
 * `replaced` counts the secrets. Cleaning the result again changes nothing.
 */
export function cleanShown(input, { home } = {}) {
  let text = strip(String(input).replace(LINE_ENDS, '\n'))
  const path = homePattern(home)
  let replaced = 0
  for (let before = null; before !== text; ) {
    before = text
    const ranges = secretsIn(text)
    let out = ''
    let copied = 0
    for (const { index, length } of ranges) {
      out += text.slice(copied, index) + SECRET
      copied = index + length
    }
    text = out + text.slice(copied)
    replaced += ranges.length
    if (path) text = text.replace(path, '~')
  }
  return { text, replaced }
}

// ---------------------------------------------------------------------------
// The text rules
// ---------------------------------------------------------------------------

const ADDRESS = /([A-Za-z0-9._%+-]{1,64})@((?:[A-Za-z0-9-]{1,63}\.){1,10}[A-Za-z0-9-]{1,63})/g
const RESERVED_HOST = /(?:^|\.)(?:example\.com|example|test|invalid)$/i
// `logo@2x.png`, `logo@1.5x.3f2a1b.png`: the pixel density of an image, which names nobody.
const DENSITY_HOST = /^\d+(?:\.\d+)?x(?:[.-][a-z0-9]+)*\.(?:png|jpe?g|webp|gif|svg|avif)$/i
// `getty@tty1.service`, `tool@2.0.0-next.rc`: a unit's instance and a package's version, as `removeSecrets` reads them.
const NO_HOST = /\.(?:service|socket|timer)$|^\d+\.\d/i
const WORD = String.raw`[\p{L}\p{N}_]`

/** The hits of a text as `[kind, index]`: address, git identity and `deny`. */
function identityFinds(text, { allow = [], deny = [], userName, userEmail }) {
  const finds = []
  const all = (kind, pattern) => {
    for (const match of text.matchAll(pattern)) finds.push([kind, match.index])
  }
  const email = String(userEmail ?? '').trim()
  for (const match of text.matchAll(ADDRESS)) {
    const [address, local, host] = match
    if (!/\.[A-Za-z]{2,}$/.test(host) || local === 'git' || RESERVED_HOST.test(host) || DENSITY_HOST.test(host) || NO_HOST.test(host)) continue
    // The repository's own address is reported as that, below.
    if (address.toLowerCase() === email.toLowerCase() || allowed(address, allow)) continue
    finds.push(['email address', match.index])
  }
  if (email) all('git email', new RegExp(escapeRegExp(email), 'giu'))
  const words = String(userName ?? '').trim().split(/\s+/).filter(Boolean)
  if (words.length > 1 || (words[0]?.length ?? 0) >= 5) {
    all('git user name', new RegExp(`(?<!${WORD})${words.map(escapeRegExp).join(String.raw`[ \t]+`)}(?!${WORD})`, 'giu'))
  }
  for (const value of deny) if (value) all('denied string', new RegExp(escapeRegExp(value), 'giu'))
  return finds
}

/** A secret is no hit only where it stands inside an occurrence of an `allow` value. */
function secretFinds(text, { allow, home }) {
  const spans = []
  for (const value of allow) {
    for (let at = value ? text.indexOf(value) : -1; at >= 0; at = text.indexOf(value, at + 1)) spans.push([at, at + value.length])
  }
  const finds = secretsIn(text)
    .filter(({ index, length }) => !spans.some(([from, to]) => from <= index && index + length <= to))
    .map(({ index }) => ['secret', index])
  const path = homePattern(home)
  if (path) for (const match of text.matchAll(path)) finds.push(['home directory', match.index])
  return finds
}

function toHits(text, finds) {
  const hits = []
  const seen = new Set()
  let line = 1
  let at = 0
  for (const [kind, index] of finds.sort((a, b) => a[1] - b[1])) {
    for (; at < index; at++) if (text[at] === '\n') line++
    if (!seen.has(`${kind}\0${line}`)) hits.push(hit(kind, null, line))
    seen.add(`${kind}\0${line}`)
  }
  return hits
}

/** The address, name and `deny` rules, for shown text that `cleanShown` cleaned first. */
export function scanText(text, rules = {}) {
  const unified = String(text).replace(LINE_ENDS, '\n')
  return toHits(unified, identityFinds(unified, rules))
}

/**
 * The text of a file. It is read as it is and again with escape sequences and
 * invisible characters gone, so neither hides a value in a file that is uploaded.
 * No newline is removed, so both readings number their lines alike.
 */
function textHits(input, rules, secrets) {
  const unified = input.replace(LINE_ENDS, '\n')
  const hits = new Map()
  for (const text of new Set([unified, strip(unified)])) {
    const finds = identityFinds(text, rules)
    if (secrets) finds.push(...secretFinds(text, rules))
    for (const found of toHits(text, finds)) hits.set(`${found.kind}\0${found.line}`, found)
  }
  return [...hits.values()].sort((a, b) => a.line - b.line)
}

// ---------------------------------------------------------------------------
// Images
// ---------------------------------------------------------------------------

const holdsData = bytes => bytes.some(byte => byte !== 0)
/** What follows an image's last byte is sent with it and read by no viewer. Zero bytes are padding. */
const trailingHits = rest => (holdsData(rest) ? [hit('data after the end of the image')] : [])

// The picture itself. Every other part of an image is searched as text, because a program may put
// one there that no viewer shows. What is compressed or encoded is not found.
const PNG_PIXELS = new Set(['PLTE', 'IDAT', 'fdAT'])

const dataHits = (data, rules) => textHits(data.toString('utf8'), rules, true).map(({ kind }) => hit(`${kind} in its data`))

function pngHits(bytes, rules) {
  const unreadable = [hit('could not be read as a PNG image')]
  if (!bytes.subarray(0, 8).equals(PNG_MAGIC)) return unreadable
  const hits = []
  for (let at = 8; at + 12 <= bytes.length; ) {
    const length = bytes.readUInt32BE(at)
    const type = bytes.toString('latin1', at + 4, at + 8)
    if (at + 12 + length > bytes.length) break
    if (type === 'IEND') return [...hits, ...trailingHits(bytes.subarray(at + 12 + length))]
    if (type === 'eXIf') hits.push(hit('Exif data'))
    const data = bytes.subarray(at + 8, at + 8 + length)
    const text = type === 'tEXt' || type === 'zTXt' || type === 'iTXt'
    if (text && data.toString('latin1', 0, data.indexOf(0) + 1) !== 'Software\0') hits.push(hit('text chunk'))
    else if (type !== 'eXIf' && !PNG_PIXELS.has(type)) hits.push(...dataHits(data, rules))
    at += 12 + length
  }
  return unreadable
}

function jpegHits(bytes, rules) {
  const unreadable = [hit('could not be read as a JPEG image')]
  if (!bytes.subarray(0, 2).equals(JPEG_MAGIC)) return unreadable
  const hits = []
  let at = 2
  while (at + 1 < bytes.length) {
    if (bytes[at] !== 0xff) return [...hits, ...unreadable]
    const marker = bytes[at + 1]
    if (marker === 0xff) {
      at++
      continue
    }
    if (marker === 0xd9) return [...hits, ...trailingHits(bytes.subarray(at + 2))]
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) {
      at += 2
      continue
    }
    if (at + 4 > bytes.length) break
    const length = bytes.readUInt16BE(at + 2)
    if (length < 2 || at + 2 + length > bytes.length) break
    const data = bytes.subarray(at + 4, at + 2 + length)
    if (marker === 0xe1) hits.push(hit(data.toString('latin1', 0, 4) === 'Exif' ? 'Exif data' : 'XMP data'))
    if (marker === 0xed) hits.push(hit('IPTC data'))
    if (marker === 0xfe && !allowed(data.toString('utf8').replace(/\0+$/, ''), rules.allow)) hits.push(hit('comment'))
    // The other application segments: a colour profile, a thumbnail, or whatever a program put there.
    if (marker >= 0xe0 && marker <= 0xef && marker !== 0xe1 && marker !== 0xed) hits.push(...dataHits(data, rules))
    at += 2 + length
    // After a start of scan comes coded data, up to the next marker that is not part of it.
    if (marker === 0xda) {
      while (at + 1 < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] !== 0 && !(bytes[at + 1] >= 0xd0 && bytes[at + 1] <= 0xd7))) at++
    }
  }
  return [...hits, ...unreadable]
}

// ---------------------------------------------------------------------------
// Office documents
// ---------------------------------------------------------------------------

const PROPERTY = /<((?:[\w.-]+:)?(creator|lastModifiedBy|Company|Manager))(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/\1\s*>/g
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }

const elementText = body =>
  body
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]*>/g, '')
    .replace(/&(amp|lt|gt|quot|apos);/g, (match, name) => ENTITIES[name])
    .trim()

/** One hit for each property that is set and not allowed. */
function propertyHits(xml, allow) {
  const hits = []
  for (const [, , name, body] of xml.matchAll(PROPERTY)) {
    const value = elementText(body)
    if (value && !allowed(value, allow)) hits.push(hit('document property', name))
  }
  return hits
}

const partReason = extension => `it holds a part the scan cannot read${/^[a-z0-9]{1,8}$/.test(extension) ? ` (.${extension})` : ''}`

/**
 * `{ read, hits, reason }` of a document. Every part is read by its type, a document inside it
 * included; one part with no rule, or a document too deep, and the whole is not read.
 */
function officeResult(bytes, rules, depth) {
  const unreadable = { read: true, hits: [hit('could not be read as an Office document')] }
  const hits = []
  let reason = null
  try {
    // It is sent with the document, and no reader of its parts sees it.
    if (zipLeftovers(bytes).some(holdsData)) hits.push(hit('data that is no part of the document'))
    for (const entry of readZip(bytes, { most: MAX_DOCUMENT })) {
      if (entry.name.endsWith('/')) continue
      const extension = extensionOf(entry.name)
      if (['xml', 'rels', 'vml', 'psmdcp'].includes(extension)) {
        const xml = utf8(entry.bytes())
        if (xml === null) return unreadable
        // `.psmdcp` is where some writers keep the properties `docProps/core.xml` holds.
        if (entry.name.startsWith('docProps/') || extension === 'psmdcp') hits.push(...propertyHits(xml, rules.allow))
        hits.push(...textHits(xml, rules, true))
      } else if (['png', 'jpg', 'jpeg'].includes(extension)) {
        const image = entry.bytes()
        // Office names some images for the other format: the bytes say which rule reads it.
        const png = image.subarray(0, 8).equals(PNG_MAGIC) || (extension === 'png' && !image.subarray(0, 2).equals(JPEG_MAGIC))
        hits.push(...(png ? pngHits(image, rules) : jpegHits(image, rules)))
      } else {
        // A text inside a document is sent as it is, so it has the rules of a file, never a transcript's.
        const part = resultOf(extension, entry.bytes(), rules, { secrets: true, depth: depth + 1 })
        hits.push(...part.hits)
        if (!part.read) reason ??= part.reason ?? partReason(extension)
      }
    }
  } catch (err) {
    // Too large says nothing of what it holds, so it is left out and stops no other file.
    return err.code === TOO_LARGE ? { read: false, hits, reason: 'its parts are larger than what the scan reads' } : unreadable
  }
  return reason ? { read: false, hits, reason } : { read: true, hits }
}

// ---------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------

/** The bytes of a literal string that opens at `from`, or null when it does not close. */
function literalString(text, from) {
  const escapes = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' }
  let out = ''
  let depth = 0
  for (let at = from; at < text.length; at++) {
    let c = text[at]
    if (c === '\\') {
      const octal = /^[0-7]{1,3}/.exec(text.slice(at + 1, at + 4))?.[0]
      const next = text[at + 1] ?? ''
      at += octal ? octal.length : 1
      if (octal) out += String.fromCharCode(parseInt(octal, 8) & 0xff)
      else if (next !== '\r' && next !== '\n') out += escapes[next] ?? next
      continue
    }
    if (c === '(' && depth++ === 0) continue
    if (c === ')' && --depth === 0) return out
    out += c
  }
  return null
}

/** The text of the string at `from`; null when no string stands there. */
function pdfString(text, from) {
  let raw = null
  if (text[from] === '(') raw = literalString(text, from)
  else {
    const hex = /^<([0-9A-Fa-f\s]*)>/.exec(text.slice(from, from + 4096))
    if (hex) raw = Buffer.from(hex[1].replace(/\s/g, ''), 'hex').toString('latin1')
  }
  if (raw === null) return null
  const bytes = Buffer.from(raw, 'latin1')
  const wide = bytes[0] === 0xfe && bytes[1] === 0xff
  const value = wide ? new TextDecoder('utf-16be').decode(bytes.subarray(2)) : bytes.toString('utf8')
  return value.replace(/\0/g, '').trim()
}

function authorHits(text, allow, whole) {
  const hits = []
  const set = value => value && !allowed(value, allow)
  for (const match of text.matchAll(/\/Author(?![A-Za-z0-9])\s*/g)) {
    let from = match.index + match[0].length
    let source = text
    // An author held by reference is followed; one that cannot be followed counts as set.
    const reference = /^(\d+)\s+(\d+)\s+R\b/.exec(text.slice(from, from + 40))
    if (reference) {
      const object = new RegExp(String.raw`(?<!\d)${reference[1]}\s+${reference[2]}\s+obj\s*`).exec(whole)
      source = whole
      from = object ? object.index + object[0].length : -1
    }
    const value = from < 0 ? null : pdfString(source, from)
    if (value === null ? reference : set(value)) hits.push(hit('document property', 'Author'))
  }
  const xmp = /<dc:creator(?:\s[^>]*)?(?<!\/)>([\s\S]*?)<\/dc:creator\s*>|\bdc:creator\s*=\s*(?:"([^"]*)"|'([^']*)')/g
  for (const [, element, double, single] of text.matchAll(xmp)) {
    const value = element === undefined ? (double ?? single).trim() : elementText(element)
    if (set(Buffer.from(value, 'latin1').toString('utf8'))) hits.push(hit('document property', 'creator'))
  }
  return hits
}

/** The object and metadata streams, inflated; null when one of them cannot be. */
function propertyStreams(bytes, text) {
  const streams = []
  const opening = /\bstream(?:\r\n|\n)/g
  for (let match = opening.exec(text); match; match = opening.exec(text)) {
    const start = match.index + match[0].length
    const end = text.indexOf('endstream', start)
    const dictionary = text.slice(Math.max(0, text.lastIndexOf('obj', match.index)), match.index)
    if (/\/Type\s*\/(?:ObjStm|Metadata)(?![A-Za-z0-9])/.test(dictionary)) {
      if (end < 0) return null
      const body = bytes.subarray(start, end)
      const filter = /\/Filter\s*(\[[^\]]*\]|\/[A-Za-z0-9]+)/.exec(dictionary)?.[1].replace(/[[\]\s]/g, '')
      if (filter === undefined && !/\/Filter/.test(dictionary)) streams.push(body.toString('latin1'))
      else if (filter !== '/FlateDecode' || /\/Predictor\s+(?!1\b)/.test(dictionary)) return null
      else {
        try {
          streams.push(inflateSync(body, { maxOutputLength: MAX_INFLATED }).toString('latin1'))
        } catch {
          return null
        }
      }
    }
    if (end >= 0) opening.lastIndex = end + 'endstream'.length
  }
  return streams
}

function pdfResult(bytes, allow) {
  const text = bytes.toString('latin1')
  if (!text.slice(0, 1024).includes('%PDF-')) return { read: true, hits: [hit('could not be read as a PDF')] }
  const streams = propertyStreams(bytes, text)
  const whole = [text, ...(streams ?? [])].join('\n')
  const hits = [text, ...(streams ?? [])].flatMap(part => authorHits(part, allow, whole))
  // One hit for each property, however many places keep it.
  return { read: streams !== null, hits: [...new Map(hits.map(h => [h.field, h])).values()] }
}

// ---------------------------------------------------------------------------

function resultOf(extension, data, rules, { secrets, depth }) {
  if (OFFICE.has(extension)) {
    return depth > MAX_NESTED ? { read: false, hits: [], reason: 'it holds documents nested too deep to scan' } : officeResult(data, rules, depth)
  }
  if (extension === 'pdf') return pdfResult(data, rules.allow)
  if (extension === 'png') return { read: true, hits: pngHits(data, rules) }
  if (extension === 'jpg' || extension === 'jpeg') return { read: true, hits: jpegHits(data, rules) }
  const text = NO_RULE.has(extension) ? null : utf8(data)
  if (text === null) return { read: false, hits: [] }
  return { read: true, hits: textHits(text, rules, secrets) }
}

/**
 * `{ read, hits }` for one file, by the extension of `name`. `read: false` is a type
 * the scan has no rule for, a PDF whose properties cannot be inflated, or an Office
 * document that holds a part of either kind, with a `reason` that says so: it is not
 * uploaded. A transcript is cleaned where it is shown, so a secret and the home
 * directory are no hit there.
 */
export function scanFile({ name, bytes, allow = [], deny = [], userName, userEmail, home }) {
  const extension = extensionOf(name)
  const rules = { allow, deny, userName, userEmail, home }
  return resultOf(extension, Buffer.from(bytes), rules, { secrets: !TRANSCRIPT.has(extension), depth: 1 })
}
