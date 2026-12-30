// The stdlib zip reader and writer the tester's scan and document corrections use
// (change settle-tester-proof, task 1.1).
import { test } from 'node:test'
import assert from 'node:assert/strict'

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
