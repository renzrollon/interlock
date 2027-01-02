// Every cap the ship loop obeys, in one place.
//
// These numbers used to live in `skills/ship/SKILL.md` as prose — "cap two
// attempts", "cap five root-cause iterations", "more than two task failures".
// Prose caps drift: a number written in one heading gets restated differently
// three headings later, and nothing catches it. Worse, a model reading a cap in
// prose treats it as guidance, and the whole point of a cap is that it is not.
//
// So the loop engines read them from here, the CLI prints them, and the skills
// cite the CLI rather than restating the number. When a cap changes it changes
// once.
//
// Pure: no fs, no agent, no I/O.
// Exposed to skills as `interlock limits [--json]`.

/**
 * Ceilings that come from the dynamic-workflow runtime rather than from
 * Interlock policy. The runtime caps concurrency at 16 and total agents at 1000
 * per run; exceeding either is the runtime's error, not ours, so the planner
 * clamps below them rather than discovering them the hard way.
 * @see https://code.claude.com/docs/en/workflows
 */
export const RUNTIME = {
  maxConcurrentAgents: 16,
  maxAgentsPerRun: 1000
}

export const LIMITS = {
  /** Agents spawned per batch. Waves wider than this are split. */
  maxParallel: 8,

  // `maxTasksPerAgent` — the single scalar lane cap — was REMOVED here rather
  // than aliased to the tier table that replaced it (`LANE_CAPS.byTier` below).
  // It had six readers: the planner, `makeWave`, `createRunState`, the plan
  // fingerprint's canonical text, `formatFingerprint` and `formatLimits`. A
  // deprecated alias would have let any one of them keep reading a scalar while
  // the rest read the table, and the two would disagree silently about how long
  // a lane may get — which is the drift this module exists to prevent. Removing
  // it makes the sweep enforceable instead: a stale reader fails at import.

  /**
   * Targeted fix attempts after a failed inter-wave check, per wave. After
   * this the errors are recorded, warned about and handed to the next wave's
   * briefings, and the run continues — whatever the verdict said about them
   * blocking the next wave. The final verification still gates the commit.
   */
  interWaveFixAttempts: 2,

  /** Revisions of not-yet-executed wave groups, per run. */
  replansPerRun: 2,

  /** Review → fix → re-review cycles. Surviving blockers after this halt. */
  remediationRounds: 2,

  /**
   * Root-cause repair iterations against a red unit suite, across the whole
   * run. Repairing by root cause is slow by design; this bounds it before the
   * run turns into an open-ended debugging session.
   */
  rootCauseIterations: 5,

  /**
   * Task failures tolerated across all waves. Strictly more than this halts —
   * a run losing three tasks is not producing a coherent change.
   */
  taskFailureHalt: 2,

  /**
   * Steps one run of the ship program may take before it halts. A step is one
   * CLI call that yields a step record; a run that has taken this many without
   * reaching a terminal state is not converging.
   *
   * This was `MAX_LOOP_STEPS`, a literal restated in both drivers — a loop bound
   * the cap-authority spec forbids stating anywhere but here. It is enforced by
   * `lib/run.mjs`, which counts on the run manifest and returns a `halt` step
   * naming this cap once it is exceeded. A driver's own `RUNAWAY_BACKSTOP` is a
   * different thing: the host runtime's agent ceiling, not a policy cap.
   */
  maxRunSteps: 200,

  // `memoryEntriesPerRun` was removed here rather than wired. It had no reader
  // anywhere outside this file and its own value-pinning test, and memory
  // writing is not implemented as a counted operation — so wiring it would have
  // meant inventing an enforcement point to justify a number. A cap this module
  // prints but nothing obeys is the same failure as a cap written in prose,
  // which is the failure this module exists to end.

  /**
   * Soft budget for inter-wave verification. Past this, drop to typecheck only
   * rather than letting the checks outweigh the work they guard.
   *
   * This is a floor, not the budget every run gets: a test profile whose
   * `unit.timeout_ms` is a positive integer raises it to `interWaveVerifications`
   * times that allowance (`interWaveVerifyBudget` in `lib/verify.mjs`), and
   * nothing a profile says can lower it. A caller's explicit `--budget-ms` still
   * overrides both.
   */
  interWaveVerifyBudgetMs: 60_000,

  /**
   * Combined stdout/stderr byte threshold past which a verify step's output is
   * spilled to disk (`lib/spill.mjs`) instead of returned inline. See
   * add-ship-run-inspectability design.md §3.
   */
  verifySpillBytes: 8192,

  /**
   * Character budget for a spilled step's head-and-tail preview, and the
   * ceiling every other verify-result text field must stay under. A result
   * field larger than this is rejected as an oversized-result leak rather than
   * judged.
   */
  verifyPreviewChars: 4096,

  /**
   * Inter-wave verification checkpoints allowed per run. A wave boundary is
   * ordering; a checkpoint is an agent. Ordering is free, so the cap is on
   * checkpoints, not on waves. Docs-only waves skip without consuming a slot.
   */
  interWaveVerifications: 3,

  /**
   * Character budget for one task's wave handoff — `summary`, `next`,
   * `blocker` and the joined `evidence` locators added together. A packet over
   * this is rejected whole rather than truncated: silent truncation is the
   * degradation the schema exists to forbid, and a next wave reading half a
   * sentence is worse off than one told the report was rejected. The task that
   * filed it stays done; the paths a rejected report hands on are held to this
   * same cap.
   * See add-wave-handoff-and-prompt-snapshots design.md §2.
   */
  maxHandoffChars: 2000,

  /**
   * Most skeptic agents one strict ship review's `skeptics` step spawns. A
   * positive integer, spent in pairs (a refuter and a second opinion): findings
   * go blockers first, then warnings in finding order, each getting its own
   * pair while two more spawns fit, and the last pair inside the cap becomes one
   * per-review pair over every finding left, bannered `SKEPTIC CAP REACHED`. The
   * step never exceeds it, so an odd value leaves one slot unused. Read by
   * `runFound` in `lib/run.mjs` through `allocateSkeptics`
   * (`lib/review-fanout.mjs`). The value is decision D17 of
   * fan-out-the-strict-ship-review (proposed 16, the runtime's agent slots).
   */
  maxSkepticSpawns: 16,

  /**
   * Byte ceiling for the repo-root `REVIEW.md` policy file. A file larger than
   * this is not scanned: it is reported as a problem and the run proceeds under
   * default policy (fail-open, add-interlock-review-policy design.md D3). The
   * bound exists so a pathological or accidental (a committed build log named
   * `REVIEW.md`) file cannot make the policy reader do unbounded work — the same
   * reason every other scan in this loop is bounded rather than trusting.
   * Read by `readReviewPolicy` in `lib/review-core.mjs`.
   */
  maxReviewPolicyBytes: 65_536,

  /**
   * Character budget for the living-requirement text one review prompt carries
   * in its `domain` dimension. Whole requirement blocks are added in capability
   * then spec order until the next would exceed this; every block left out is
   * counted in the text and named in the result, never cut mid-requirement. It
   * bounds a prompt, not a merge decision, so it lives here and not in
   * `MERGE_BANDS`. Read by `assembleDomainContext` in
   * `lib/prompts/domain-context.mjs`.
   * See judge-against-base-and-living-specs design.md D4.
   */
  maxDomainSpecChars: 12_000,

  /**
   * Most compound-note rows `interlock note match` prints before it names the
   * omitted count. Read by `matchNotes` in `lib/notes.mjs`.
   */
  maxNoteMatchRows: 20,

  /**
   * Most lenses one artifact brief carries. Lenses past it are left out in
   * source order and named on one `LENS CAPPED:` line, never dropped silently.
   * The value is the recommendation of D7 of `brief-and-record-the-artifact-gate`,
   * which the owner may replace. Read by `briefArtifacts` in `lib/review-cli.mjs`.
   */
  maxArtifactLenses: 3,

  /**
   * Most `## Artifact Checks` of `REVIEW.md` one artifact brief quotes. Checks
   * past it are left out in file order, the quoted ones keep their numbers
   * `review-md.1` onward, and the brief's policy line counts those left out.
   * The value is the recommendation of D7 of `brief-and-record-the-artifact-gate`,
   * which the owner may replace. Read by `briefArtifacts` in `lib/review-cli.mjs`.
   */
  maxArtifactChecks: 12,

  /**
   * The share of a change, in whole percent, that may differ from the snapshot
   * of an earlier artifact gate before a scoped re-gate brief adds a
   * `RE-GATE REWORK:` line saying a full gate is the owner's call. The line
   * widens nothing; the brief still carries the scoped rules and the changed
   * hunks. The value is the owner's answer to D3 of
   * `scope-suggest-and-evaluate-the-artifact-gate`. Read by `briefArtifacts`
   * in `lib/review-cli.mjs`.
   */
  maxRegateReworkPercent: 20,

  /**
   * Character budget for the `Changed since <file>` block of one scoped re-gate
   * brief. Hunks are added in file order until the next would exceed it; every
   * hunk left out is counted on the `RE-GATE:` line and in the block, which
   * points the reader at the re-gate rules' git scoping for the rest. It bounds a
   * prompt, like `maxDomainSpecChars`. Read by `assembleArtifactPrompt` in
   * `lib/prompts/artifact-review.mjs` (PR #47 review, M2).
   */
  maxRegateDiffChars: 24_000,

  /**
   * Most bytes of a gate snapshot a scoped re-gate reads back. A larger file is
   * not parsed: the brief says so on its `RE-GATE:` line and the re-gate rules'
   * git scoping applies. Read by `briefArtifacts` in `lib/review-cli.mjs`
   * (PR #47 review, H1).
   */
  maxArtifactSnapshotBytes: 4_194_304,

  /**
   * Most bytes of `.claude/graph/REVIEW_CONTEXT.md` a review brief quotes. A
   * larger file is not quoted, and the brief's `REVIEW CONTEXT:` line says why.
   * Read by `lib/review-cli.mjs` (PR #47 review, M2 and M3).
   */
  maxReviewContextBytes: 262_144,

  /**
   * Most bytes of a change's `depends-on.json` a reader parses. A larger file
   * is not parsed: it reads as an unreadable record, an error, never as no
   * bases. Read by `readRecord` in `lib/depends.mjs` (PR #49 review, M7).
   */
  maxDependsRecordBytes: 1_048_576,

  /**
   * Most bytes of one spec file the dependency check reads: a base's delta
   * spec it hashes, and a delta or living spec the undeclared-base search
   * parses. A larger file is not read and is named on a `DEPENDS INPUT NOT
   * READ:` line. Read by `lib/depends.mjs` (PR #49 review, M7).
   */
  maxDependsSpecBytes: 4_194_304,

  /**
   * Most bytes of one dependency manifest (`package.json`, a requirements
   * file, `go.mod`) the merge-confidence gather reads at either end of the
   * diff. A larger one is not parsed: it reads as `too-large`, which the
   * `diff.dependencies` signal turns into an amber. Read by
   * `gatherMergeEvidence` in `lib/merge-evidence.mjs`. 1 MiB is the figure
   * `maxDependsRecordBytes` uses; hand-written manifests reach a quarter of it.
   */
  maxManifestBytes: 1_048_576,

  /**
   * Most dependency manifests one diff may touch before the gather reads none
   * of them and records the count, which the `diff.dependencies` signal turns
   * into an amber. Each costs two reads, and a read runs up to four git
   * processes. A manifest under a test or fixture path is not counted (it is
   * never read), so every counted `package.json` and `go.mod` classes as source
   * on `diff.shape`; staying at or above `MERGE_BANDS.maxChangedFilesForMerge`
   * keeps this bound from being the sole reason such a diff leaves `MERGE`. A
   * pip requirements file classes as prose there, so more of them than this
   * bound can be the sole reason. Read by `gatherMergeEvidence` in
   * `lib/merge-evidence.mjs`.
   */
  maxManifestsRead: 50,

  /**
   * Most added names one read manifest may hold before the `diff.dependencies`
   * signal judges none of them and reads amber with the count. Each judged name
   * is a lookup in the design, read once per format. 500 is far past any
   * hand-written manifest's additions in one pull request, and over it the
   * reading fails toward a person. Read by `readDependencies` in
   * `lib/merge-confidence.mjs` (PR #54 review, M4).
   */
  maxDependencyNamesJudged: 500,

  /**
   * Most UTF-8 bytes of the test diff the merge-confidence gather parses: one
   * unified diff of the changed test paths, fixtures left out. A longer diff is
   * not parsed, and the `diff.tests` signal reads amber naming this bound.
   * Read by `gatherTestDiff` in `lib/merge-evidence.mjs` and named by
   * `readTests` in `lib/merge-confidence.mjs`. Over the last 60 commits here
   * the test patch had a median of 3.7 KB and a max of 343 KB; the value is
   * the one `maxManifestBytes` holds (flag-weakened-tests-at-merge, D15).
   */
  maxTestPatchBytes: 1_048_576,

  /**
   * Most removed test lines the gather keeps, across all files in path order,
   * and so the most the `diff.tests` evidence lists; the rest are counted.
   * Every count stays whole. Read by `gatherTestDiff` in
   * `lib/merge-evidence.mjs` and named by `readTests` in
   * `lib/merge-confidence.mjs`. Fifty lines is the most a person reads in a
   * merge description (flag-weakened-tests-at-merge, D16).
   */
  maxRemovedTestLinesListed: 50,

  /**
   * Width, in characters, each listed removed test line and marker line is
   * cut at. Over 2,396 removed test lines here the p99 was 147 characters.
   * Read by `gatherTestDiff` in `lib/merge-evidence.mjs`
   * (flag-weakened-tests-at-merge, D17).
   */
  removedTestLineChars: 160,

  /**
   * Fewest distinct changes whose evidence makes a `T1` (a file the compound
   * notes name) or `T3` (a blocker `check` tag) candidate in `interlock
   * review-policy suggest`. The value is the owner's answer to D3 of
   * `scope-suggest-and-evaluate-the-artifact-gate`. Read by
   * `lib/review-policy-cli.mjs`.
   */
  minSuggestChanges: 2,

  /**
   * Fewest joined artifact gates in the evidence window before `interlock
   * review-policy suggest` judges any Artifact Check stale; with fewer it says
   * stale was not judged. The value is the owner's answer to D3 of
   * `scope-suggest-and-evaluate-the-artifact-gate`. Read by
   * `lib/review-policy-cli.mjs`.
   */
  staleCheckGates: 10,

  /**
   * Most proof re-runs one review pass makes, for an unproven dimension or an
   * uncited file only (a declared `unread` input names none), before
   * `interlock review proof` stops naming dimensions and prints `PROOF CAP REACHED`. The count lives in
   * the record (`proof.reruns`, raised by each `--rerun-of` write that carries
   * answers), so the skill loops while the proof line exits 1 and never counts.
   * Read by `proofAnswer` in `lib/review-proof.mjs`.
   * See prove-the-review-covered-the-diff design.md §3 (D8, D19).
   */
  maxProofReruns: 1,

  /**
   * Most capabilities (delta spec files, `specs/<capability>/spec.md`) a
   * change carries before `interlock validate` says it is wide. Advisory: it
   * sets `width.wide`, never `ready`. The value is the owner's (ledger D1,
   * measure-change-width-before-the-gate); 8 is the recommendation. Read by
   * `inspectChange` in `lib/artifacts.mjs`.
   */
  maxChangeCapabilities: 8,

  /**
   * Most tasks a change carries before `interlock validate` says it is wide.
   * Advisory, like `maxChangeCapabilities`; 32 is the recommendation (ledger
   * D1). Read by `inspectChange` in `lib/artifacts.mjs`.
   */
  maxChangeTasks: 32,

  /**
   * Most times a headless spec session fixes the artifact gate's blockers and
   * runs a scoped re-gate (ledger D1 and D24 of
   * run-headless-from-intent-to-commit). The spec skill reads it from
   * `interlock limits`, and `decide` in `lib/headless.mjs` stops a run that
   * gated more often than one gate plus this many.
   */
  headlessGateFixRounds: 1,

  /**
   * Most changes one `/interlock:spec --batch` run writes. Items past it in
   * landing order are not a failed plan: they read `deferred` (over the cap) and
   * the `BATCH OVER CAP:` line names them, for a new plan. The value is the
   * owner's decision of 2026-12-01 (ledger D1, spec-several-changes-in-one-run).
   * Read by `lib/batch.mjs`.
   */
  maxBatchChanges: 5,

  /**
   * Most bytes of a spec batch plan the batch verbs parse. A larger file is not
   * parsed: every verb refuses it with exit 1, never a card. A plan of the size
   * `maxBatchChanges` writes is a few kilobytes; the bound keeps a file that is
   * not a plan from being ordered item by item. Read by `readPlan` in
   * `lib/batch.mjs` (PR #50 review, M15).
   */
  maxBatchPlanBytes: 65_536,

  /**
   * Most characters of an issue's cleaned body its issue file keeps. A longer
   * body is cut, never inside a surrogate pair, and the file and one
   * `ISSUE BODY CUT:` line say so. The value is over the 99th percentile of 500
   * public issue bodies, so about 1 issue in 170 is cut (design D13,
   * read-linked-issues-into-a-spec-batch). Read by `lib/batch-issue.mjs`.
   */
  maxIssueBodyChars: 16_384,

  /**
   * Most bytes of an issue file the batch plan verbs read back. A larger file is
   * not parsed: the check reports it, and status calls it no issue file. The
   * largest file `interlock batch issue` can write (body, title and labels at
   * three bytes a character, and every blocker URL at its longest) is about
   * 95,000 bytes, so a file it wrote always reads back (design D13,
   * read-linked-issues-into-a-spec-batch). Read by `lib/batch.mjs`.
   */
  maxIssueFileBytes: 131_072,

  /**
   * Rows of any one list — leftover task ids, wave tallies, degradation banners
   * — the halt resume card prints before it says how many it left out and names
   * the command that prints them all. The card is a pointer a person reads in
   * one sitting, not a second copy of the trajectory, so it is bounded; but a
   * silent head would make it lie, so the truncation is always stated. Read by
   * `lib/resume-card.mjs`.
   */
  resumeCardListRows: 40,

  /**
   * Failing tests the red-suite halt's `failing:` row names before it says how
   * many it left out. The row is one line beside the `SHIP HALTED` headline and
   * the `VERIFY HALT` / `UNIT HALT` lines, read to decide what to open first,
   * so it is short; the cut is always stated, and the close names the file
   * that holds the whole list. Read by `lib/verify.mjs`.
   */
  haltFailingTests: 5,

  /**
   * Choices the close of a ship run lists under `CHOICES MADE FOR YOU:` before it
   * says how many it left out and names the ledger. The block is read at the end
   * of a run by someone who did not watch it, so it holds what fits beside the
   * verdict, the open questions and the defaults first. Read by
   * `lib/close-choices.mjs`.
   */
  closeChoiceRows: 6,

  /**
   * Characters of a question, and of its resolution, one such row prints before
   * the cut is marked. Over the 1,490 rows of this repository's archived ledgers
   * the middle question is 59 characters and the middle resolution 139, and a
   * resolution opens with its answer. The checkpoint reading holds a finding's
   * title and a base's row to the same length. Read by `lib/close-choices.mjs`,
   * `lib/gate-reading.mjs` and `lib/checkpoint-reading.mjs`.
   */
  closeChoiceCellChars: 140,

  /**
   * Characters of one proposal section (`Why`, `What Changes`) the checkpoint
   * reading prints before it shortens the section inside its items; the
   * validate line is cut at it too. Over 120 archived proposals the middle
   * `Why` is 954 characters and the middle `What Changes` 2,299. Read by
   * `lib/checkpoint-reading.mjs`
   * (read-the-checkpoint-from-a-phone, design 3, D10 and D19).
   */
  checkpointReadChars: 2500,

  /**
   * The least a shortened item of the checkpoint reading keeps. Only when the
   * common length would fall under it are whole items left out, and counted.
   * Over the same proposals the common length is never under 81. Read by
   * `lib/checkpoint-reading.mjs`.
   */
  checkpointReadItemChars: 80,

  /**
   * Most finding titles, and most `builds on` rows, the checkpoint reading
   * lists before it says how many were left out. Over 99 gate files, blockers
   * and warnings together are 6 at the middle and 10 at the 75th percentile.
   * Read by `lib/checkpoint-reading.mjs`.
   */
  checkpointReadRows: 10,

  /**
   * Most characters of the push that says a change waits to be read: the host's
   * push tool asks for a message under 200. A longer change name is cut. Read
   * by `lib/checkpoint-reading.mjs`.
   */
  pushMessageChars: 199,

  /**
   * Characters of git's own message the close prints, and the run's records keep,
   * when the commit was refused. A refusal's cause is its first sentence or two; a
   * hook can print a whole log after it, and the row sits directly under the
   * headline. Read by `lib/receipt.mjs`.
   */
  commitReasonChars: 300,

  /**
   * Time each git call of the signing probe may take, in ms, the signed commit
   * among them. The doctor's `git` row allows its one call the same, and the
   * SessionStart hook gives the whole doctor 20 s. A signer that waits for a
   * touch or a passphrase is ended at it and read as not established. Read by
   * `lib/commit-signing.mjs`.
   */
  signingProbeTimeoutMs: 5000,

  /**
   * Characters of one failing test's name the `failing:` row prints before it
   * cuts the name and marks the cut. A name is transcribed from runner output
   * or falls back to the error message, which can be a whole stack trace; the
   * row keeps each name to its first line and this bound, so it stays the one
   * line `haltFailingTests` describes. Read by `lib/verify.mjs`.
   */
  haltFailingNameChars: 120,

  /**
   * Failing test names a ship run carries from one check to the next in the
   * wave state, so a later check can tell a new failure from one it already
   * knew. A longer list is cut and marked incomplete, which the comparison
   * reads as "could not compare". With names at most `haltFailingNameChars`
   * long this bounds the list near 24 KB. Read by `lib/run-judge.mjs`.
   */
  carriedFailingNames: 200,

  /**
   * Test files a ship run snapshots when it opens a guarded stage (fix-tests,
   * remediation, an inter-wave fix attempt). About four times the largest
   * public suite measured (4,611 files under the test-path rule in
   * microsoft/vscode); at about 28 µs a file that is near 0.6 s a pass and a
   * snapshot near 2.2 MB. Over it the stage is spoken as not compared and no
   * file is read. Counts the paths kept as tests, never the listing. Read by
   * `lib/test-gate.mjs`.
   */
  maxWatchedTestFiles: 20000,

  /**
   * Test files the proof of a test-first run's leading failing-test wave runs,
   * one time each, before the implementation starts. Across the 40 archived
   * changes that lead with a failing-tests section, the section names a median
   * of 6 distinct test files, p90 13, at most 17; 32 is the next power of two
   * above twice the largest. A file past it is named in `RED NOT SHOWN`, never
   * run. Read by `lib/run-red-proof.mjs`.
   */
  maxRedProofFiles: 32,

  /**
   * Test files the second look at a final unit run runs, one at a time and one
   * time each, when every failure of that run was a timeout. The figure is
   * `maxRedProofFiles`', for the same act: one agent running test files on their
   * own. More files than this is a machine that does not run the suite, not a few
   * files that lost a race for it, so the halt stands. Read by
   * `lib/run-second-look.mjs`.
   */
  maxSecondLookFiles: 32,

  /**
   * How long the second look may take at worst, in ms: its files, one after another
   * in one agent, each at up to the time the full run was measured to take. A runner
   * host ends an agent at 30 minutes unless told otherwise, and a look cut off half
   * way costs its time and proves nothing, so a longer one is not started. Read by
   * `lib/run-second-look.mjs`.
   */
  maxSecondLookMs: 25 * 60 * 1000,

  /**
   * Test files one repair round after a red final check may hold: the ones the run
   * created. Of the last 100 commits of this repository that added test files, 93
   * added 6 or fewer. Over it no round is given and the run says both figures: a
   * red check across that many new files is a run to read, not to repair unseen.
   * Read by `lib/run-test-repair.mjs`.
   */
  maxTestRepairFiles: 6,

  /**
   * Removed lines one `TESTS REPAIRED:` line quotes before it says how many more
   * there were. A relay copies every banner, so the line is bounded: at
   * `removedTestLineChars` a line, a full round of `maxTestRepairFiles` quotes
   * under 2,900 characters. The work file it names holds every line whole. Read
   * by `lib/run-test-repair.mjs`.
   */
  testRepairLinesListed: 3,

  /**
   * Changed paths one run evidence record may list. The largest list of touched
   * paths on the 34 ship receipts that carry one is 139 and the middle one is
   * 31; 500 leaves room for a wide change. Over it, no record is written and
   * the run says why. Read by `lib/run-evidence.mjs`.
   */
  maxEvidencePaths: 500,

  /**
   * Bytes of one run evidence record `interlock evidence check` reads: 1 MiB,
   * 2 KiB for each path a record may list. The records come from the branch
   * under review, so one over it is named as unreadable and never loaded; with
   * no bound, a record past git's output buffer failed the whole check and took
   * every honest record with it. Read by `lib/run-evidence.mjs`.
   */
  maxEvidenceRecordBytes: 1_048_576,

  /**
   * Total bytes of the test files a guarded-stage snapshot may read and hash:
   * 256 MiB, about 2.5 times vscode's 101.8 MiB of test files and fixtures, and
   * hashed in about 81 ms in memory. Over it the stage is spoken as not
   * compared and no file is read. Read by `lib/test-gate.mjs`.
   */
  maxWatchedTestBytes: 268435456,

  /**
   * Test file paths the `TESTS CHANGED IN A GUARDED STAGE` banner names before
   * it says how many more changed: the figure `haltFailingTests` gives the
   * red-suite halt row, for the same reason — one line a person reads first.
   * Read by `lib/test-gate.mjs`.
   */
  watchedTestPathsNamed: 5,

  /**
   * Most bytes of the test profile the test gate watch reads, at `run start`
   * and at each check. An agent in the tree can swap the profile for a FIFO,
   * a device or a huge file; over this the file is not read and the watch says
   * so. 1 MiB is the figure `maxManifestBytes` gives a hand-written JSON
   * record. Read by `lib/test-gate.mjs`.
   */
  maxTestProfileBytes: 1_048_576,

  /**
   * Most bytes of the guarded-stage snapshot (`.claude/ship/test-gate.json`)
   * the run writes and reads back. A snapshot at `maxWatchedTestFiles` is near
   * 2.2 MB; 16 MiB holds that many entries with paths of about 800 characters.
   * Over it the stage is spoken as not compared. Read by `lib/test-gate.mjs`.
   */
  maxTestGateSnapshotBytes: 16_777_216,

  /**
   * Milliseconds a session's launch ledger stays readable (guard-ship-relaunch
   * design D5). A ledger whose newest launch is older than this reads as absent,
   * and every ledger write sweeps sibling files past it, so the directory does
   * not grow one file per session forever and no stale session can deny a live
   * one. 24 hours is longer than any run `maxRunSteps` and the drivers' runaway
   * backstop allow, so a live session's launch is never aged out while its run
   * could still be in flight; it is shorter than the host's transcript
   * retention, so the directory never outlives the sessions it names. Ageing out
   * only ever turns a deny into an allow. Read by `lib/launch-ledger.mjs`.
   */
  launchLedgerMaxAgeMs: 24 * 60 * 60 * 1000,

  /**
   * Milliseconds a live ship run may go with no activity the engine reports
   * (a step, a run agent's request or answer, a turn end, a spawn) before the
   * ship meter appends `quiet <n> min` to its status line, spinner and pane
   * (show-quiet-time-and-reset-the-meter-on-clear design D3). Longer than one
   * model request at the deepest effort ordinarily takes to answer, so a lane
   * that is thinking is not called quiet on the strength of one slow request;
   * short enough that a person who looks during a run learns within one wave's
   * time that nothing has moved. A display threshold with no verdict behind it:
   * a wrong value costs an early or a late word, never a halt. Read by
   * `lib/meter-quiet.mjs`, which the hooks module imports.
   */
  meterQuietAfterMs: 5 * 60 * 1000,

  /**
   * Milliseconds between the ship meter's recomputations of the quiet figure: the
   * period of the one interval the hooks module asks the host for while a run is
   * live (design D2, D3). The word is in whole minutes, so this keeps the shown
   * minute at most this stale, at a few hundred dispatches an hour, which is
   * nothing beside the run's own traffic. Read by `lib/meter-quiet.mjs`.
   */
  meterTickMs: 15 * 1000,

  /**
   * The most characters of a halt resume card the `/interlock-handoff` pane
   * renders (show-preflight-and-interrupted-runs-at-session-start design D7).
   * Not a choice: it is the `Markdown` element's own bound on Claude Code
   * 2.1.286, which refuses a longer `text`. A card over it is cut with a line
   * inside the rendered text naming the characters left out and the card's
   * path, so the pane shows a head of the card instead of nothing. Read by
   * `lib/preflight-file.mjs`, which the hooks module imports; restated nowhere
   * in the module.
   */
  handoffPaneChars: 10_000,

  /**
   * The narrowest width, in columns, the wave board and the handoff board draw
   * at (draw-wave-plan-and-handoff-graph-from-the-cli design D8). The fixed
   * cells of a lane row — border, a two-digit batch, a five-character label,
   * model, tier, effort and the longest state word — come to 41 columns, and
   * seven more hold one ordered-after id. Below it a board would cut ids, so
   * the renderer returns one spoken line instead. Read by `lib/draw-plan.mjs`
   * and `lib/draw-run.mjs`.
   */
  waveBoardMinColumns: 48,

  /**
   * The width, in columns, a board is drawn at when neither `--columns` nor a
   * terminal says (design D8). The widest uncut lane row of the real halted
   * run's plan is 89 columns, so a piped board of a real plan keeps its gists.
   * Read by both renderers, for a width they were not given, and by
   * `cli/interlock`, which resolves the width before it draws.
   */
  waveBoardDefaultColumns: 100,

  /**
   * The width, in columns, from which the settle meter's pane draws each agent
   * on one full row (observe-the-settle-run-live design D24): the width at
   * which the engine seats an unasked pane. Below it an agent row folds to its
   * role, served model, elapsed time and reason. Read by `lib/settle-meter.mjs`.
   */
  settlePaneFullColumns: 110,

  /**
   * The narrowest width, in columns, the settle meter's pane draws its cards at
   * (the PR #28 review's M2). A card's border and padding take 4 columns and an
   * agent row's gutter 9, plus 2 for each depth beyond the first. The widest
   * folded agent row of the PR #25 pass, a skeptic's at `59.0s`, needs 74 to
   * keep its reason word inside a card, and two more hold an elapsed time in
   * minutes and seconds. Below it the pane draws flat, as it does below
   * `waveBoardMinColumns`. Read by `lib/settle-meter.mjs`.
   */
  settlePaneCardColumns: 76,

  /**
   * The most characters of one settle-meter row, status-line figure or toast
   * (observe-the-settle-run-live, the review's M10): argv, a path list and a
   * dimension heading reach the pane as written, so a pathological one is cut
   * here, after control characters are made spaces. Read by
   * `lib/settle-meter.mjs`.
   */
  settleTextChars: 500,

  /**
   * The most characters of the wave diagram's `Svg` source the meter pane draws
   * (make-the-run-surfaces-interactive design D13). Not a choice: it is the
   * engine's own bound on an `Svg` `source`, which refuses a longer document. A
   * plan whose document would pass it is not cut, because a cut document is a
   * broken one; the renderer answers a reason and the pane says so in one line.
   * Read by `lib/draw-plan-svg.mjs`, which the hooks module imports; restated
   * nowhere in the module.
   */
  planSvgMaxChars: 131_072,

  /**
   * The most rows the prompt's argument suggestions add ahead of the engine's own
   * (make-the-run-surfaces-interactive design D11, D18): a change name after
   * `/interlock:ship`, a run id after `interlock run-log show`. A stated default
   * with no verdict behind it; a person narrows the list by typing more of the
   * name. Read by `lib/prompt-rows.mjs`, which the hooks module imports; the
   * module calls it without a cap and never spells this one.
   */
  promptSuggestRows: 8,

  /**
   * The most open-change names, and the most recent run ids, the preflight file
   * lists (make-the-run-surfaces-interactive design D16), each list cut with the
   * number left out. Kept apart from `promptSuggestRows` so a typed prefix can
   * still find a name beyond the first rows shown; it matches the figure
   * `resumeCardListRows` already uses. Read by `lib/preflight-file.mjs`.
   */
  preflightListNames: 40,

  /**
   * The most characters of the validation comment `interlock settle validation`
   * prints (post-the-proof-beside-the-findings design D15). Not the platform's
   * ceiling: a comment takes a fraction of it, and 20,000 holds about a hundred
   * confirmed rows beside everything else. Over it, rows are dropped last first,
   * confirmed rows before gap items, each cut block says how many it lost and the
   * last line opens `CUT:`. Read by `lib/settle-validation.mjs`; named in no skill.
   */
  maxValidationCommentChars: 20_000,

  /**
   * The most characters of the comment `interlock review comment` renders for a
   * colleague's pull request (PR #46 review, M10). Under GitHub's 65,536-character
   * comment ceiling, the lower of the two platforms', with room for the platform's
   * own wrapping. Over it, the nits' bodies go first, then the nits' rows, then the
   * leading findings' bodies, last first; the table rows of Important and
   * Pre-existing findings are never cut, and the comment ends on a `CUT:` line
   * saying what went. Read by `lib/review-comment.mjs`; named in no skill.
   */
  maxReviewerCommentChars: 60_000,

  /**
   * The most characters of the reply `interlock settle answer-reply` renders to a review
   * somebody posted on a pull request: the value of `maxReviewerCommentChars`, for the same
   * reason, under GitHub's 65,536-character comment ceiling. Over it, `left` rows go first,
   * then `not sorted` rows, then the others are shortened; `answer-cut` refuses a cut whose
   * shortest reply passes it. Read by `lib/settle-answer.mjs`; named in no skill.
   */
  maxAnswerReplyChars: 60_000,

  /**
   * The most bytes of one file the settle tester uploads with its proof comment. Over it the file
   * is left out and listed with its size. A screenshot and a slide deck stay under it, and GitLab's
   * default attachment limit is the same size. Read by `lib/proof-manifest.mjs`; named in no skill.
   */
  maxProofFileBytes: 10_485_760,

  /**
   * The most images the session is asked to look at in one tester pass. Later images, in path order,
   * are listed as not looked at and are not uploaded. Each look costs the lead's context, and two
   * dozen covers a deck's slides beside their uncorrected renders. Read by `lib/proof-manifest.mjs`;
   * named in no skill.
   */
  maxProofLooks: 24,

  /**
   * The most characters of the proof comment the settle tester posts: the value of
   * `maxReviewerCommentChars`, for the same reason, under GitHub's 65,536-character comment
   * ceiling. Over it the comment loses its least useful parts first and says so in a `CUT:` line.
   * Read by `lib/settle-proof.mjs`; named in no skill.
   */
  maxProofCommentChars: 60_000,

  /**
   * The most images the proof comment embeds. Later images, in path order, are attached as links:
   * a dozen is as far as a reader scrolls before the findings. Read by `lib/settle-proof.mjs`;
   * named in no skill.
   */
  maxProofImages: 12,

  /**
   * The most characters of one transcript the proof comment shows. It is cut at the bound and says
   * so: a test summary fits, and no one log takes the comment. Read by `lib/settle-proof.mjs`;
   * named in no skill.
   */
  maxProofTranscriptChars: 4_000,

  /**
   * How long one step of the settle tester may run, in milliseconds, when neither its profile entry
   * nor the profile's `unit.timeout_ms` gives an allowance. At the end of it the step's processes are
   * ended and the step has failed. Ten minutes is the Bash tool's own maximum. Read by
   * `lib/settle-proof-cli.mjs`; named in no skill.
   */
  proofStepTimeoutMs: 600_000,

  /**
   * The most characters of a step's own output `interlock settle proof-run` prints, from its end; the
   * whole of it stays in a file the verb names. The Bash tool shows a longer output from its
   * beginning alone, which would hide the seal on the last line. Read by
   * `lib/settle-proof-cli.mjs`; named in no skill.
   */
  maxProofStepOutputChars: 12_000,

  /**
   * The most lines the workflow block `interlock agents-md write` puts into a
   * project's instruction file may have, its two marker lines included
   * (offer-a-workflow-block-for-agents-md design §10). Context files grow by small
   * additions and are rarely pruned, so the block is bounded. A longer text is
   * refused with exit 1 and nothing is written. The value is the owner's decision
   * of 2026-12-05 (ledger D11). Read by `lib/instruction-file.mjs`; named in no
   * skill.
   */
  maxWorkflowBlockLines: 16
}

