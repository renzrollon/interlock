// The suite must not write into the corpora the suite measures.
//
// `--root` defaults to `.`, so any test that spawns the real binary without
// either `--root` or a pinned `cwd` resolves its root to this repository. Every
// corpus append it then makes (a trajectory event, a review-metrics record)
// lands in the developer's live `.claude/`, where `interlock report` reads it.
// That is two defects at once: the report ends up measuring the test suite
// rather than the loop, and a test can pass on state some earlier run left
// behind rather than on state it wrote itself.
//
// `scripts/test.mjs` lists the corpora before and after the one run it makes and
// fails when they differ. It is dynamic rather than a source-level lint on
// purpose: a new test file that spawns the binary unpinned is caught without
// anyone having to teach a regex about it. It used to be a test that ran most of
// the suite a second time to learn the same thing.

import { existsSync, readdirSync, statSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { resolveStateHome } from '../lib/state-home.mjs'

/**
 * The corpora `interlock report` reads, plus the handoff directory a halted
 * close writes its resume card into. A write to any of them from an unpinned
 * test is the same defect: a later read cannot tell it from a real run's.
 */
export const CORPORA = Object.freeze(['.claude/ship', '.claude/metrics', '.claude/handoff', '.claude/learning'])

/**
 * Every checkout whose corpora a stray spawn could reach: this repository, and,
 * when it is itself a linked worktree, the main checkout its corpora resolve to
 * (ship/state-home). Guarding only the worktree would pass a test whose unpinned
 * append landed in the main checkout.
 */
export function guardedRoots(repo) {
  const roots = [resolve(repo)]
  const resolved = resolveStateHome(repo, { env: {} })
  if (resolved.surface === 'linked-worktree' && resolve(resolved.home) !== roots[0]) roots.push(resolve(resolved.home))
  return roots
}

/** Size and mtime of every file in the corpora, by path. Throws when one cannot be read. */
export function snapshot(roots) {
  const files = new Map()
  const walk = dir => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name)
      if (entry.isDirectory()) walk(path)
      else if (entry.isFile()) {
        const s = statSync(path)
        files.set(path, `${s.size} ${s.mtimeMs}`)
      }
    }
  }
  for (const root of roots) {
    for (const corpus of CORPORA) if (existsSync(join(root, corpus))) walk(join(root, corpus))
  }
  return files
}

/** What changed between two snapshots, as `created|changed|removed <path>` lines. */
export function difference(before, after) {
  const out = []
  for (const [path, mark] of after) {
    if (!before.has(path)) out.push(`created ${path}`)
    else if (before.get(path) !== mark) out.push(`changed ${path}`)
  }
  for (const path of before.keys()) if (!after.has(path)) out.push(`removed ${path}`)
  return out.sort()
}
