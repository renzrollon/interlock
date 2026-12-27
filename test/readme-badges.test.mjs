// The README's badges (scripts/readme-badges.mjs), with a stub for fetch:
// nothing here reaches npm. The pins are the three things a reader of the
// badge relies on: the windows cover every day once, the figure never
// overstates, and a failed read is carried forward or named, never fatal.

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { LIVE_URL, allTime, badge, fixedBadges, formatCount, resolveBadge, svg, windows } from '../scripts/readme-badges.mjs'

const reply = body => ({ ok: true, status: 200, json: async () => body })
const fail = status => ({ ok: false, status, json: async () => ({}) })

function stubNpm ({ created = '2025-03-01T10:00:00.000Z', perWindow = 100, live } = {}) {
  const seen = []
  const fetchImpl = async url => {
    seen.push(url)
    if (url.startsWith('https://registry.npmjs.org/')) return created ? reply({ time: { created } }) : reply({})
    if (url.startsWith('https://api.npmjs.org/')) return perWindow == null ? fail(429) : reply({ downloads: perWindow })
    if (url === LIVE_URL) return live ? reply(live) : fail(404)
    throw new Error(`unexpected ${url}`)
  }
  return { fetchImpl, seen }
}

test('readme-badges: the windows cover every day from creation to today exactly once', () => {
  const w = windows('2025-03-01', '2026-10-21')
  assert.deepEqual(w[0], ['2025-03-01', '2026-02-28'])
  assert.deepEqual(w.at(-1)[1], '2026-10-21')
  for (let i = 1; i < w.length; i++) {
    assert.equal(Date.parse(w[i][0]) - Date.parse(w[i - 1][1]), 86400000, 'no gap and no overlap')
  }
  assert.deepEqual(windows('2026-10-21', '2026-10-21'), [['2026-10-21', '2026-10-21']])
  assert.throws(() => windows('2026-10-22', '2026-10-21'))
})

test('readme-badges: the figure rounds down, so the badge never overstates', () => {
  assert.equal(formatCount(0), '0')
  assert.equal(formatCount(999), '999')
  assert.equal(formatCount(1967), '1.9k')
  assert.equal(formatCount(12345), '12k')
  assert.equal(formatCount(999999), '999k')
  assert.equal(formatCount(1250000), '1.2M')
  assert.deepEqual(badge(1967), { schemaVersion: 1, label: 'downloads', message: '1.9k', color: '1d5bd6', cacheSeconds: 3600 })
})

test('readme-badges: all time is the sum of the windows, scoped name encoded for the registry', async () => {
  const { fetchImpl, seen } = stubNpm()
  assert.equal(await allTime({ fetchImpl, today: '2026-10-21' }), 200)
  assert.equal(seen[0], 'https://registry.npmjs.org/@renzrollon%2Finterlock')
  assert.equal(seen[1], 'https://api.npmjs.org/downloads/point/2025-03-01:2026-02-28/@renzrollon/interlock')
})

test('readme-badges: a failed npm read carries the live count forward and says so', async () => {
  const live = { schemaVersion: 1, label: 'downloads', message: '1.9k', color: '1d5bd6' }
  const r = await resolveBadge({ fetchImpl: stubNpm({ perWindow: null, live }).fetchImpl, today: '2026-10-21' })
  assert.deepEqual(r.doc, live)
  assert.match(r.warning, /carried forward the live count, 1\.9k/)
  assert.match(r.warning, /429/)
})

test('readme-badges: with nothing to carry forward it writes nothing, names the broken badge, and does not throw', async () => {
  const r = await resolveBadge({ fetchImpl: stubNpm({ created: null }).fetchImpl, today: '2026-10-21' })
  assert.equal(r.doc, null)
  assert.match(r.warning, /no creation date/)
  assert.match(r.warning, /badge is missing until the next deploy/)
})

test('readme-badges: the SVG shows the count, grows with it, and escapes a carried-forward document', () => {
  const width = s => Number(/^<svg [^>]*\bwidth="(\d+)"/.exec(s)[1])
  const small = svg(badge(999))
  assert.match(small, /aria-label="downloads: 999"/)
  assert.match(small, />999<\/text>/)
  assert.ok(width(svg(badge(1250000))) > width(small), 'a longer figure gets a wider badge')
  const hostile = svg({ label: 'downloads', message: '"><script>x</script>', color: '"/><script>' })
  assert.doesNotMatch(hostile, /<script/)
})

test('readme-badges: every badge the README shows from Pages is one the script draws, and none comes from shields.io', () => {
  const read = p => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8')
  const readme = read('README.md')
  const base = LIVE_URL.replace(/downloads\.json$/, '')
  const { version } = JSON.parse(read('package.json'))
  const fixed = fixedBadges(version)
  const shown = readme.split(base).slice(1).map(rest => rest.slice(0, rest.indexOf(')')))
  assert.deepEqual(shown.sort(), [...Object.keys(fixed), 'downloads.svg'].sort())
  assert.doesNotMatch(readme, /img\.shields\.io/)
  assert.ok(fixed['npm.svg'].includes(`aria-label="npm: v${version}"`))
  const floor = /\[!\[Claude Code (≥ [\d.]+)\]/.exec(readme)[1]
  assert.ok(fixed['claude-code.svg'].includes(`aria-label="Claude Code: ${floor}"`), 'the drawn floor is the one the README names')
})

test('readme-badges: the Pages deploy draws them, on every trigger and once a day', () => {
  const workflow = readFileSync(new URL('../.github/workflows/pages.yml', import.meta.url), 'utf8')
  assert.match(workflow, /node scripts\/readme-badges\.mjs --dir site\/badges/)
  assert.match(workflow, /^ {2}schedule:\n {4}- cron: /m)
})