/**
 * Caps the eval suite obeys, published here so nothing restates them in
 * `.github/workflows/evals.yml` — a cost written in workflow YAML and echoed in
 * a skill drifts exactly like a prose cap does. The CI job reads them from
 * `interlock limits` (add-interlock-evals design.md D8), following the same
 * precedent the implementer prompt sets at `workflows/ship.js:194-195`.
 *
 * These are deliberately a separate object from LIMITS rather than more entries
 * in it: LIMITS counts loop iterations, whereas a cost ceiling is a dollar
 * amount. They are held to the same reader invariant all the same — the
 * cap-authority test walks `.github/workflows/` alongside `lib/`, `cli/` and
 * `workflows/`, and a CI reader counts when it names the published field
 * (`evals.<cap>`) rather than the export. There is no exemption: a cap here with
 * no reader fails the same test a cap in LIMITS would.
 *
 * `reportingThreshold` was removed rather than wired, following the
 * `memoryEntriesPerRun` precedent above. It described a score at or above which
 * a case reported as passing, but `lib/evals-triage.mjs` reads no score at all —
 * `classifyCase` branches on each grader's `passed` boolean — so there was no
 * path it could govern without inventing one. Publishing it told a contributor
 * that a scoring rule existed which did not.
 *
 * The two cost ceilings are first guesses to be tuned from the `cost_usd` the
 * first runs actually report (design.md D15), not numbers the specs depend on.
 */
