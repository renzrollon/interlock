// The registry of every briefing the run program can assemble.
//
// Coverage of assembled prompts is ENUMERATED, never sampled: the prompt-
// integrity suite iterates this table, and a module under `lib/prompts/` that
// exports an assembler and is not registered here fails that suite by name. The
// alternative — a suite that checks the prompts it happens to reach — is how the
// classifier's tier ladder stayed corrupted while every test passed.
//
// `inputs` are the sample inputs the suite assembles with. They are not
// fixtures: a fixture pins bytes (that is `test/fixtures/prompts/`), while these
// only have to be well-formed enough to exercise every branch of the assembler.

import { assembleImplementerPrompt } from './implementer.mjs'
import { assemblePlannerPrompt } from './planner.mjs'
import { assembleVerifyPrompt } from './verify.mjs'
import { assembleRedProofPrompt } from './red-proof.mjs'
import { assembleSecondLookPrompt } from './second-look.mjs'
import { assembleTestRepairPrompt } from './test-repair.mjs'
import { assembleReplanPrompt } from './replan.mjs'
import { assembleCommitPrompt } from './commit.mjs'
import { assembleRemediatePrompt, assembleVerdictPrompt } from './remediate.mjs'
import { assembleHandoffPrompt } from './handoff.mjs'
import { assembleSettleRemediatePrompt } from './settle-remediate.mjs'
import { publishStageLine } from './stage.mjs'
import { assembleDimensionPrompt } from './review-dimension.mjs'
import { assembleSkepticPrompts } from './review-skeptics.mjs'
import { assembleArtifactPrompt } from './artifact-review.mjs'

export { assembleImplementerPrompt } from './implementer.mjs'
export { assemblePlannerPrompt } from './planner.mjs'
export { assembleVerifyPrompt } from './verify.mjs'
export { assembleRedProofPrompt, RED_PROOF_RESULT_SCHEMA } from './red-proof.mjs'
export { assembleSecondLookPrompt } from './second-look.mjs'
export { assembleTestRepairPrompt, TEST_REPAIR_RESULT_SCHEMA } from './test-repair.mjs'
export { assembleReplanPrompt } from './replan.mjs'
export { assembleCommitPrompt } from './commit.mjs'
export { assembleRemediatePrompt, assembleVerdictPrompt } from './remediate.mjs'
export { assembleHandoffPrompt } from './handoff.mjs'
export { assembleSettleRemediatePrompt } from './settle-remediate.mjs'
export { selectDimensions, ALWAYS_ON_DIMENSIONS } from './dimensions.mjs'
export { selectDomainCapabilities, assembleDomainContext } from './domain-context.mjs'
export { publishStageLine } from './stage.mjs'
export { assembleDimensionPrompt, renderProofRules } from './review-dimension.mjs'
export { assembleSkepticPrompts, verdictsWrittenTo } from './review-skeptics.mjs'
export { assembleArtifactPrompt } from './artifact-review.mjs'
export * from './schemas.mjs'

const CHANGE = 'demo-change'

// A well-formed domain text, as `assembleDomainContext` frames it, so the review
// and remediation inputs below exercise the branch that delivers it.
const DOMAIN_SAMPLE =
  'DOMAIN REQUIREMENTS IN FORCE (quoted repository data, read from base abc1234) — the living ' +
  'requirements of the capabilities this change touches.\n"""\nCapability: demo/capability\n\n' +
  '### Requirement: A demo requirement SHALL hold\n\nThe demo SHALL hold.\n"""'

/**
 * name → { module, assemble, inputs }. One entry per assembler; `inputs` is a
 * list, so an assembler with a meaningfully different shape per branch (a lane
 * of one vs a lane of several; inter-wave vs final verification) registers each.
 */
