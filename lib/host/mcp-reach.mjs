// What a run says about the MCP servers its lanes can reach (spec:
// run-host-adapters, "A run whose lanes can reach MCP servers SHALL say so").
//
// The line is decided from the declared `mcp` capability, never from a host id.
// This module imports nothing, so the runner gains no other module by importing
// it, and it never throws, whatever the type of its arguments.

/** The two line openers. Frozen so a test can pin them and nothing can drift. */
export const MCP_REACH_BANNER_PREFIXES = Object.freeze({
  inReach: 'MCP IN REACH',
  notDeclared: 'MCP REACH NOT DECLARED'
})

/**
 * @param {unknown} hostId
 * @param {unknown} capabilities  the host's effective capabilities
 * @param {unknown} [approvalNote]  the adapter's words about tool approval
 * @returns {string[]} no line for `none`; one line otherwise
 */
export function mcpReachBanners(hostId, capabilities, approvalNote) {
  // `typeof` cannot throw, so the host name is known before anything is read.
  const host = typeof hostId === 'string' && hostId ? hostId : 'unknown host'
  const notDeclared = [
    `${MCP_REACH_BANNER_PREFIXES.notDeclared} (${host}): this host's adapter declared no MCP fact ` +
      `that Interlock knows, so what a lane can reach is not known`
  ]
  try {
    const caps = capabilities && typeof capabilities === 'object' && !Array.isArray(capabilities)
      ? capabilities
      : {}
    const value = caps.mcp
    if (value === 'none') return []
    if (value === 'host-config') {
      const note = typeof approvalNote === 'string' && approvalNote ? `; ${approvalNote}` : ''
      return [
        `${MCP_REACH_BANNER_PREFIXES.inReach} (${host}): a lane on this host can call whatever MCP servers ` +
          `the host's own configuration loads, and Interlock passes it nothing that limits them${note}`
      ]
    }
    return notDeclared
  } catch {
    // A fact that could not be read is not a fact of `none`: no line would
    // claim a closed lane, so the degradation is spoken as not declared.
    return notDeclared
  }
}

/**
 * The line for a headless run's spec session on a host that can reach configured
 * servers (design D28). Apart from {@link mcpReachBanners}: that one speaks of
 * lanes, and this session is the one spawn with no agent type to deny them.
 *
 * @param {string} hostId
 * @param {unknown} [approvalNote]  the adapter's words about tool approval
 * @returns {string}
 */
export function specSessionMcpBanner(hostId, approvalNote) {
  const note = typeof approvalNote === 'string' && approvalNote ? `; ${approvalNote}` : ''
  return (
    `${MCP_REACH_BANNER_PREFIXES.inReach} (${hostId}, spec session): the spec session names no agent type that ` +
    `denies MCP tools, so it can call whatever MCP servers the host's own configuration loads${note}`
  )
}