export const EVAL_CAPS = {
  /** US dollars. Ceiling for the per-pull-request smoke subset. */
  smokeCostUsd: 2,

  /** US dollars. Ceiling for the scheduled full-suite run. */
  fullRunCostUsd: 15,

  /**
   * US dollars. Ceiling for the scheduled **outcome** eval — the one that ships
   * a committed fixture through the real loop and grades what is on disk
   * (`evals/ship/run.mjs`), not the transcript-grading case suite above.
   *
   * Its two readers exist on the day it lands, which is the whole reason it may
   * be published at all: `evals/ship/run.mjs` reads it from `interlock limits
   * --json` before it starts a fixture, and `.github/workflows/ship-outcome-
   * eval.yml` reads the same field to bound the job. The number appears nowhere
   * else — not in the workflow YAML, not in the eval's README.
   *
   * Enforced at fixture and arm boundaries only. It stops the runner from
   * STARTING the next arm; it never kills a run in flight, because a
   * half-killed run cannot be graded and would be recorded as a failure it did
   * not earn (design D6). A sweep that reaches it is reported partial.
   *
   * A first guess, to be tuned from the spend the first rows actually report —
   * the same posture as the two ceilings above.
   */
  shipEvalCostUsd: 20,

  /**
   * US dollars. Ceiling for one invocation of the **cost-per-task sweep**
   * (`evals/ship/matrix.mjs`): the committed fixtures crossed with model and
   * effort, each cell run by the control-arm procedure. A different run from the
   * outcome eval, with its own ceiling, so neither can spend the other's budget.
   *
   * Its reader is the sweep, which reads it from `interlock limits --json` before
   * starting each cell. It is run by hand and gates nothing: no workflow reads
   * it, and no pull request starts the sweep. The number appears nowhere else.
   *
   * Enforced between cells only — a cell in flight is never killed, an unpriced
   * cell adds nothing to the total, and a sweep that reaches it is partial.
   *
   * A first guess in the posture of `shipEvalCostUsd`: twice that ceiling, for a
   * grid of control-arm cells rather than a handful of full loops, to be tuned
   * from the dollars the first rows report.
   */
  matrixCostUsd: 40,

  /**
   * Agent runs per case. Passed as `--runs` by the full-suite job (started by
   * hand; it carries no schedule), which overrides each case's own value: those
   * were chosen for the fast per-change subset, and the full arm is the one that
   * can afford repetition. The smoke job's `--runs 1` is that subset's single-run posture,
   * not a restatement of this cap.
   */
  runsPerCase: 3,

  // --- the promotion rule (spec: evals/promotion) --------------------------
  //
  // These three are the whole rule that decides whether an eval case may fail a
  // build. They live here, with readers, for the reason the module header gives:
  // a promotion threshold written in a specification is a sentence a reviewer
  // re-argues once per proposal. `lib/evals-promote.mjs` reads all three by
  // name, and nothing restates them in a skill, a spec, a doc, or the workflow
  // YAML.
  //
  // Landing them WITH readers is deliberate: `runsPerCase` sat here printed and
  // unread, and `reportingThreshold` was removed for the same reason. A fourth
  // unread cap is the one thing this group must not gain.

  /**
   * Consecutive qualifying runs a case must pass across before it may be
   * promoted from advisory to blocking. A run triage classified no-signal or
   * configuration does not qualify, is named, and does not break the chain.
   * Read by `promote()` in `lib/evals-promote.mjs`.
   */
  promotionRuns: 3,

  /**
   * Trials of a case a run must carry to count as evidence for promotion. Below
   * this the run is real but too thin to prove repeatability, and the case is
   * refused naming the run rather than promoted on it.
   * Read by `promote()` in `lib/evals-promote.mjs`.
   */
  promotionTrialsPerRun: 3,

  /**
   * Minimum measured judge/human agreement, as a fraction, for each judged
   * grader of a case being promoted. `interlock evals calibrate` measures;
   * this is the floor it is measured against, applied only here — the
   * calibration report itself issues no verdict.
   *
   * The one non-integer in this group, which is why the positive-integer
   * invariant is over LIMITS rather than over every cap group.
   * Read by `promote()` in `lib/evals-promote.mjs`.
   */
  judgeAgreementFloor: 0.8,

  /**
   * Percent of replay cases marked held out. A case is held out when the first
   * eight hex characters of the SHA-256 of its id, read as an integer, modulo
   * 100, fall under this number (`heldOutOf` in `evals/ship/replay-case.mjs`).
   * The mark depends on the id and this one key alone, so adding or removing a
   * case never moves another case's mark; moving the key moves marks, and the
   * case revision keeps the old rows apart.
   *
   * A stated default, in one key and nowhere else: `interlock limits` prints it
   * and no prose restates it. Read by `heldOutOf`.
   */
  replayHeldOutPercent: 25
}

