// The wording of the banners a run raises about one lane, from what the host
// observed of it (ship/agent-results) or from what its record path found.
//
// Wording only: `lib/run.mjs` decides when each is raised. They live apart so
// that file keeps its headroom below the plugin directory's size limit, and
// `test/workflows.test.mjs` scans this file beside it, so a banner here still
// needs its docs/04 section.

/** The one wording both hosts print for a lane a different model ran (design D6). */
export function modelSubstitutedBanner(label, routed, ran) {
  return `MODEL SUBSTITUTED: ${label} routed ${routed}, ran ${ran.join(', ')}`
}

/** A lane the host ended with an error or a non-zero exit, named by what it reported. */
export function laneStoppedBanner(label, how) {
  return `LANE STOPPED BY HOST: ${label} ${how}`
}

/**
 * A success with no structured result: the open vendor bug this adapter's
 * configuration triggers. `reason` is why the result text was not recovered
 * (prose, or the schema keyword or field that refused it), when the adapter
 * tried; absent, the banner is as before.
 */
export function schemaResultMissingBanner(label, reason) {
  return (
    `SCHEMA RESULT MISSING (claude): ${label} — success without structured_output ` +
    `(anthropics/claude-code#82258)` +
    (typeof reason === 'string' && reason ? `; not recovered: ${reason}` : '')
  )
}

/**
 * The same vendor bug, with the result recovered: the envelope's result text
 * matched the spawn's schema, so the lane's result was read from the text
 * instead of from `structured_output`.
 */
export function schemaResultRecoveredBanner(label) {
  return (
    `SCHEMA RESULT RECOVERED (claude): ${label} — success without structured_output ` +
    `(anthropics/claude-code#82258); the result text matched the schema and was used`
  )
}

/**
 * A lane of several tasks whose agent returned no result at all. Its tasks are
 * UNKNOWN, not "not attempted": the agent may have done all of them. The first
 * carries the lane's one failure (lane-outcomes), the rest are uncounted.
 */
export function laneReturnedNoResultBanner(label, ids) {
  return (
    `LANE RETURNED NO RESULT: ${label} — ${ids.join(', ')} unknown: the agent reported nothing, ` +
    `so whatever it changed is in the tree unverified; ${ids[0]} carries the lane's one failure, ` +
    `the rest are not counted, and all stay unchecked in tasks.md`
  )
}

/** The host denied tool calls inside a lane. A count the reader interprets, never a verdict. */
export function toolsDeniedBanner(label, count, tools) {
  return `TOOLS DENIED IN LANE: ${label} ${count}${tools.length ? ` (${tools.join(', ')})` : ''}`
}
