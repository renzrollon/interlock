// A zip reader and writer over `node:zlib` only, for the settle tester: the scan reads the parts of
// an Office document, and the slide split writes copies of one. It reads and writes buffers and
// touches no file.
//
// - A name is returned as the archive holds it, `../` included. Nothing here writes it anywhere.
// - A multi-disk or 64-bit (zip64) archive is refused, never read in part.
// - The checksum table is here: `zlib.crc32` is not in Node 18.

import { deflateRawSync, inflateRawSync } from 'node:zlib'

const LOCAL = 0x04034b50
const CENTRAL = 0x02014b50
const END = 0x06054b50
const END_64_LOCATOR = 0x07064b50
const END_BYTES = 22
const MAX_COMMENT = 0xffff
const MAX16 = 0xffff
const MAX32 = 0xffffffff
const STORE = 0
const DEFLATE = 8
const UTF8_FLAG = 0x0800
// 1980-01-01, the first date the format can say: an archive holds no time of this machine.
const DOS_DATE = 0x21

const TABLE = new Uint32Array(256).map((_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

export function crc32(bytes) {
  let c = MAX32
  for (const byte of bytes) c = TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ MAX32) >>> 0
}

/** The `code` of the error for an archive that is sound and past the caller's bound. */
export const TOO_LARGE = 'ZIP_TOO_LARGE'
const refuse = message => {
  throw new Error(`zip: ${message}`)
}
const ZIP64 = 'a 64-bit (zip64) archive is not supported'

function endRecord(data) {
  const lowest = Math.max(0, data.length - END_BYTES - MAX_COMMENT)
  for (let at = data.length - END_BYTES; at >= lowest; at--) {
    if (data.readUInt32LE(at) === END) return at
  }
  return refuse('no end of central directory record, so this is not a zip archive')
}

const viewOf = bytes => Buffer.from(bytes.buffer ?? bytes, bytes.byteOffset ?? 0, bytes.byteLength ?? bytes.length)

const DESCRIPTOR = 0x08074b50

/**
 * The stretches of an archive that belong to no entry the central directory names: what stands
 * before, between and after the entries, and the comments. An editor that writes in place leaves an
 * old part there. An entry's extra fields are not among them, because most writers fill those.
 */
export function zipLeftovers(bytes) {
  const data = viewOf(bytes)
  const end = endRecord(data)
  const { rows, start, stop } = directoryOf(data, end)
  const used = rows.map(({ local, flags, packed }) => {
    const body = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28) + packed
    // With flag 3 the sizes follow the data, after a signature that not every writer gives.
    const described = !(flags & 8) ? 0 : body + 4 <= data.length && data.readUInt32LE(body) === DESCRIPTOR ? 16 : 12
    return [local, body + described]
  })
  const left = rows.map(row => row.comment)
  let at = 0
  for (const [from, to] of [...used, [start, stop], [end, end + END_BYTES]].sort((a, b) => a[0] - b[0])) {
    if (from > at) left.push(data.subarray(at, from))
    at = Math.max(at, to)
  }
  return [...left, data.subarray(at)]
}

/** -> [{ name, bytes() }], in the order of the central directory. Refused when its parts inflate past `most` bytes. */
export function readZip(bytes, { most = Infinity } = {}) {
  const data = viewOf(bytes)
  const { rows } = directoryOf(data, endRecord(data))
  // Each part is inflated to its stated length at most, so the sum bounds the memory of them all.
  if (rows.reduce((sum, row) => sum + row.length, 0) > most) throw Object.assign(new Error('zip: its parts are larger than what is read'), { code: TOO_LARGE })
  return rows.map(({ comment, ...entry }) => ({ name: entry.name, bytes: () => body(data, entry) }))
}

