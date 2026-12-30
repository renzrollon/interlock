// The stdlib zip reader and writer the tester's scan and document corrections use
// (change settle-tester-proof, task 1.1).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'

const load = () => import('../../lib/zip-read.mjs')

const STORED = Buffer.from('stored bytes, written as they are\n')
const DEFLATED = Buffer.from('deflated bytes '.repeat(200))

test('zip: an archive with a stored and a deflated entry is read back with the same names and bytes', async () => {
  const { readZip, writeZip } = await load()
  const archive = Buffer.from(
    writeZip([
      { name: 'a/stored.txt', bytes: STORED, stored: true },
      { name: 'deflated.txt', bytes: DEFLATED, stored: false }
    ])
  )
  // The two methods really were used: one body is in the archive as it is, the other is not.
  assert.ok(archive.includes(STORED), 'the stored entry is not stored')
  assert.ok(archive.length < DEFLATED.length, 'the deflated entry is not deflated')
  const entries = readZip(archive)
  assert.deepEqual(entries.map(e => e.name), ['a/stored.txt', 'deflated.txt'])
  assert.deepEqual(Buffer.from(entries[0].bytes()), STORED)
  assert.deepEqual(Buffer.from(entries[1].bytes()), DEFLATED)
})

test('zip: crc32 of 123456789 is the published check value', async () => {
  const { crc32 } = await load()
  assert.equal(crc32(Buffer.from('123456789')), 0xcbf43926)
})

test('zip: bytes that are not an archive are refused, naming the missing end record', async () => {
  const { readZip } = await load()
  assert.throws(() => readZip(Buffer.from('this is not an archive, and it is long enough to be searched')), /end (of central directory )?record/i)
  assert.throws(() => readZip(Buffer.alloc(0)), /end (of central directory )?record/i)
})

test('zip: an entry name with ../ is returned as written', async () => {
  const { readZip, writeZip } = await load()
  const entries = readZip(writeZip([{ name: '../outside.txt', bytes: STORED, stored: true }]))
  assert.deepEqual(entries.map(e => e.name), ['../outside.txt'])
  assert.deepEqual(Buffer.from(entries[0].bytes()), STORED)
})

test('zip: what belongs to no entry is found, and a data descriptor is not', async t => {
  const { zipLeftovers, writeZip } = await load()
  const held = bytes => Buffer.concat(zipLeftovers(bytes)).filter(byte => byte !== 0)
  assert.equal(held(Buffer.from(writeZip([{ name: 'a.txt', bytes: STORED, stored: true }, { name: 'b.txt', bytes: DEFLATED }]))).length, 0)

  // Written to a stream, an entry's sizes follow its data. Python's writer does that, as Office's may.
  const python = spawnSync('python3', ['-I', '-c', `
import io, sys, zipfile
class Stream(io.RawIOBase):
    def writable(self): return True
    def write(self, b): sys.stdout.buffer.write(b); return len(b)
with zipfile.ZipFile(Stream(), 'w', zipfile.ZIP_DEFLATED) as z:
    z.writestr('a.xml', '<a/>' * 50)
    z.writestr('b.xml', '<b/>' * 50)
`])
  if (python.status !== 0) return t.skip('python3 is not here')
  assert.ok(python.stdout.readUInt16LE(6) & 8, 'the archive has no data descriptor')
  assert.equal(held(python.stdout).length, 0)
})