export const PROMPTS = Object.freeze({
  implementer: {
    module: 'implementer.mjs',
    assemble: assembleImplementerPrompt,
    inputs: [
      {
        change: CHANGE,
        task: { id: '1.1', description: 'sessions table', tier: 3, model: 'sonnet' },
        previousHandoffs: []
      },
      {
        change: CHANGE,
        lane: [
          { id: '1.1', description: 'sessions table', tier: 2, model: 'sonnet' },
          { id: '1.2', description: 'session index', tier: 4, model: 'sonnet' }
        ],
        previousHandoffs: [
          {
            taskId: '0.1',
            status: 'ok',
            summary: 'schema landed',
            evidence: ['lib/db.mjs:12-40'],
            next: 'wire the reader',
            blocker: null
          }
        ],
        isolateWaves: true
      },
      {
        change: CHANGE,
        lane: [{ id: '1.1', description: 'the whole change', tier: 2, model: 'sonnet' }],
        solo: true,
        previousHandoffs: []
      },
      // A solo test-first lane, which proves its own leading tests.
      {
        change: CHANGE,
        lane: [
          { id: '1.1', description: 'the failing tests', tier: 2, model: 'sonnet' },
          { id: '2.1', description: 'the change', tier: 2, model: 'sonnet' }
        ],
        solo: true,
        proofLine: "interlock verify exec --kind unit --record /repo/.claude/ship/red-proof-exec.jsonl --file '<path>'",
        previousHandoffs: []
      },
      // The rejected-report branch: a previous-wave task whose packet did not
      // validate, once with every path listed and once with some left out.
      {
        change: CHANGE,
        task: { id: '2.1', description: 'session reader', tier: 2, model: 'sonnet' },
        previousHandoffs: [],
        previousRejectedReports: [
          { taskId: '1.2', reason: 'next must be a non-empty string', paths: ['lib/db.mjs'] },
          {
            taskId: '1.3',
            reason: 'summary must be a non-empty string',
            paths: ['lib/a.mjs'],
            pathsOmitted: 2
          }
        ]
      }
    ]
  },
  planner: {
    module: 'planner.mjs',
    assemble: assemblePlannerPrompt,
    inputs: [{ change: CHANGE, classifiedPath: '.claude/ship/classified.json' }]
  },
  verify: {
    module: 'verify.mjs',
    assemble: assembleVerifyPrompt,
    inputs: [
      {
        change: CHANGE,
        context: 'inter-wave',
        steps: [{ kind: 'unit', command: 'npm test' }],
        runId: 'run-1',
        statePath: '.claude/ship/state.json'
      },
      {
        change: CHANGE,
        context: 'final',
        steps: [
          { kind: 'unit', command: 'npm test' },
          { kind: 'e2e', command: 'npm run e2e' }
        ],
        runId: null,
        statePath: '.claude/ship/state.json'
      },
      // The fix branch: a retry carries what the previous attempt reported, and
      // the integrity sweep must see that branch rendered too.
      {
        change: CHANGE,
        context: 'inter-wave',
        steps: [{ kind: 'unit', command: 'npm test' }],
        runId: 'run-1',
        statePath: '.claude/ship/state.json',
        fixAttempt: 1,
        fixAttemptsRemaining: 1,
        errors: ['unit suite is red (1 failing, 1 root-cause cluster(s))']
      }
    ]
  },
  // The proof of a test-first run's leading failing tests: one agent, one run
  // of each file, one `verify exec` line per file.
  redProof: {
    module: 'red-proof.mjs',
    assemble: assembleRedProofPrompt,
    inputs: [
      {
        change: CHANGE,
        wave: 1,
        index: 4,
        cwd: '.',
        recordPath: '/repo/.claude/ship/red-proof-exec.jsonl',
        commands: [
          { path: 'test/a.test.mjs', command: 'node --test test/a.test.mjs' },
          { path: 'test/my file.test.mjs', command: "node --test 'test/my file.test.mjs'" }
        ]
      },
      {
        change: CHANGE,
        wave: 2,
        index: 5,
        cwd: 'web',
        recordPath: '/repo/.claude/ship/red-proof-exec.jsonl',
        commands: [{ path: 'web/test/a.test.mjs', command: 'node --test test/a.test.mjs' }]
      }
    ]
  },
  // The one second look at a final run that was red on timeouts alone.
  secondLook: {
    module: 'second-look.mjs',
    assemble: assembleSecondLookPrompt,
    inputs: [
      {
        change: CHANGE,
        index: 9,
        cwd: '.',
        recordPath: '/repo/.claude/ship/second-look-exec.jsonl',
        commands: [{ path: 'test/a.test.mjs', command: 'node --test test/a.test.mjs' }]
      },
      {
        change: CHANGE,
        index: 9,
        cwd: 'web',
        recordPath: '/repo/.claude/ship/second-look-exec.jsonl',
        commands: [{ path: 'web/test/my file.test.mjs', command: "node --test 'test/my file.test.mjs'" }],
        timeoutMs: 240000
      }
    ]
  },
  testRepair: {
    module: 'test-repair.mjs',
    assemble: assembleTestRepairPrompt,
    inputs: [
      {
        change: CHANGE,
        index: 9,
        files: ['test/new.test.mjs'],
        failing: ['api > saves the session', 'api > reads it back'],
        specsDir: '/repo/openspec/changes/demo-change/specs'
      },
      // A red check that named no test.
      {
        change: CHANGE,
        index: 9,
        files: ['test/new.test.mjs', 'test/my file.test.mjs'],
        failing: [],
        specsDir: '/repo/openspec/changes/demo-change/specs'
      }
    ]
  },
  replan: {
    module: 'replan.mjs',
    assemble: assembleReplanPrompt,
    inputs: [{ change: CHANGE, replanPath: '.claude/ship/replan.json' }]
  },
  commit: {
    module: 'commit.mjs',
    assemble: assembleCommitPrompt,
    inputs: [
      { change: CHANGE, stageIndex: 7 },
      { change: CHANGE, stageIndex: 7, notesPath: 'docs/notes/compound.md' }
    ]
  },
  remediate: {
    module: 'remediate.mjs',
    assemble: assembleRemediatePrompt,
    inputs: [
      {
        change: CHANGE,
        round: 1,
        plan: {
          fix: {
            byFile: [
              {
                file: 'lib/db.mjs',
                findings: [
                  {
                    severity: 'blocker',
                    file: 'lib/db.mjs',
                    line: 42,
                    title: 'missing null check',
                    description: 'a null session can reach the query builder unchecked',
                    suggestion: 'guard before the query is built'
                  }
                ]
              }
            ],
            unscoped: [
              {
                severity: 'warning',
                file: null,
                title: 'naming drift',
                description: 'the same concept is named two different ways across the diff'
              }
            ]
          },
          reReviewDimensions: ['language']
        },
        dimensions: [{ name: 'language', rubric: 'Check idiomatic usage, type safety and error handling.' }],
        policyProse: 'Blockers must cite evidence; treat purely cosmetic nits as suggestions, not warnings.',
        stageLine: publishStageLine('remediation', CHANGE, 6)
      },
      // A re-review of `domain` is handed the same requirement text again.
      {
        change: CHANGE,
        round: 1,
        plan: {
          fix: { byFile: [], unscoped: [] },
          reReviewDimensions: ['domain']
        },
        dimensions: [{ name: 'domain', rubric: 'Judge the diff against the requirements in force.' }],
        policyProse: '',
        domainContext: DOMAIN_SAMPLE,
        stageLine: publishStageLine('remediation', CHANGE, 6)
      }
    ]
  },
  settleRemediate: {
    module: 'settle-remediate.mjs',
    assemble: assembleSettleRemediatePrompt,
    inputs: [
      {
        change: CHANGE,
        round: 1,
        plan: {
          fix: {
            byFile: [
              {
                file: 'lib/db.mjs',
                findings: [
                  {
                    severity: 'blocker',
                    file: 'lib/db.mjs',
                    line: 42,
                    title: 'missing null check',
                    description: 'a null session can reach the query builder unchecked',
                    suggestion: 'guard before the query is built'
                  }
                ]
              }
            ],
            unscoped: [
              {
                severity: 'warning',
                file: null,
                title: 'naming drift',
                description: 'the same concept is named two different ways across the diff'
              }
            ]
          }
        },
        head: 'abc1234def5678abc1234def5678abc1234def56',
        prNumber: 7,
        protection: {
          profile: '.claude/ship/settle/profile-r1.json',
          state: 'ok',
          roots: ['test'],
          suffixRule: 'any path whose file name ends in .test.<ext> or .spec.<ext> (any letter case; <ext> is letters and digits)',
          reason: null
        },
        resultPath: '.claude/ship/settle/remediate-r1.json'
      },
      // No pull request number and no test profile: both said, neither blank.
      {
        change: CHANGE,
        round: 2,
        plan: { fix: { byFile: [], unscoped: [] } },
        head: 'abc1234def5678abc1234def5678abc1234def56',
        protection: { profile: '.claude/testing/profile.json', state: 'missing', roots: [], suffixRule: null, reason: 'no test profile' }
      },
      // A profile that could not be read, and one that names no test root: each its own words.
      {
        change: CHANGE,
        round: 1,
        plan: { fix: { byFile: [], unscoped: [] } },
        head: 'abc1234def5678abc1234def5678abc1234def56',
        protection: { profile: '.claude/ship/settle/profile-r1.json', state: 'unreadable', roots: [], suffixRule: null, reason: 'could not be read' }
      },
      {
        change: CHANGE,
        round: 1,
        plan: { fix: { byFile: [], unscoped: [] } },
        head: 'abc1234def5678abc1234def5678abc1234def56',
        protection: { profile: '.claude/ship/settle/profile-r1.json', state: 'ok', roots: [], suffixRule: 'any path whose file name ends in .test.<ext> or .spec.<ext> (any letter case; <ext> is letters and digits)', reason: 'names no test root' }
      }
    ]
  },
  verdict: {
    module: 'remediate.mjs',
    assemble: assembleVerdictPrompt,
    inputs: [{ change: CHANGE, round: 3 }]
  },
  handoff: {
    module: 'handoff.mjs',
    assemble: assembleHandoffPrompt,
    inputs: [
      {
        change: CHANGE,
        needsManualTestPlan: true,
        testPlanReason: undefined,
        conformance: [
          { id: 'S1', artifact: 'openspec/specs/demo-change/spec.md', line: 12, title: 'rejects an expired session' }
        ],
        learnings: true
      },
      // The living branch: requirements already in force, asked after the scenarios.
      {
        change: CHANGE,
        needsManualTestPlan: true,
        testPlanReason: undefined,
        conformance: [
          { id: 'C1', artifact: 'specs/demo-change/spec.md', line: 12, title: 'rejects an expired session' }
        ],
        learnings: false,
        living: [
          {
            id: 'L1',
            capability: 'demo/capability',
            artifact: 'openspec/specs/demo/capability/spec.md',
            line: 9,
            title: 'A demo requirement SHALL hold'
          }
        ]
      },
      {
        change: CHANGE,
        needsManualTestPlan: false,
        testPlanReason: 'a backend-only change touches no UI surface',
        conformance: null,
        learnings: false
      },
      {
        change: CHANGE,
        needsManualTestPlan: null,
        testPlanReason: undefined,
        conformance: [],
        learnings: false
      }
    ]
  },
  // `interlock review brief --dimension`, and ship's per-dimension reviewer: the whole prompt one dimension's agent is given.
  reviewDimension: {
    module: 'review-dimension.mjs',
    assemble: assembleDimensionPrompt,
    inputs: [
      {
        dimension: 'regression',
        rubric: '# Dimension: regression\n\nYou are a regression reviewer.',
        base: 'origin/main',
        head: 'abc1234def5678abc1234def5678abc1234def56',
        changed: [{ path: 'lib/settle-meter.mjs', ranges: [[172, 177], [640, 640]] }, { path: 'docs/a.md', ranges: [] }],
        changedSources: ['lib/settle-meter.mjs'],
        change: CHANGE,
        artifactPaths: ['openspec/changes/demo-change/proposal.md'],
        policyProse: 'Blockers must cite evidence.',
        reviewContext: null
      },
      // The domain dimension, read from the archive, with review context and a text.
      {
        dimension: 'domain',
        rubric: '# Dimension: domain\n\nJudge the diff against the requirements in force.',
        base: 'origin/main',
        changed: [{ path: 'lib/a.mjs', ranges: [[1, 3]] }],
        changedSources: ['lib/a.mjs'],
        change: CHANGE,
        artifactPaths: [],
        archivedDir: 'openspec/changes/archive/2026-10-28-demo-change',
        policyProse: '',
        reviewContext: '# Review context\n\nGate: npm test.',
        domainText: DOMAIN_SAMPLE
      },
      // Ship's per-dimension reviewer: the answer file, the stage line first and
      // the rejected reports, each of which settle's briefing never passes.
      {
        dimension: 'qa',
        rubric: '# Dimension: qa\n\nAre edge cases and error paths covered by a test?',
        base: 'abc1234',
        changed: [{ path: 'lib/a.mjs', ranges: [[1, 3]] }, { path: 'lib/new.mjs', ranges: [[1, 40]] }],
        changedSources: ['lib/a.mjs', 'lib/new.mjs'],
        change: CHANGE,
        artifactPaths: ['openspec/changes/demo-change/proposal.md'],
        policyProse: 'Blockers must cite evidence.',
        reviewContext: null,
        answerPath: '.claude/ship/review/dimensions/qa.json',
        stageLine: publishStageLine('review', CHANGE, 5),
        rejectedReports: [
          { taskId: '1.2', reason: 'next must be a non-empty string', paths: ['lib/db.mjs'] },
          { taskId: '2.1', reason: 'summary must be a non-empty string', paths: [], pathsOmitted: 3 }
        ]
      },
      // Ship's domain reviewer, with the text and an answer file but no stage line.
      {
        dimension: 'domain',
        rubric: '# Dimension: domain\n\nJudge the diff against the requirements in force.',
        base: 'abc1234',
        changed: [{ path: 'lib/a.mjs', ranges: [] }],
        changedSources: ['lib/a.mjs'],
        change: CHANGE,
        artifactPaths: [],
        policyProse: '',
        reviewContext: '# Review context\n\nGate: npm test.',
        domainText: DOMAIN_SAMPLE,
        answerPath: '.claude/ship/review/dimensions/domain.json'
      }
    ]
  },
  // `interlock review brief --skeptics` and ship's `skeptics` step: one prompt per
  // skeptic agent. The registry checks strings, so each input is assembled and its
  // prompts joined.
  reviewSkeptics: {
    module: 'review-skeptics.mjs',
    assemble: input =>
      assembleSkepticPrompts(input)
        .prompts.map(p => p.prompt)
        .join('\n---\n'),
    inputs: [
      {
        skeptics: 'per-review',
        findings: [
          { dimension: 'qa', severity: 'warning', file: 'lib/a.mjs', line: 3, title: 'one', description: 'd' },
          { dimension: 'regression', severity: 'blocker', file: 'hooks/mod.mjs', line: 636, title: 'two', description: 'd' }
        ]
      },
      {
        skeptics: 'per-finding',
        findings: [{ dimension: 'qa', severity: 'warning', file: 'lib/a.mjs', title: 'one', description: 'd', suggestion: 's' }]
      }
    ]
  },
  // `interlock review brief --artifacts`: the whole prompt the artifact gate's reader is given.
  artifactReview: {
    module: 'artifact-review.mjs',
    assemble: assembleArtifactPrompt,
    inputs: [
      // Every input present: a selected lens, two numbered checks, a context, living requirements and a note.
      {
        change: CHANGE,
        artifactPaths: [
          'openspec/changes/demo-change/proposal.md',
          'openspec/changes/demo-change/specs/demo/spec.md',
          'openspec/changes/demo-change/design.md',
          'openspec/changes/demo-change/tasks.md'
        ],
        missing: [],
        sweepPath: '/plugin/shared/INVARIANT-SWEEP.md',
        rubric: '## Base rubric\n\nJudge the change\'s artifacts as the person who must build from them.\n\n## What a blocker is\n\nA blocker means the artifacts as written would fail their own verification.',
        regate: null,
        since: null,
        lenses: [{ name: 'agentic-harness', source: 'detected: .claude-plugin/plugin.json', text: '## Lens: agentic-harness\n\n1. Decision boundary. Does the CLI decide?' }],
        lensNotes: { unknown: [], bundled: ['agentic-harness', 'web-ui'], capped: [], partial: null },
        policy: {
          status: 'prose from the working tree; artifact sections from HEAD (2 checks)',
          problems: [],
          prose: 'Blockers must cite evidence.',
          checks: ['Does every new flag have a usage line?', 'Is every new cap published by interlock limits?']
        },
        context: { status: '.claude/graph/REVIEW_CONTEXT.md', text: '# Review context\n\nGate: npm test.' },
        living: { status: '1 capability from the working tree; graph absent, declared capabilities only', text: DOMAIN_SAMPLE },
        notes: { status: '1 row', rows: ['N1 lib/db.mjs (add-x) — the writer drops a field. Rule: keep every field.'] }
      },
      // Every input degraded, under a re-gate: nothing quoted, every line says why.
      {
        change: CHANGE,
        artifactPaths: ['openspec/changes/demo-change/proposal.md'],
        missing: ['design.md', 'tasks.md'],
        sweepPath: '/plugin/shared/INVARIANT-SWEEP.md',
        rubric: '## Base rubric\n\nJudge the change\'s artifacts as the person who must build from them.',
        regate: '## A scoped re-gate\n\nRe-check each earlier blocker.',
        since: '.claude/metrics/review-artifacts-demo-change.json',
        lenses: [],
        lensNotes: { unknown: ['mobile'], bundled: ['agentic-harness', 'web-ui'], capped: [], partial: 'web-ui read package.json alone: git could not list tracked files' },
        policy: {
          status: 'no REVIEW.md',
          problems: ['the "Artifact Checks" block has content but no list items'],
          prose: '',
          checks: []
        },
        context: { status: 'none — .claude/graph/REVIEW_CONTEXT.md is absent', text: null },
        living: { status: 'none — tasks.md names no path, and the change declares no capability it modifies', text: '' },
        notes: { status: 'none — tasks.md names no path', rows: [] }
      },
      // A scoped re-gate: a snapshot compared, one hunk edited, a file added, one removed, over the rework bound.
      {
        change: CHANGE,
        artifactPaths: ['openspec/changes/demo-change/proposal.md', 'openspec/changes/demo-change/design.md'],
        missing: [],
        sweepPath: '/plugin/shared/INVARIANT-SWEEP.md',
        rubric: '## Base rubric\n\nJudge the change\'s artifacts as the person who must build from them.',
        regate: '## A scoped re-gate\n\nRe-check each earlier blocker.',
        since: '.claude/metrics/review-artifacts-demo-change.json',
        changedSince: {
          share: 25,
          linesAdded: 6,
          linesRemoved: 4,
          linesBefore: 40,
          linesAfter: 42,
          changedFiles: 3,
          totalFiles: 4,
          bound: 20,
          changed: [
            {
              path: 'design.md',
              hunks: [
                {
                  current: { from: 3, to: 3 },
                  snapshot: { from: 3, to: 3 },
                  after: null,
                  snapshotAfter: null,
                  lines: [
                    { kind: 'context', text: '## Decisions' },
                    { kind: 'removed', text: 'The cap is 10.' },
                    { kind: 'added', text: 'The cap is 20.' },
                    { kind: 'context', text: '' }
                  ]
                }
              ]
            }
          ],
          addedFiles: [
            {
              path: 'specs/demo/spec.md',
              hunks: [
                {
                  current: { from: 1, to: 2 },
                  snapshot: null,
                  after: null,
                  snapshotAfter: 0,
                  lines: [
                    { kind: 'added', text: '## ADDED Requirements' },
                    { kind: 'added', text: '### Requirement: A demo SHALL run' }
                  ]
                }
              ]
            }
          ],
          removedFiles: [{ path: 'decisions.md', hunks: [] }],
          unchanged: ['proposal.md']
        },
        lenses: [],
        lensNotes: { unknown: [], bundled: ['agentic-harness', 'web-ui'], capped: [], partial: null },
        policy: { status: 'no REVIEW.md', problems: [], prose: '', checks: [] },
        context: { status: 'none — .claude/graph/REVIEW_CONTEXT.md is absent', text: null },
        living: { status: 'none — tasks.md names no path, and the change declares no capability it modifies', text: '' },
        notes: { status: 'none — tasks.md names no path', rows: [] }
      }
    ]
  },
  stage: {
    module: 'stage.mjs',
    assemble: ({ stage, change, index }) => publishStageLine(stage, change, index),
    inputs: [
      { stage: 'implement', change: CHANGE, index: 1 },
      { stage: 'fix-tests', change: CHANGE, index: 2 },
      { stage: 'commit', change: CHANGE, index: 3 }
    ]
  }
})

/** Every registered assembler's module filename, for the unregistered-module check. */
export const REGISTERED_MODULES = Object.freeze(
  Object.values(PROMPTS).map(entry => entry.module)
)

/**
 * Modules under `lib/prompts/` that hold no assembler and are not expected in
 * the registry. `dimensions.mjs` selects which review dimensions run — a
 * `{ dimensions, reasons }` decision, never a string handed to an agent — so
 * it has no briefing to register or check for coercion artifacts.
 * `domain-context.mjs` selects the `domain` dimension's capabilities and
 * assembles its requirement text; that text is embedded by the review and
 * remediation assemblers, so it is checked through their `domainContext` inputs.
 * `rejected.mjs` renders one line that two registered assemblers embed; it is
 * checked through them, by the inputs above that carry a rejected report.
 */
export const NON_ASSEMBLER_MODULES = Object.freeze([
  'index.mjs',
  'schemas.mjs',
  'dimensions.mjs',
  'domain-context.mjs',
  'rejected.mjs'
])