/** The central directory: a row for each entry, and where it starts and stops. */
function directoryOf(data, end) {
  if (end >= 20 && data.readUInt32LE(end - 20) === END_64_LOCATOR) refuse(ZIP64)
  const disk = data.readUInt16LE(end + 4)
  const startDisk = data.readUInt16LE(end + 6)
  const onDisk = data.readUInt16LE(end + 8)
  const total = data.readUInt16LE(end + 10)
  const size = data.readUInt32LE(end + 12)
  const start = data.readUInt32LE(end + 16)
  if (total === MAX16 || size === MAX32 || start === MAX32) refuse(ZIP64)
  if (disk !== 0 || startDisk !== 0 || onDisk !== total) refuse('a multi-disk archive is not supported')

  const rows = []
  let at = start
  for (let i = 0; i < total; i++) {
    if (at + 46 > end || data.readUInt32LE(at) !== CENTRAL) refuse('the central directory is cut short or damaged')
    const flags = data.readUInt16LE(at + 8)
    const method = data.readUInt16LE(at + 10)
    const crc = data.readUInt32LE(at + 16)
    const packed = data.readUInt32LE(at + 20)
    const length = data.readUInt32LE(at + 24)
    const nameEnd = at + 46 + data.readUInt16LE(at + 28)
    const extraEnd = nameEnd + data.readUInt16LE(at + 30)
    const next = extraEnd + data.readUInt16LE(at + 32)
    const local = data.readUInt32LE(at + 42)
    if (packed === MAX32 || length === MAX32 || local === MAX32) refuse(ZIP64)
    const name = data.toString('utf8', at + 46, nameEnd)
    if (local + 30 > data.length || data.readUInt32LE(local) !== LOCAL) refuse(`${name} has no local header`)
    rows.push({ name, flags, method, crc, packed, length, local, comment: data.subarray(extraEnd, next) })
    at = next
  }
  return { rows, start, stop: at }
}

function body(data, { name, flags, method, crc, packed, length, local }) {
  if (flags & 1) refuse(`${name} is encrypted`)
  const start = local + 30 + data.readUInt16LE(local + 26) + data.readUInt16LE(local + 28)
  if (start + packed > data.length) refuse(`${name} is cut short`)
  const raw = data.subarray(start, start + packed)
  if (method !== STORE && method !== DEFLATE) refuse(`${name} uses compression method ${method}, which is not supported`)
  // The stated length bounds the inflation, so a small archive cannot ask for any amount of memory.
  const out = method === STORE ? Buffer.from(raw) : inflateRawSync(raw, { maxOutputLength: Math.max(length, 1) })
  if (out.length !== length || crc32(out) !== crc) refuse(`${name} does not match its size and checksum`)
  return out
}

/** `entries` is [{ name, bytes, stored? }]; an entry is deflated unless `stored` is true. */
export function writeZip(entries) {
  if (entries.length >= MAX16) refuse(ZIP64)
  const locals = []
  const directory = []
  let offset = 0
  for (const entry of entries) {
    const name = Buffer.from(entry.name, 'utf8')
    const bytes = Buffer.from(entry.bytes)
    const method = entry.stored ? STORE : DEFLATE
    const packed = entry.stored ? bytes : deflateRawSync(bytes)
    if (bytes.length >= MAX32 || packed.length >= MAX32) refuse(ZIP64)

    // The fields the two headers share: version, flags, method, time, date, crc, sizes, name length.
    const shared = Buffer.alloc(26)
    shared.writeUInt16LE(20, 0)
    shared.writeUInt16LE(UTF8_FLAG, 2)
    shared.writeUInt16LE(method, 4)
    shared.writeUInt16LE(DOS_DATE, 8)
    shared.writeUInt32LE(crc32(bytes), 10)
    shared.writeUInt32LE(packed.length, 14)
    shared.writeUInt32LE(bytes.length, 18)
    shared.writeUInt16LE(name.length, 22)

    const local = Buffer.alloc(4)
    local.writeUInt32LE(LOCAL, 0)
    locals.push(local, shared, name, packed)

    const head = Buffer.alloc(6)
    head.writeUInt32LE(CENTRAL, 0)
    head.writeUInt16LE(20, 4)
    const tail = Buffer.alloc(14)
    tail.writeUInt32LE(offset, 10)
    directory.push(head, shared, tail, name)

    offset += 4 + shared.length + name.length + packed.length
    if (offset >= MAX32) refuse(ZIP64)
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(END_BYTES)
  end.writeUInt32LE(END, 0)
  end.writeUInt16LE(entries.length, 8)
  end.writeUInt16LE(entries.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...locals, central, end])
}