/**
 * The price table the outcome eval converts measured tokens into dollars with,
 * so `EVAL_CAPS.shipEvalCostUsd` can be a ceiling on money rather than on a
 * token count nobody can compare across models (design D6).
 *
 * A separate export from EVAL_CAPS for the reason EFFORT and LANE_CAPS are: the
 * cap groups hold scalars a code path obeys, and this is a table. It lives here
 * all the same, because a price written in the runner and echoed in a workflow
 * would drift exactly like a prose cap.
 *
 * `id` IS THE LOAD-BEARING FIELD. It travels on every recorded result row, so a
 * later price revision cannot silently reinterpret rows written under the old
 * one. Revising a price therefore means a NEW id, never an edit to a number
 * under the existing one — old rows keep meaning what they meant, and a reader
 * comparing across a revision can see that it happened.
 *
 * The figures are the published list prices for each tier, in US dollars per
 * million tokens, as of the date in the id. They are an input to a ceiling and
 * to a recorded estimate — never to a bill, and never to a gate.
 *
 * A model that is not in the table yields NO cost figure: the runner records the
 * spend as absent with that reason rather than pricing it at zero or guessing a
 * tier from the name. An unpriced run still runs; it just cannot be counted
 * against the ceiling, and the sweep says so.
 *
 * Read by `priceUsage` in `lib/price-usage.mjs`, which the outcome eval, the
 * report and the run close all price with, and by `evals/ship/run.mjs` through
 * `interlock limits --json`; printed by `formatLimits()` below.
 */
