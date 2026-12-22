// The leading failing-test wave: which section of `tasks.md`, if any, a run plans
// as one. Moved out of `lib/run.mjs` unchanged, which re-exports it.
//
// Pure: the marker and the classification in, a group and its banners out.

import { RED_SECTION_MARKER } from './artifacts.mjs'

/**
 * Which section, if any, runs as the leading failing-test wave.
 *
 * The execution half of the TDD task shape `/interlock:spec` authors. It is
 * resolved here rather than in the planner because it comes from `tasks.md` —
 * `lib/waves.mjs` is pure and cannot read a file — and rather than from the
 * classifier because the shape is a fact the author wrote down, not a judgement
 * worth re-taking on every run. That is also why nothing in the classifier
 * prompt changed for this: a change nobody authored for TDD is classified today
 * exactly as it was yesterday.
 *
 * Precedence, and every branch says what it did:
 *   1. `--no-tdd` refuses the shape outright.
 *   2. The explicit `tasks.md` marker wins, with no flag needed.
 *   3. `--tdd` with no marker falls back to STRUCTURE: the lowest section whose
 *      classified tasks are all test tasks. This is what makes the flag useful
 *      on a change written test-first without the exact heading.
 *   4. Otherwise there is no red wave, which is the ordinary case.
 *
 * @param {{tddMode: string|null, redSection: number|null, tasks?: Array}} input
 *   `tasks` is the classification. OMIT it where no classification exists yet —
 *   the plan-reuse check at `runStart` runs before the classifier — and step 3
 *   is skipped silently rather than reported as unavailable, because "we cannot
 *   answer that yet" is not the same claim as "there is no red wave here". The
 *   cost is that a structurally-inferred shape does not match a stored
 *   fingerprint and re-plans; the alternative is reusing a plan built for the
 *   other shape, which is the failure the fingerprint exists to prevent.
 * @returns {{group: number|undefined, banners: string[]}}
 */
export function resolveRedWave({ tddMode, redSection, tasks }) {
  const banners = []
  const marker = Number.isInteger(redSection) ? redSection : null

  if (tddMode === 'no-tdd') {
    if (marker !== null) {
      banners.push(
        `TDD SHAPE REFUSED: tasks.md section ${marker} is marked as a leading failing-test wave, ` +
          `and --no-tdd was passed — its tests defer to the trailing test wave like any other`
      )
    }
    return { group: undefined, banners }
  }

  if (marker !== null) return { group: marker, banners }

  if (tddMode === 'tdd' && Array.isArray(tasks)) {
    const groups = [...new Set(tasks.map(t => t && t.group).filter(Number.isInteger))].sort(
      (a, b) => a - b
    )
    const lowest = groups[0]
    const inLowest = tasks.filter(t => t && t.group === lowest)
    if (lowest !== undefined && inLowest.length && inLowest.every(t => t.isTestTask === true)) {
      banners.push(
        `TDD SHAPE INFERRED: tasks.md carries no "${RED_SECTION_MARKER}" heading, but every task ` +
          `classified in section ${lowest} is a test task, so --tdd is honoured against that section`
      )
      return { group: lowest, banners }
    }
    banners.push(
      `TDD SHAPE UNAVAILABLE: --tdd was passed, but tasks.md has no "${RED_SECTION_MARKER}" ` +
        `heading and the first section is not all test tasks — there is no failing suite to run ` +
        `first, so this run is planned in the ordinary shape`
    )
  }

  return { group: undefined, banners }
}
