// The close of a ship that never became a run.
//
// A driver can have to stop before `run start` gave it a run: its own flags
// contradict each other, the change it was given is not there, the CLI refused the
// call, the relay could not be read, a signal came first. The manifest on disk is
// then somebody else's. When that run had already closed, `run close --halt` answered
// with ITS close, as it does for a driver that closes its own run twice: a mistyped
// change name printed `SHIP COMPLETE` for the change shipped before it, and exited 0.
// When that run was still open, the close halted it.
//
// So the two are told apart by what the caller knows, never by what the disk holds:
//
//   none         no `run start` of this caller began a run. It was never called, or
//                it was refused. The run on record is not this caller's, whatever
//                state it is in, and is left as it is;
//   unanswered   `run start` was called and nothing readable came back. A run that is
//                over is an earlier one. One still open is most likely the run that
//                start began, and is closed as any halted run is.
//
// A caller that says neither holds a run, and a second close of it still answers with
// the close on record: that is how a lost copy of a close is read back.
//
// This module never imports `lib/run.mjs`, which imports it: `makeStep` and the
// manifest's path are handed in as `h`.

import { existsSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { projectSlug } from './project-slug.mjs'
import { resolveStateHome } from './state-home.mjs'

/** What `run close --run-start <value>` may say. */
export const RUN_START_VALUES = Object.freeze(['none', 'unanswered'])

/**
 * Is the run on record at this root some other run than the caller's?
 *
 * @param {string|null|undefined} runStart  one of `RUN_START_VALUES`, or nothing
 * @param {boolean} over  the run on record has already closed
 */
export function isAnotherRun(runStart, over) {
  return runStart === 'none' || (runStart === 'unanswered' && over)
}

/**
 * Is the run a manifest records over? Closed, or halted by 1.7.0 or earlier, whose
 * close recorded no `closedAt` and is told from a halt still waiting for its close
 * (the run-step cap) by the continuation it cleared.
 */
export const runIsOver = manifest => Boolean(manifest) && Boolean(manifest.closedAt || (manifest.halted && manifest.lastThen === null))

/** The halt of a start that found every box ticked. It verified and committed nothing, so it completed nothing. */
export const NO_WORK_REASON =
  'no remaining work: every task of the stored plan is already ticked, so this run dispatched, tested and committed nothing'

const isText = v => typeof v === 'string' && v.trim() !== ''

/** One sentence on the run that is on record and was left alone. */
function otherRun(inspected, manifestPath) {
  if (inspected.status !== 'ok') return `The run manifest at ${manifestPath} is not one this interlock can read, and it is unchanged.`
  const { runId, change, closedAt, halted } = inspected.manifest
  const state = isText(closedAt) ? `closed at ${closedAt}` : halted ? 'halted' : 'still open'
  return (
    `The run on record here is another one (${isText(runId) ? runId : 'no run id'}, change ${isText(change) ? change : 'unknown'}, ` +
    `${state}). It is unchanged, and nothing here is about it.`
  )
}

/**
 * The terminal step of a ship with no run of its own: a halt, exit 1, nothing recorded.
 *
 * @param {{makeStep: Function, MANIFEST_PATH: string}} h
 * @param {string} root
 * @param {{reason?: string|null, banners?: string[], inspected: object}} given
 *   `inspected` is what `inspectManifest` found at the root
 */
export function unstartedClose(h, root, { reason, banners, inspected }) {
  const absRoot = resolve(root)
  const why = isText(reason) ? reason.trim() : 'the run ended before it started'
  // Where a record would have gone, so the reader can look there (ship/close-summary).
  const home = resolve(resolveStateHome(absRoot).home)
  const elsewhere = home !== absRoot && existsSync(join(home, h.MANIFEST_PATH)) ? join(home, h.MANIFEST_PATH) : null
  const found =
    inspected.status !== 'absent'
      ? `No run was started, so nothing was recorded. ${otherRun(inspected, h.MANIFEST_PATH)}`
      : elsewhere
        ? `There is no run manifest at ${join(absRoot, h.MANIFEST_PATH)} — one exists at ${elsewhere}; if ` +
          `this session moved into a worktree after run start, the run continues from there.`
        : `There is no run manifest at ${h.MANIFEST_PATH}, so nothing was recorded for this run.`
  return h.makeStep({
    action: 'halt',
    reason: why,
    exitCode: 1,
    banners: Array.isArray(banners) ? banners : [],
    summary: [
      `SHIP HALTED — ${why}\n`,
      found,
      '  run: none — the run halted before a plan was adopted',
      `  project: ${projectSlug(absRoot)}`,
      `  cwd: ${absRoot}`,
      ...(home !== absRoot ? [`  state home: ${home}`] : [])
    ].join('\n')
  })
}