export const MODEL_PRICES = {
  // A NEW id, not an edit under `anthropic-list-2026-10`. These are the rates
  // confirmed against the published list in December 2026 — a later list, not a
  // revision of the October one — so rows recorded under any earlier id keep the
  // id, and the meaning, they were written with. Two models are added
  // (`claude-fable-5-2`, `claude-haiku-5-5`) and Sonnet 5.5's read multiplier is
  // corrected from 0.1 to the published 0.05. `claude-opus-5` and
  // `claude-sonnet-5` stay out rather than sitting beside the 5.5 models: a row
  // naming an old model is unpriced under this id, never priced at a guessed rate.
  id: 'anthropic-list-2026-12',
  perMillionTokens: {
    'claude-fable-5-2': { input: 8, output: 40 },
    'claude-opus-5-5': { input: 4, output: 20 },
    'claude-sonnet-5-5': { input: 2, output: 10 },
    'claude-haiku-5-5': { input: 0.1, output: 0.5 },
    'claude-haiku-4-5': { input: 1, output: 5 }
  },
  /**
   * What a cached prefix costs, as multipliers on the model's own `input` rate.
   *
   * `read` is keyed by MODEL, by the same ids as `perMillionTokens`, because the
   * published read multiplier is not one figure: Fable 5.2 reads at 0.025x,
   * Opus 5.5 and Sonnet 5.5 at 0.05x, and Haiku 5.5 and Haiku 4.5 at 0.1x. A model in `perMillionTokens` with no
   * entry here is unpriced — the pricer never falls back to some other model's
   * read multiplier.
   *
   * `write` is keyed by LIFETIME TIER, shared across every model the table
   * prices, and is never flattened: a prefix written for five minutes and one
   * written for an hour are different prices, and a total that added them could
   * not be priced back apart. The keys are the tier names the host's usage
   * envelope reports them under, so a recorded figure and its multiplier are
   * looked up by the same string.
   *
   * Read by `priceUsage` in `lib/price-usage.mjs`, by these names
   * (`cacheMultipliers.read[model]`, `cacheMultipliers.write[tier]`). They live
   * in the table rather than beside it so the two cannot drift — a run priced
   * against one id and multiplied by a differently versioned constant is
   * attributable to nothing.
   */
  cacheMultipliers: {
    read: {
      'claude-fable-5-2': 0.025,
      'claude-opus-5-5': 0.05,
      'claude-sonnet-5-5': 0.05,
      'claude-haiku-5-5': 0.1,
      'claude-haiku-4-5': 0.1
    },
    write: { ephemeral_5m: 1.25, ephemeral_1h: 2 }
  },
  /**
   * The largest request prompt (uncached input + cache reads + cache writes), in
   * tokens, at which a model's listed rates hold. The list prices `claude-haiku-5-5`
   * on two rate cards split at this prompt size, each request on its own card;
   * only the first card's rates are in `perMillionTokens`. A usage whose requests
   * may have passed the limit is therefore unpriced, never priced at a guess.
   * A model with no entry here has one rate card. Read by `priceUsage` in
   * `lib/price-usage.mjs` as `firstRateCardMaxPromptTokens[model]`; every model
   * named here must be one `perMillionTokens` prices.
   */
  firstRateCardMaxPromptTokens: { 'claude-haiku-5-5': 100000 }
}

/**
 * Reasoning-effort defaults for the wave planner and the two adversarial steps.
 *
 * Deliberately a separate object from LIMITS, exactly like EVAL_CAPS/REPORT_CAPS:
 * LIMITS holds positive-integer iteration counts (its invariant test asserts
 * every entry is one, and every entry must be read as `LIMITS.<cap>` by a
 * code path). These are a tier→effort table and two fixed effort strings —
 * neither an integer nor a loop count. Keeping them here still satisfies the one
 * property that matters: the mapping is read from a single source and surfaced
 * by `interlock limits`, never restated in code that can drift.
 *
 * `byTier` maps a lane's hardest tier to a workflow-runtime effort. Every tier
 * carries a level, so a tiered lane runs at the same depth in every session:
 * well-scoped spec-driven work starts at `medium` (tier 3) and steps to `high`
 * for harder tasks (tiers 4 and 5). `null` means "inherit the session default —
 * do not force": no tier holds it by default, a tier set to it inherits by
 * policy, and an untiered lane inherits by fallback. The three verify checks
 * each have their own value, because they do different work: `verify` pins the
 * first inter-wave check, which almost always only runs the suite and reports,
 * so it runs at `medium` on `VERIFY_MODEL`; `verifyRetry` pins each inter-wave
 * fix attempt, on the session model, because a red check is when more effort
 * pays; `verifyFinal` pins the final check, the commit gate that repairs a red
 * suite, on the session model. `skeptic` pins the review skeptics and the
 * remediation fixer, regardless of any lane tier.
 */
export const EFFORT = {
  byTier: { 1: 'low', 2: 'low', 3: 'medium', 4: 'high', 5: 'high' },
  verify: 'medium',
  verifyRetry: 'xhigh',
  verifyFinal: 'high',
  skeptic: 'high'
}

/**
 * The model of the first inter-wave verify check, and of nothing else: an
 * inter-wave fix attempt and the final check carry no model and run on the
 * session's. A separate export from `EFFORT` (which holds effort levels) and
 * from `SPAWN_ROUTING` (the prose-skill roles) for the reason each of those is
 * separate. A host with no mapping for it runs the spawn on its default, and the
 * routing event says so.
 */
export const VERIFY_MODEL = 'sonnet'

/**
 * Model and effort for the subagents the prose skills spawn — the ones
 * `/interlock:spec` and `/interlock:settle` reach — one row per role.
 *
 * A separate export from LIMITS for the reason `EFFORT` is: the LIMITS invariant
 * asserts positive integers and this is a table. Ship's own spawns are not here;
 * `lib/run.mjs` reads `EFFORT` for those.
 *
 * `model` is `haiku`, `sonnet`, `opus` or `null`; `effort` is a level or `null`.
 * `null` means the parameter is omitted and the host's default applies (the
 * session's model, the session's effort), the same meaning `EFFORT.byTier` gives
 * it. `review-skeptic` and `settle-fixer` carry `EFFORT.skeptic` by reference —
 * read at module load, never a second constant — so one change to the skeptic
 * effort moves ship's review step, the review-code skeptics and the settle fixer
 * together. A row's `strict` override applies when the review depth is `strict`
 * (see `REVIEW_DEPTH`): `review-dimension` hands the session's model and effort
 * back to the reviewers, as they ran before this table existed.
 *
 * Read by `lib/routing.mjs`; printed by `interlock limits` and emitted as
 * `routing` by `interlock limits --json`.
 */
export const SPAWN_ROUTING = {
  'explore-investigator': { model: 'sonnet', effort: 'medium' },
  'review-dimension': { model: 'sonnet', effort: 'medium', strict: { model: null, effort: null } },
  'review-skeptic': { model: null, effort: EFFORT.skeptic },
  'settle-fixer': { model: null, effort: EFFORT.skeptic },
  'settle-conformance': { model: 'sonnet', effort: null },
  'artifact-reviewer': { model: null, effort: null }
}

/**
 * The guidance the session suggestion table was read from. Printed by
 * `interlock limits` and carried in every `interlock suggest` answer, so a table
 * read from an older guide is visible.
 */
export const SESSION_ADVICE_BASIS = 'anthropic-model-guide-2026-11'

/**
 * The model and effort a person's own session suits for each skill where the
 * session does the judgment or leads the spawns (session-advice, design D1, D5).
 * It is advice: nothing in the plugin selects a model or sets an effort from it.
 *
 * `model` is `sonnet`, `opus` or `fable`; `effort` a level. `upTo`, when present,
 * is the highest level the row still fits, never below `effort`; a row without
 * one has `effort` as its ceiling. `best`, when present, is the pair that gives
 * the best results. Frozen, rows and nested pairs included.
 *
 * Read by `lib/session-advice.mjs` alone; printed by `interlock limits` and
 * emitted as `sessionAdvice` by `interlock limits --json`.
 */
