// The environment a check of the project's tests runs under, from the test
// profile's `env` (shared/TEST-PROFILE.md: "Extra env vars required for a green
// run").
//
// `verify plan` carried the map on its steps and nothing put it on a command, so
// a profile that needed `CI=1` or `TZ=UTC` was planned, recorded and then run
// without either. The map is applied where a command is started and not in a
// briefing, so no agent can drop it: `interlock verify exec` for every check and
// every red proof, `interlock verify probe` and the coverage measurement of the
// merge base for the commands they start themselves.
//
// What the profile asked for and did not get is said by name: `TEST ENV NOT SET` for
// a variable nothing gives a value, `TEST ENV NOT APPLIED` for a map or a name that
// cannot be used. A value is never in any text made here, and neither is a string that
// may be one.
//
// Pure: the profile and the present environment in, what to set out.

/** The two notices of a test environment that is not whole. `run judge` raises both as banners. */
export const TEST_ENV_BANNER_PREFIXES = Object.freeze(['TEST ENV NOT SET:', 'TEST ENV NOT APPLIED:'])
const [NOT_SET, NOT_APPLIED] = TEST_ENV_BANNER_PREFIXES

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)

/** The profile section whose `env` a kind runs under. Coverage runs the unit suite, so it takes the unit's. */
const SECTION_OF = Object.freeze({ unit: 'unit', coverage: 'unit', e2e: 'e2e' })

/** Does a check of this kind run under a test environment at all. */
export const hasTestEnv = kind => Object.hasOwn(SECTION_OF, kind)

/** The profile sections that carry an `env`. */
export const ENV_SECTIONS = Object.freeze([...new Set(Object.values(SECTION_OF))])

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/
export const isEnvName = name => NAME.test(name)

// The profile holds "names/placeholders only" for a secret, and what discovery copies from
// a CI job is often a reference: `${{ secrets.DB }}`, `./node_modules/.bin:$PATH`. A value
// that is a placeholder, or that holds a reference anywhere, is a name with no value: set as
// it stands it would replace a real one with text no shell expands here. `$$` is one literal
// dollar, for a value that needs a `$` before a letter, and brackets count only around a
// name, so `[[1,2],[3]]` is a value.
const PLACEHOLDER = /^<[^>]*>$/
const REFERENCE = /\$(?:[A-Za-z_]|\{[^{}]*\})|\{\{[^{}]*\}\}|\[\[\s*[A-Za-z_][\w.-]*\s*\]\]/
const hasValue = text => text !== '' && !PLACEHOLDER.test(text) && !REFERENCE.test(text.replaceAll('$$', ''))

// A key that is no variable name may be a pasted `KEY=value` or a token. Only capitals joined
// by dots and hyphens are printed (`MY-VAR`); any other is counted.
const PRINTABLE = /^[A-Z]+(?:[-._][A-Z]+)*$/

const shapeOf = v => (Array.isArray(v) ? 'a list' : `a ${typeof v}`)

function badNames(section, names) {
  if (!names.length) return []
  const shown = names.filter(n => PRINTABLE.test(n))
  const hidden = names.length - shown.length
  const which = [...shown, ...(hidden ? [`${hidden} ${shown.length ? 'more ' : ''}not printed, as a value may be in it`] : [])].join(', ')
  const what = names.length === 1 ? 'a name that is not a variable name, so it was' : `${names.length} names that are not variable names, so they were`
  return [`${section}.env holds ${what} not set: ${which}`]
}

/**
 * @param {object|null|undefined} profile  the parsed test profile
 * @param {string} kind                    the check's kind
 * @param {Record<string, string|undefined>} [present]  the environment the check would inherit
 * @returns {{set: Record<string, string>, missing: string[], replaced: string[], notApplied: string[]}}
 *   `set` is what to add over `present`: a written value wins, because the profile says the
 *   run needs it. `missing` names each variable the profile gives no value for and `present`
 *   does not hold either. `replaced` names each one whose written value took the place of a
 *   different one of `present`. `notApplied` says what of the map could not be used.
 */
export function testEnv(profile, kind, present = process.env) {
  const section = hasTestEnv(kind) ? SECTION_OF[kind] : null
  const env = (section && isObject(profile) && isObject(profile[section]) ? profile[section].env : null) ?? null
  const applied = { set: {}, missing: [], replaced: [], notApplied: [] }
  if (env === null) return applied
  if (!isObject(env)) {
    applied.notApplied.push(`${section}.env is ${shapeOf(env)} and not a map of variable names to values, so none of it was set`)
    return applied
  }
  const bad = []
  for (const [name, value] of Object.entries(env)) {
    if (!isEnvName(name)) {
      bad.push(name)
      continue
    }
    const text = ['string', 'number', 'boolean'].includes(typeof value) ? String(value) : ''
    if (hasValue(text.trim())) {
      const written = text.replaceAll('$$', () => '$')
      applied.set[name] = written
      if (present[name] !== undefined && present[name] !== written) applied.replaced.push(name)
    } else if (present[name] === undefined) applied.missing.push(name)
  }
  applied.notApplied.push(...badNames(section, bad))
  return applied
}

/** What a caller that starts a command says about its test environment, one line each. Names only. */
export function testEnvLines({ set, missing, replaced, notApplied }) {
  const names = Object.keys(set)
  return [
    ...(names.length ? [`test environment from the profile: ${names.join(', ')}`] : []),
    ...(replaced.length ? [`the profile's value replaced a different one of the environment for: ${replaced.join(', ')}`] : []),
    ...(missing.length ? [`${NOT_SET} ${missing.join(', ')} — the test profile names it without a value and the environment has none`] : []),
    ...notApplied.map(what => `${NOT_APPLIED} ${what}`)
  ]
}

/** What of a test environment was not there, for a record a person reads later; null when it was whole. */
export function testEnvGaps({ missing, notApplied }) {
  return missing.length || notApplied.length ? { missing, notApplied } : null
}
