// Whether this machine can make the signed commit a ship run ends with.
//
// `probeSigning` asks git to write one signed commit of the empty tree into a temporary
// object directory, with the repository's own store as an alternate: the repository gains
// no object and no ref. It reads no key and no token; git and the person's signing
// program do, as for any commit.

import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

import { LIMITS } from './limits.mjs'
import { plainLine } from './verify.mjs'

const CANNOT_SIGN = 'CANNOT SIGN:'
const NOT_PROBED = 'SIGNING NOT PROBED:'

export const SIGNING_BANNER_PREFIXES = Object.freeze([CANNOT_SIGN, NOT_PROBED])

const runGit = (args, options) => spawnSync('git', args, { ...options, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })

// A path in the alternates variable that holds its separator has to be quoted.
const alternate = path => (path.includes(':') ? JSON.stringify(path) : path)

const answered = (answer, detail = '') => ({ answer, detail: plainLine(detail, LIMITS.commitReasonChars) })

const unsure = detail => answered('not established', detail)

const said = result => String(result.stderr || '').trim() || `git exited ${result.status}`

const out = result => String(result.stdout || '').trim()

// One bounded git call in `root`. A call that did not answer throws, as against one that git
// answered with a refusal.
const caller = (root, env, timeout, run) => (args, extra = {}, late = `git did not answer within ${timeout} ms`) => {
  const result = run(args, { cwd: root, env: { ...env, ...extra }, timeout })
  if (result.error?.code === 'ETIMEDOUT') throw new Error(late)
  if (result.error) throw new Error(`git could not be run: ${result.error.message}`)
  if (typeof result.status !== 'number') throw new Error(`git was ended by ${result.signal}`)
  return result
}

// Steps 0 and 1: whether git says that commits here are signed.
function setting(git) {
  // First, because outside a work tree `config --get` exits 1 just as an unset key does.
  const inside = git(['rev-parse', '--is-inside-work-tree'])
  if (inside.status !== 0) return unsure(said(inside))
  if (out(inside) !== 'true') return unsure('not inside a git work tree')

  const signs = git(['config', '--get', '--type=bool', 'commit.gpgsign'])
  if ((signs.status === 1 && !out(signs)) || (signs.status === 0 && out(signs) === 'false')) return answered('not required')
  if (signs.status !== 0 || out(signs) !== 'true') return unsure(said(signs))
  return answered('signed')
}

/**
 * The two reading steps alone, which start no signing program:
 * -> { answer: 'not required'|'signed'|'not established', detail }. Never throws.
 */
export function signingSetting(root, { env = process.env, timeoutMs = LIMITS.signingProbeTimeoutMs, run = runGit } = {}) {
  try {
    return setting(caller(root, env, timeoutMs, run))
  } catch (e) {
    return unsure(e?.message || String(e))
  }
}

/**
 * -> { answer: 'not required'|'can sign'|'cannot sign'|'not established', detail }. Never throws.
 * `run(args, { cwd, env, timeout })` answers as `spawnSync` does.
 */
export function probeSigning(root, { env = process.env, timeoutMs = LIMITS.signingProbeTimeoutMs, run = runGit } = {}) {
  let scratch = null
  try {
    const git = caller(root, env, timeoutMs, run)
    const read = setting(git)
    if (read.answer !== 'signed') return read

    const store = git(['rev-parse', '--git-path', 'objects'])
    if (store.status !== 0) return unsure(said(store))
    const empty = git(['hash-object', '-t', 'tree', '--stdin'])
    if (empty.status !== 0) return unsure(said(empty))

    scratch = mkdtempSync(join(tmpdir(), 'interlock-signing-'))
    // `commit-tree` does not honour `commit.gpgsign`, so `-S` asks for the signature.
    const signed = git(
      ['commit-tree', '-S', out(empty), '-m', 'interlock signing probe'],
      { GIT_OBJECT_DIRECTORY: scratch, GIT_ALTERNATE_OBJECT_DIRECTORIES: alternate(resolve(root, out(store))) },
      `the signer did not answer within ${timeoutMs} ms`
    )
    // Any refusal, the signer's or not: `git commit` would be refused the same way.
    return signed.status === 0 ? answered('can sign') : answered('cannot sign', said(signed))
  } catch (e) {
    return unsure(e?.message || String(e))
  } finally {
    if (scratch) {
      try {
        rmSync(scratch, { recursive: true, force: true })
      } catch {
        // A signer left running may still hold it; the answer stands.
      }
    }
  }
}

/** What `run start` does with the probe: -> { halt: string|null, banners: string[] }. */
export function signingStart(ctx, manifest) {
  const silent = { halt: null, banners: [] }
  if (manifest.flags?.noCommit === true || manifest.flags?.applyOnly === true) return silent
  const probe = ctx.deps?.probeSigning ?? probeSigning
  const { answer, detail } = probe(ctx.root, { env: ctx.env })
  if (answer === 'cannot sign') {
    return {
      halt: `${CANNOT_SIGN} ${detail} — set the signing right and start again, or start with --no-commit and commit the result yourself`,
      banners: []
    }
  }
  if (answer === 'not established') return { halt: null, banners: [`${NOT_PROBED} ${detail}`] }
  return silent
}