export const SESSION_ADVICE = Object.freeze({
  explore: Object.freeze({ model: 'opus', effort: 'high', best: Object.freeze({ model: 'fable', effort: 'high' }) }),
  spec: Object.freeze({
    model: 'opus',
    effort: 'high',
    upTo: 'xhigh',
    best: Object.freeze({ model: 'fable', effort: 'high' })
  }),
  'review-artifacts': Object.freeze({
    model: 'opus',
    effort: 'high',
    best: Object.freeze({ model: 'fable', effort: 'high' })
  }),
  bootstrap: Object.freeze({ model: 'opus', effort: 'high', best: Object.freeze({ model: 'fable', effort: 'high' }) }),
  ship: Object.freeze({ model: 'opus', effort: 'medium' }),
  settle: Object.freeze({ model: 'opus', effort: 'medium' }),
  'review-code': Object.freeze({ model: 'opus', effort: 'medium' }),
  'fix-tests': Object.freeze({ model: 'opus', effort: 'medium' })
})

/**
 * What a review pass runs at each depth: which dimensions are always on and how
 * the skeptics are spawned.
 *
 * `dimensions` is the always-on set only. The conditional dimensions keep their
 * own triggers at both depths — `devops` on `needsDevopsReview`, `security` on an
 * auth, input or data surface, `domain` when `interlock domain-context` selects,
 * `blast-radius` when the graph exists — and are not listed here.
 *
 * `skeptics` is `per-review` (two skeptic agents, each judging every blocker and
 * warning) or `per-finding` (two skeptic agents per blocker and warning, each
 * running the check the finding claims). `default` is the depth that applies
 * when no `--strict` is given; the skills never name it.
 *
 * Frozen, rows included. Read by `lib/routing.mjs` and `lib/review-core.mjs`;
 * printed by `interlock limits` and emitted as `reviewDepth` by
 * `interlock limits --json`.
 */
export const REVIEW_DEPTH = Object.freeze({
  default: 'lean',
  lean: Object.freeze({
    dimensions: Object.freeze(['language', 'technical-lead', 'regression']),
    skeptics: 'per-review'
  }),
  strict: Object.freeze({
    dimensions: Object.freeze(['language', 'architecture', 'qa', 'technical-lead', 'regression']),
    skeptics: 'per-finding'
  })
})

/**
 * The change tier table: the intake lane and the review depth a tier would pick.
 * Keyed by tier number. Every depth is a `REVIEW_DEPTH` key other than `default`;
 * `person` is the lane that is not for an agent. Frozen, rows included. Read by
 * `lib/change-tier.mjs` alone; printed by `interlock limits` and emitted as
 * `changeTier` by `interlock limits --json`. A shadow: nothing routes on it.
 */
export const CHANGE_TIER = Object.freeze({
  1: Object.freeze({ lane: 'lean', depth: 'lean' }),
  2: Object.freeze({ lane: 'strict', depth: 'strict' }),
  3: Object.freeze({ lane: 'person', depth: 'strict' })
})

/**
 * The depth a spawn role runs at when a named skill calls for it and no depth
 * is given (brief-and-record-the-artifact-gate design §5, D1, D5). Keyed by role,
 * then by the calling skill. `interlock routing <role> --caller <skill>` resolves
 * the depth as: `--depth` when given, else this table's entry, else
 * `REVIEW_DEPTH.default`. A caller this table names for no role is refused, so a
 * typed caller is never read as the default.
 *
 * Spec's own artifact gate runs the routed independent reader: a gate the
 * session runs on artifacts it just wrote is a reader that wrote them. Keeping
 * this a caller table, not a second default, leaves `REVIEW_DEPTH.default` (and
 * so review-code's depth) where it is, and keeps the depth out of the skills.
 *
 * Frozen, rows included. Read by `lib/routing.mjs` alone; printed by
 * `interlock limits` and emitted as `callerDepth` by `interlock limits --json`.
 */
export const CALLER_DEPTH = Object.freeze({
  'artifact-reviewer': Object.freeze({ spec: 'strict' })
})

/**
 * How long a lane may get, per tier, and which tiers may be packed together.
 *
 * A lane is an ordered task list one agent executes start to finish. Until this
 * table existed the bound was one scalar for every lane in the run, which forced
 * one number to answer two different questions: how much sequential trivia one
 * agent may hold, and how much judgement-heavy work it may hold. Those have
 * different answers, so this is a table.
 *
 * `byTier` is keyed by the lane's HARDEST task tier (`laneTier`). An untiered
 * lane (tier 0) uses the tier-1 entry. Tier 4 keeps the old scalar's 4 —
 * cross-file pattern-following is where a fresh context per task still pays.
 * Tier 5 stays at 8. Chain lanes are bounded by this same table: the cap is the
 * entry for the chain's hardest tier, packed next-fit.
 *
 * `opusMinTier` is the floor at which a multi-task lane (collision, cohesion or
 * chain) dispatches on opus. Below it the lane runs on sonnet. Single-task lanes
 * and solo promotions are not gated by this floor — see `laneModel`. The value
 * sits next to the cohesion ceiling because both answer "how hard must the work
 * be before this dial moves."
 *
 * `cohesionMaxTier` is the ceiling for COHESION: path-disjoint components in one
 * dependency layer whose hardest tier is at or below it may be packed into one
 * lane. Above it a component stays a lane of its own, joined only by a real path
 * collision. Set it to 0 to disable cohesion while keeping the table.
 *
 * A separate export from LIMITS for the same reason `EFFORT` is: the LIMITS
 * invariant asserts every entry is a positive integer, and `byTier` is a table.
 * The cap-authority check covers this group all the same — every entry here must
 * have a reader in `lib/`, `cli/` or `workflows/`.
 *
 * Read by `lib/waves.mjs` (lane construction, cohesion packing) and
 * `lib/plan-fingerprint.mjs`; printed by `interlock limits` and emitted as
 * `laneCaps` by `interlock limits --json`.
 */
export const LANE_CAPS = {
  byTier: { 1: 8, 2: 8, 3: 6, 4: 4, 5: 8 },
  cohesionMaxTier: 3,
  /** Hardest-task tier at or above which a multi-task lane dispatches on opus. */
  opusMinTier: 4
}

/**
 * The envelope inside which a change may be planned as ONE lane — every task,
 * in order, on one opus agent (`--solo`, or the classifier's recommendation).
 *
 * One bound, task count, on purpose. The classifier supplies the shape
 * judgement ("this change is one coherent edit"); this supplies the ceiling.
 * Neither restates the other, which is why the `plan-waves` prompt is forbidden
 * from naming this number: a model that can read the bound can argue with it.
 *
 * A recommendation above the envelope is refused and named. An explicit `--solo`
 * flag may exceed it — a human flag is the one input allowed to, the same way
 * `--max-parallel` may ask for anything under the runtime ceiling — and the plan
 * warns that it did.
 *
 * Read by `lib/waves.mjs` (mode decision) and `lib/plan-fingerprint.mjs`;
 * printed by `interlock limits` and emitted as `solo` by `--json`.
 */
export const SOLO = {
  maxTasks: 20
}

/**
 * The thresholds the merge verdict applies (`interlock merge-confidence`,
 * `lib/merge-confidence.mjs`), published here so no skill, prompt or document
 * restates one as the rule — the reason this module exists.
 *
 * A separate export from LIMITS, like LANE_CAPS and EVAL_CAPS, for two reasons.
 * `ceiling` is a table, not a positive-integer loop count, and the LIMITS
 * invariant holds every entry to that shape. And these are not loop caps: the
 * verdict is the worst band over every signal, and these numbers only decide
 * which band one signal reads, or where inside its band's range a score lands.
 *
 * `ceiling` is the score each band may reach; a band's floor is one above the
 * next-worse band's ceiling, and red's floor is 0. `unobserved` has no row: it
 * takes amber's range, as it takes amber's rank for the verdict, so a fourth
 * number would be one nobody reads. The domain-spec text cap the epic lists is
 * deliberately absent: its reader lands with the `domain` review dimension, and a
 * printed cap with no reader fails the cap-authority sweep.
 *
 * Read by `lib/merge-confidence.mjs`, which cites each key by name in the reason
 * it applies it in; printed by `interlock limits` and emitted as `mergeBands` by
 * `--json`. The cap-authority sweep covers the group, `ceiling` counting as one
 * cap on the terms `LANE_CAPS.byTier` does.
 */
export const MERGE_BANDS = Object.freeze({
  ceiling: Object.freeze({ green: 100, amber: 79, red: 39 }),

  /** Surviving review warnings at or under this read green; one more is amber. */
  maxWarningsForMerge: 2,

  /** Skeptic verdicts a surviving blocker or warning needs before it counts as adjudicated. */
  minVerdictsPerFinding: 2,

  /** Points the project coverage total may fall below the base total and still read green. */
  maxCoverageDeclinePts: 1,

  /** Changed-line coverage, in percent, a change with no baseline must reach to read green. */
  patchCoverageFloorPct: 80,

  /** Changed lines below which coverage is not judged at all; a change of exactly this many is. */
  minChangedLinesForCoverage: 20,

  /**
   * Source lines, added plus deleted, above which the diff shape is amber. Test
   * and prose lines (`lib/diff-reading.mjs`) are not counted; when the classes
   * cannot be established, every changed line is.
   */
  maxChangedLinesForMerge: 400,

  /**
   * Source files above which the diff shape is amber, counted as the line cap
   * is: test and prose files are not counted unless the classes cannot be
   * established, when every changed file is.
   */
  maxChangedFilesForMerge: 20
})

/**
 * Caps for the corpus reader (`interlock report`).
 *
 * Not a policy ceiling like the ones above — nothing halts on it. It bounds how
 * much of an unbounded, ever-growing corpus one invocation opens, so a
 * repository with fifty thousand trajectories still gets a report. Reaching it
 * is stated in the output rather than sampled silently: a truncated scan that
 * looked complete would be worse than no report at all.
 */
