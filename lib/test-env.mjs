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
// Pure: the profile and the present environment in, what to set out.

const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v)

/** The profile section whose `env` a kind runs under. Coverage runs the unit suite, so it takes the unit's. */
const SECTION_OF = Object.freeze({ unit: 'unit', coverage: 'unit', e2e: 'e2e' })

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/

// The profile holds "names/placeholders only" for a secret: an empty value, an
// angle-bracket placeholder or a reference to the variable is a name with no value.
const PLACEHOLDER = /^(?:<[^>]*>|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?)$/

/**
 * @param {object|null|undefined} profile  the parsed test profile
 * @param {string} kind                    the check's kind
 * @param {Record<string, string|undefined>} [present]  the environment the check would inherit
 * @returns {{set: Record<string, string>, missing: string[]}}
 *   `set` is what to add over `present`: a written value wins, because the profile says the
 *   run needs it. `missing` names each variable the profile gives no value for and `present`
 *   does not hold either.
 */
export function testEnv(profile, kind, present = process.env) {
  const section = Object.hasOwn(SECTION_OF, kind) ? SECTION_OF[kind] : null
  const env = section && isObject(profile) && isObject(profile[section]) ? profile[section].env : null
  const set = {}
  const missing = []
  if (!isObject(env)) return { set, missing }
  for (const [name, value] of Object.entries(env)) {
    if (!NAME.test(name)) continue
    const text = ['string', 'number', 'boolean'].includes(typeof value) ? String(value) : ''
    if (text.trim() && !PLACEHOLDER.test(text.trim())) set[name] = text
    else if (present[name] === undefined) missing.push(name)
  }
  return { set, missing }
}

/** `present` with the kind's own variables over it, for a caller that starts the command itself. */
export function withTestEnv(profile, kind, present = process.env) {
  return { ...present, ...testEnv(profile, kind, present).set }
}