export const REPORT_CAPS = {
  /** Trajectory files opened in one `interlock report` invocation. */
  maxRunsScanned: 2000,
  /**
   * Runs listed under `spend.perRun` in `interlock report --json`, newest by
   * recorded start time. The list is the one per-run key that grows with the
   * scan (about 431 bytes a run), and the report skill reads the totals, not
   * every run. Every total, split and the per-run mean still read every scanned
   * run; `spend.perRunOmitted` counts the runs the list left off.
   */
  maxPerRunSpendListed: 50,
  /**
   * Dimension names listed under each `reviewFindings.fromMetrics.dimensions`
   * group, the most raised first. A dimension name is free-form within the lens
   * shape, so the list grows with the corpus; the names left off are summed into
   * `omitted`, so the listed values plus `omitted` still add up to the totals.
   */
  maxDimensionsListed: 20,
  /**
   * Distinct folded halt reasons listed under `leanFirstPass.halts.reasons`,
   * the most frequent first. A halt reason is free text, so the list grows with
   * the corpus; the reasons left off are summed into `halts.omitted`.
   */
  maxHaltReasonsListed: 10,
  /**
   * Commits one `git log` read of the mainline returns for the landing and
   * later-fix figures. Reaching it is stated in the output (`history.truncated`),
   * never sampled silently; a commit absent from a cut read is then not observed.
   */
  maxHistoryCommitsRead: 20000,
  /** Bytes of `git log` output one history read may hold (exec `maxBuffer`). */
  maxHistoryBytesRead: 67108864,
  /**
   * Days after a run's landing in which a `fix` or revert commit on a file the
   * run's commit added counts as a later fix. A landing whose window the
   * mainline tip has not yet passed is not observed.
   */
  laterFixWindowDays: 14,
  /**
   * Runs listed under `landing.perRun` in `interlock report --json`, newest by
   * recorded start time. Every count still reads every run; `perRunOmitted`
   * counts the runs the list left off.
   */
  maxPerRunLandingListed: 50,
  /**
   * Bytes of `.claude/learning/intake.jsonl` one report reads, taken from the
   * end of the file, where the newest rows are. Four points append to the
   * record and nothing trims it. A row is about 600 bytes, so the bound holds
   * about seven rows for each trajectory `maxRunsScanned` lets the same report
   * open. A longer file is said in the coverage block (`capped`, `bytesNotRead`),
   * and the rows not read are in no figure.
   */
  maxIntakeBytesRead: 8388608
}

/**
 * Clamp a requested parallelism to something both Interlock and the runtime
 * will honour. A caller asking for 40 gets the runtime ceiling, not an error:
 * over-asking is a preference, not a mistake worth failing a run over.
 * @param {number} [requested]
 * @returns {{value: number, clamped: boolean, reason: string|null}}
 */
export function clampParallel(requested) {
  if (!Number.isInteger(requested) || requested <= 0) {
    return { value: LIMITS.maxParallel, clamped: false, reason: null }
  }
  if (requested > RUNTIME.maxConcurrentAgents) {
    return {
      value: RUNTIME.maxConcurrentAgents,
      clamped: true,
      reason: `workflow runtime allows at most ${RUNTIME.maxConcurrentAgents} concurrent agents`
    }
  }
  return { value: requested, clamped: false, reason: null }
}

/**
 * Human-readable dump, so a skill can show the caps without hardcoding them.
 *
 * `runtimeObserved` is the concurrency this machine's runtime will honour as far
 * as the caller could observe it (`runtimeSlotsOf` in `lib/host/claude-env.mjs`):
 * an override from the environment, or the vendor default beside the CPU count
 * that may reduce it. Printed beside the vendor fact, never in place of it, and
 * read by the caller — this module still reads no environment.
 *
 * @param {{runtimeObserved?: {observed: number|null, source: string, cpuCount: number|null, invalid?: string}}} [opts]
 */
export function formatLimits({ runtimeObserved } = {}) {
  const rows = [
    ['max parallel agents per batch', LIMITS.maxParallel],
    ['inter-wave fix attempts (per wave)', LIMITS.interWaveFixAttempts],
    ['replans (per run)', LIMITS.replansPerRun],
    ['remediation rounds', LIMITS.remediationRounds],
    ['root-cause iterations (per run)', LIMITS.rootCauseIterations],
    ['task failures tolerated', LIMITS.taskFailureHalt],
    ['run steps (per run)', LIMITS.maxRunSteps],
    ['inter-wave verify budget (floor)', `${LIMITS.interWaveVerifyBudgetMs / 1000}s`],
    ['inter-wave verifications (per run)', LIMITS.interWaveVerifications],
    ['verify spill threshold (bytes)', LIMITS.verifySpillBytes],
    ['verify preview budget (chars)', LIMITS.verifyPreviewChars],
    ['wave handoff budget (chars, per task)', LIMITS.maxHandoffChars],
    ['skeptic spawns (per skeptics step)', LIMITS.maxSkepticSpawns],
    ['review policy scan cap (bytes)', LIMITS.maxReviewPolicyBytes],
    ['domain spec text budget (chars)', LIMITS.maxDomainSpecChars],
    ['note match rows (max)', LIMITS.maxNoteMatchRows],
    ['artifact brief: lenses (max)', LIMITS.maxArtifactLenses],
    ['artifact brief: REVIEW.md checks quoted (max)', LIMITS.maxArtifactChecks],
    ['artifact re-gate: rework bound (% of the change)', LIMITS.maxRegateReworkPercent],
    ['artifact re-gate: changed-since budget (chars)', LIMITS.maxRegateDiffChars],
    ['artifact re-gate: snapshot read cap (bytes)', LIMITS.maxArtifactSnapshotBytes],
    ['review context quote cap (bytes)', LIMITS.maxReviewContextBytes],
    ['depends record read cap (bytes)', LIMITS.maxDependsRecordBytes],
    ['depends spec read cap (bytes)', LIMITS.maxDependsSpecBytes],
    ['dependency manifest read cap (bytes)', LIMITS.maxManifestBytes],
    ['dependency manifests read (max, per diff)', LIMITS.maxManifestsRead],
    ['dependency names judged (max, per manifest)', LIMITS.maxDependencyNamesJudged],
    ['test diff read cap (bytes)', LIMITS.maxTestPatchBytes],
    ['removed test lines listed (max, per diff)', LIMITS.maxRemovedTestLinesListed],
    ['removed test line width (chars)', LIMITS.removedTestLineChars],
    ['review-policy suggest: distinct changes for T1/T3', LIMITS.minSuggestChanges],
    ['review-policy suggest: gates before a check is stale', LIMITS.staleCheckGates],
    ['review proof re-runs (per pass)', LIMITS.maxProofReruns],
    ['change width: max capabilities (delta specs)', LIMITS.maxChangeCapabilities],
    ['change width: max tasks', LIMITS.maxChangeTasks],
    ['headless gate fix rounds', LIMITS.headlessGateFixRounds],
    ['spec batch: changes per run (max)', LIMITS.maxBatchChanges],
    ['spec batch: plan read cap (bytes)', LIMITS.maxBatchPlanBytes],
    ['spec batch: issue body kept (chars)', LIMITS.maxIssueBodyChars],
    ['spec batch: issue file read cap (bytes)', LIMITS.maxIssueFileBytes],
    ['resume card list rows (per list)', LIMITS.resumeCardListRows],
    ['halt failing: row tests (max)', LIMITS.haltFailingTests],
    ['halt failing: row name chars (max)', LIMITS.haltFailingNameChars],
    ['choices named at the close (max)', LIMITS.closeChoiceRows],
    ['choice cell chars at the close (max)', LIMITS.closeChoiceCellChars],
    ['checkpoint reading section chars (max)', LIMITS.checkpointReadChars],
    ['checkpoint reading item chars kept (least)', LIMITS.checkpointReadItemChars],
    ['checkpoint reading rows (max, per list)', LIMITS.checkpointReadRows],
    ['push message chars (max)', LIMITS.pushMessageChars],
    ['commit refusal reason chars (max)', LIMITS.commitReasonChars],
    ['signing probe time (max, per git call)', `${LIMITS.signingProbeTimeoutMs / 1000}s`],
    ['carried failing names (max)', LIMITS.carriedFailingNames],
    ['red proof files (max, per run)', LIMITS.maxRedProofFiles],
    ['second look files (max, per run)', LIMITS.maxSecondLookFiles],
    ['second look time at worst (max, per run)', `${LIMITS.maxSecondLookMs / 1000}s`],
    ['test repair files (max, per round)', LIMITS.maxTestRepairFiles],
    ['test repair removed lines listed (max, per file)', LIMITS.testRepairLinesListed],
    ['run evidence paths (max, per record)', LIMITS.maxEvidencePaths],
    ['run evidence bytes read (max, per record)', LIMITS.maxEvidenceRecordBytes],
    ['watched test files (max, per guarded stage)', LIMITS.maxWatchedTestFiles],
    ['watched test bytes (max, per guarded stage)', LIMITS.maxWatchedTestBytes],
    ['watched test paths named (max)', LIMITS.watchedTestPathsNamed],
    ['test profile read cap (bytes, test gate)', LIMITS.maxTestProfileBytes],
    ['test gate snapshot read cap (bytes)', LIMITS.maxTestGateSnapshotBytes],
    ['launch ledger max age (ms)', LIMITS.launchLedgerMaxAgeMs],
    ['meter quiet after (ms)', LIMITS.meterQuietAfterMs],
    ['meter tick (ms)', LIMITS.meterTickMs],
    ['handoff pane chars', LIMITS.handoffPaneChars],
    ['wave board min width (columns)', LIMITS.waveBoardMinColumns],
    ['wave board default width (columns)', LIMITS.waveBoardDefaultColumns],
    ['settle pane full width (columns)', LIMITS.settlePaneFullColumns],
    ['settle pane card width (columns)', LIMITS.settlePaneCardColumns],
    ['settle row chars', LIMITS.settleTextChars],
    ['plan diagram svg chars', LIMITS.planSvgMaxChars],
    ['prompt suggestion rows', LIMITS.promptSuggestRows],
    ['preflight list names (per list)', LIMITS.preflightListNames],
    ['validation comment (max chars)', LIMITS.maxValidationCommentChars],
    ['pull request review comment (max chars)', LIMITS.maxReviewerCommentChars],
    ['answer reply (max chars)', LIMITS.maxAnswerReplyChars],
    ['proof upload: max bytes per file', LIMITS.maxProofFileBytes],
    ['proof images looked at (max)', LIMITS.maxProofLooks],
    ['proof comment (max chars)', LIMITS.maxProofCommentChars],
    ['proof comment: embedded images (max)', LIMITS.maxProofImages],
    ['proof comment: transcript chars (max each)', LIMITS.maxProofTranscriptChars],
    ['proof step: default allowance (ms)', LIMITS.proofStepTimeoutMs],
    ['proof step: output printed (max chars)', LIMITS.maxProofStepOutputChars],
    ['workflow block: max lines (markers included)', LIMITS.maxWorkflowBlockLines]
  ]
  const evalRows = [
    ['eval smoke cost ceiling (per PR)', `$${EVAL_CAPS.smokeCostUsd}`],
    ['eval full-run cost ceiling (scheduled)', `$${EVAL_CAPS.fullRunCostUsd}`],
    ['eval outcome-run cost ceiling (scheduled)', `$${EVAL_CAPS.shipEvalCostUsd}`],
    ['eval cost-per-task sweep ceiling (by hand)', `$${EVAL_CAPS.matrixCostUsd}`],
    ['eval runs per case', EVAL_CAPS.runsPerCase],
    ['eval promotion: consecutive qualifying runs', EVAL_CAPS.promotionRuns],
    ['eval promotion: trials per qualifying run', EVAL_CAPS.promotionTrialsPerRun],
    ['eval promotion: judge agreement floor', `${Math.round(EVAL_CAPS.judgeAgreementFloor * 100)}%`],
    ['eval replay cases held out (percent of ids)', `${EVAL_CAPS.replayHeldOutPercent}%`]
  ]
  // The price table prints beside the ceiling it serves: an operator reading a
  // dollar cap needs to see which prices turned tokens into those dollars, and
  // the id is what a recorded row is keyed against.
  const priceRows = [
    ['price table id', MODEL_PRICES.id],
    ...Object.keys(MODEL_PRICES.perMillionTokens)
      .sort()
      .map(model => [
        `price: ${model} ($/Mtok)`,
        `in ${MODEL_PRICES.perMillionTokens[model].input}, out ${MODEL_PRICES.perMillionTokens[model].output}`
      ]),
    // The cache multipliers print beside the base rates for the same reason the
    // base rates print beside the ceiling: they are part of what turns a token
    // count into a dollar figure, and a multiplier nobody can see is a price
    // written in prose. One read row per model, because the read multiplier is
    // not one figure; one write row per lifetime tier, because they are never
    // summed. A priced model with no read multiplier prints as `unpriced`, which
    // is what the pricer makes of it.
    ...Object.keys(MODEL_PRICES.perMillionTokens)
      .sort()
      .map(model => [
        `cache read multiplier: ${model} (x input)`,
        typeof MODEL_PRICES.cacheMultipliers.read[model] === 'number'
          ? MODEL_PRICES.cacheMultipliers.read[model]
          : 'unpriced'
      ]),
    ...Object.keys(MODEL_PRICES.cacheMultipliers.write)
      .sort()
      .map(tier => [`cache write multiplier: ${tier} (x input)`, MODEL_PRICES.cacheMultipliers.write[tier]]),
    // The first rate card limit prints last for the same reason: a model priced
    // only up to a prompt size has a figure nobody can see unless it is printed.
    ...Object.keys(MODEL_PRICES.firstRateCardMaxPromptTokens)
      .sort()
      .map(model => [`first rate card limit: ${model} (prompt tokens)`, MODEL_PRICES.firstRateCardMaxPromptTokens[model]])
  ]
  const reportRows = [
    ['report trajectory scan cap', REPORT_CAPS.maxRunsScanned],
    ['report per-run spend list cap', REPORT_CAPS.maxPerRunSpendListed],
    ['report dimension names listed (max)', REPORT_CAPS.maxDimensionsListed],
    ['report halt reasons listed (max)', REPORT_CAPS.maxHaltReasonsListed],
    ['report history commits read (max)', REPORT_CAPS.maxHistoryCommitsRead],
    ['report history bytes read (max)', REPORT_CAPS.maxHistoryBytesRead],
    ['report later-fix window (days)', REPORT_CAPS.laterFixWindowDays],
    ['report per-run landing list cap', REPORT_CAPS.maxPerRunLandingListed],
    ['report intake bytes read (max)', REPORT_CAPS.maxIntakeBytesRead]
  ]
  // One row per ceiling, then one per threshold. `unobserved` prints beside
  // amber because it takes amber's range; it has no number of its own.
  const mergeRows = [
    ['merge band ceiling: green', MERGE_BANDS.ceiling.green],
    ['merge band ceiling: amber (also unobserved)', MERGE_BANDS.ceiling.amber],
    ['merge band ceiling: red', MERGE_BANDS.ceiling.red],
    ['merge: max surviving warnings', MERGE_BANDS.maxWarningsForMerge],
    ['merge: min skeptic verdicts per finding', MERGE_BANDS.minVerdictsPerFinding],
    ['merge: max coverage decline (points)', MERGE_BANDS.maxCoverageDeclinePts],
    ['merge: patch coverage floor (%, no baseline)', MERGE_BANDS.patchCoverageFloorPct],
    ['merge: min changed lines to judge coverage', MERGE_BANDS.minChangedLinesForCoverage],
    ['merge: max changed lines', MERGE_BANDS.maxChangedLinesForMerge],
    ['merge: max changed files', MERGE_BANDS.maxChangedFilesForMerge]
  ]
  // One row per tier, rather than a rendered object: an operator reading this
  // wants to know what bounds the lane in front of them, and a tier is how they
  // find it. The cohesion ceiling and the solo envelope print beside them because
  // all three answer one question — how many tasks may one agent be handed.
  const laneRows = [
    ['lane cap: tier 1 lane (also untiered)', LANE_CAPS.byTier[1]],
    ['lane cap: tier 2 lane', LANE_CAPS.byTier[2]],
    ['lane cap: tier 3 lane', LANE_CAPS.byTier[3]],
    ['lane cap: tier 4 lane', LANE_CAPS.byTier[4]],
    ['lane cap: tier 5 lane', LANE_CAPS.byTier[5]],
    ['cohesion tier ceiling (packs at or below)', LANE_CAPS.cohesionMaxTier],
    ['multi-task opus floor (hardest tier at or above)', LANE_CAPS.opusMinTier],
    ['solo envelope (max tasks in one lane)', SOLO.maxTasks]
  ]
  // `null` in the tier table means inherit the session default; print it as
  // "inherit" so an operator reads the policy, not an empty cell.
  const inherit = v => (v === null || v === undefined ? 'inherit (session default)' : v)
  const effortRows = [
    ['effort: tier 1 lane', inherit(EFFORT.byTier[1])],
    ['effort: tier 2 lane', inherit(EFFORT.byTier[2])],
    ['effort: tier 3 lane', inherit(EFFORT.byTier[3])],
    ['effort: tier 4 lane', inherit(EFFORT.byTier[4])],
    ['effort: tier 5 lane', inherit(EFFORT.byTier[5])],
    ['model: verify step (first inter-wave check only)', VERIFY_MODEL],
    ['effort: verify step (first inter-wave check)', EFFORT.verify],
    ['effort: verify retry (inter-wave fix attempt)', EFFORT.verifyRetry],
    ['effort: verify step (final check)', EFFORT.verifyFinal],
    ['effort: review skeptic step', EFFORT.skeptic]
  ]
  const routeCell = r => `model ${inherit(r.model)} · effort ${inherit(r.effort)}`
  const routingRows = [
    ...Object.entries(SPAWN_ROUTING).map(([role, row]) => [`routing: ${role}`, routeCell(row)]),
    ...Object.entries(SPAWN_ROUTING)
      .filter(([, row]) => row.strict)
      .map(([role, row]) => [`routing: ${role} (strict)`, routeCell(row.strict)]),
    ['review depth: default', REVIEW_DEPTH.default],
    ...Object.entries(CHANGE_TIER).map(([tier, row]) => [`change tier ${tier}`, `lane ${row.lane} · depth ${row.depth}`]),
    ...['lean', 'strict'].flatMap(d => [
      [`review depth: ${d} dimensions`, REVIEW_DEPTH[d].dimensions.join(', ')],
      [`review depth: ${d} skeptics`, REVIEW_DEPTH[d].skeptics]
    ]),
    // One row per caller depth: the role, the calling skill, the depth it runs at.
    ...Object.entries(CALLER_DEPTH).flatMap(([role, callers]) =>
      Object.entries(callers).map(([caller, depth]) => [`caller depth: ${role} (caller ${caller})`, depth])
    )
  ]
  // One row per advised skill, in the words `interlock suggest` prints after the
  // skill's name, then the guidance the table was read from.
  const sessionCell = r =>
    `model ${r.model} · effort ${r.effort}` +
    (r.upTo ? `, up to ${r.upTo}` : '') +
    (r.best ? ` · best results: model ${r.best.model} · effort ${r.best.effort}` : '')
  const sessionRows = [
    ...Object.entries(SESSION_ADVICE).map(([skill, row]) => [`session: ${skill}`, sessionCell(row)]),
    ['session suggestion basis', SESSION_ADVICE_BASIS]
  ]
  const width = Math.max(
    ...[
      ...rows,
      ...laneRows,
      ...mergeRows,
      ...evalRows,
      ...priceRows,
      ...reportRows,
      ...effortRows,
      ...routingRows,
      ...sessionRows
    ].map(
      ([label]) => label.length
    )
  )
  const fmt = ([label, value]) => `  ${String(label).padEnd(width)}  ${value}`
  return (
    rows.map(fmt).join('\n') +
    '\n\n' +
    laneRows.map(fmt).join('\n') +
    '\n\n' +
    mergeRows.map(fmt).join('\n') +
    '\n\n' +
    evalRows.map(fmt).join('\n') +
    '\n\n' +
    priceRows.map(fmt).join('\n') +
    '\n\n' +
    reportRows.map(fmt).join('\n') +
    '\n\n' +
    effortRows.map(fmt).join('\n') +
    '\n\n' +
    routingRows.map(fmt).join('\n') +
    '\n\n' +
    sessionRows.map(fmt).join('\n') +
    `\n\nruntime ceilings: ${RUNTIME.maxConcurrentAgents} concurrent, ` +
    `${RUNTIME.maxAgentsPerRun} agents per run${observedSlots(runtimeObserved)}\n`
  )
}

/** The observed clause of the runtime-ceilings line, or '' when nothing was observed. */
function observedSlots(observed) {
  if (!observed || typeof observed !== 'object') return ''
  if (observed.source === 'env' && Number.isInteger(observed.observed)) {
    return ` — observed on this machine: CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS=${observed.observed}`
  }
  const machine = Number.isInteger(observed.cpuCount) ? `this ${observed.cpuCount}-CPU machine` : 'this machine'
  const ignored =
    typeof observed.invalid === 'string'
      ? `CLAUDE_CODE_WORKFLOW_MAX_CONCURRENT_AGENTS=${observed.invalid} is not a valid count and is ignored; `
      : ''
  return ` — observed on this machine: ${ignored}vendor default, possibly reduced on ${machine}`
}
