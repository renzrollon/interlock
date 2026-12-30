# Epic: a lean `npm test` under 30 seconds, with the full suite in CI and on request

Written 2026-12-31. The owner asked whether the test run can be cut to within 30 seconds, lean only, with most of today's suite moved to optional runs or to CI before merging, because the suite costs too much CPU and fan noise.

Where each claim comes from:

| Mark | Source |
|---|---|
| `file:line` | this repository at `e81a29a`, read on 2026-12-31 |
| **Measured** | run in this session on the owner's machine: 18 cores (6 + 12), Node 26.12.1, inside the sandbox, outside any ship or settle run |
| **Earlier** | an earlier session's analysis and its per-file table, taken from the logs of one 391 s full run. Not re-run here |
| **Not run** | nothing here ran it |

> **Built 2026-12-31 as one change, `openspec/changes/run-a-lean-suite-by-default/`, and the owner changed one decision.** The full suite does not run on a push to a pull request. It runs on a push to `main`, which a release waits for, and on a branch when a person starts the CI workflow by hand. Where this brief says CI runs the full suite on every pull request (sections 1, 4.5, 4.8 and 6, C1 criterion 8, D8), the change's design is what holds. D9 (two changes) became one. The full suite with the guard around it took 465.7 s at 10 files at a time, so the "about half" of P5 was not seen.

---

## 1. The answer

**Yes.** A fixed lean tier of 177 of the 221 test files runs in 15 to 17 seconds.

| | Today's `npm test` | Lean tier |
|---|---|---|
| Files | 221, and 75 of them a second time | 177 |
| Tests | about 9,000 (**Earlier**) | 5,800: 5,799 pass, 1 skipped, 0 fail (**Measured**) |
| Wall time | 6.5 to 11 minutes (**Earlier**) | 16.8 s and 14.8 s at 6 files at a time; 10.7 s at Node's default of 17 (**Measured**) |
| Cores kept busy | all 18 | 6 |
| CPU-seconds | not measured | 88 to 98 at 6 files at a time; 114 at 17 |

Build it as two changes:

1. **C1 `run-a-lean-suite-by-default`.** `npm test` becomes the lean tier. `npm run test:full` runs every file, and CI runs that. This change alone delivers the 30 seconds.
2. **C2 `guard-root-isolation-around-one-run`.** The isolation guard stops running most of the suite a second time. It checks around the one run instead. This cuts the full suite and CI, and drops no check.

**The product does not change.** Ship and settle take the unit command from `.claude/testing/profile.json`, which says `npm test` (`lib/verify.mjs:320-337`, `skills/settle/SKILL.md:355-361,462-463`). The instruction that makes agents run the suite also says `npm test` (`.claude/CLAUDE.md:40`). When `npm test` means lean, all of them go lean.

**What you give up.** The 44 files left out hold 93% of the suite's test time (**Earlier**), and they are the tests of the loop itself: `run`, `headless-run`, `cli`, `workflows`, `doctor`, `hooks`, the settle CLI and `merge-confidence` (Appendix A). A break there shows up in CI after the push, not before the commit.

| What still catches it | Evidence |
|---|---|
| CI runs the full suite on every pull request, and `test (18)`, `test (20)` and `test (22)` are required checks | `.github/workflows/ci.yml:14-26`; `test/spine/github-workflows.test.mjs:394` |
| Settle already reads the required checks into the merge verdict | `skills/settle/SKILL.md:584-590`; `lib/merge-confidence.mjs:722` |
| A release waits for CI to pass on the tagged commit | `.github/workflows/release.yml:35-70` |

One path has no check before the fact: a direct push to `main`. CI then runs the full suite after the push (D8).

---

## 2. What was measured

Every run was green and left `git status` unchanged.

| # | Run | Result |
|---|---|---|
| M1 | 206 files, each alone as its own `node --test <file>`, 6 at a time. The 14 heaviest files and the guard were left out | 89.1 s wall, 396.5 CPU-seconds. 7,160 tests, 0 fail, 4 skipped |
| M2 | The 177 files that took 5 s or less in M1, as one `node --test --test-concurrency=6` | 16.8 s wall, 98.0 CPU-seconds. 5,800 tests, 0 fail |
| M3 | The same 177 files at `--test-concurrency=17` (Node's default here) | 10.7 s wall, 114.1 CPU-seconds |
| M4 | M2 again, with the four `.claude` corpora of this working tree listed before and after (path, size, modified time) | 14.8 s wall, 88.3 CPU-seconds. 3,108 corpus files before and after, no difference |

Where the line can go (**Measured**, M1; the CPU figures include one extra Node start per file):

| Files that run alone in | Files | Tests | Summed CPU-seconds |
|---|---|---|---|
| 1 s or less | 144 | 4,795 | 35 |
| 2 s or less | 157 | 5,293 | 54 |
| 3 s or less | 168 | 5,600 | 83 |
| **5 s or less** | **177** | **5,800** | **116** |
| 8 s or less | 189 | 6,086 | 183 |
| all 206 timed | 206 | 7,160 | 397 |

The 5 s line leaves about 13 s of room under the 30 s budget at 6 files at a time. The 8 s line would cost about 183 CPU-seconds, which is about 30 s at 6 files at a time, with no room to grow (estimated from the table, **Not run**).

Two other facts from the file survey (static, read from the source):

| Fact | Count |
|---|---|
| Test files that start no process, in the file or in the test helpers it imports | 110 of 221 |
| Lean files that still run the real `interlock` binary | 47 of 177 |

---

## 3. Why today's suite is heavy

| Cause | Evidence |
|---|---|
| `npm test` is one `node --test` over every file | `package.json` (`scripts.test`) |
| The isolation guard starts a second `node --test` over every file that reaches the binary: 75 files, about 84% of the test time. It took 368 s of a 391 s run | `test/spine/root-isolation.test.mjs:84-96,122`; **Earlier** |
| Both runs spread files over all cores, and many tests start more processes | **Earlier** |
| Ship runs the suite at inter-wave checks, on fix attempts and at the final check. Settle runs it in each fix round and at the end | `lib/verify.mjs:75-78`; `lib/limits.mjs:47`; `skills/settle/SKILL.md:355-361,462-463`; `lib/prompts/settle-remediate.mjs:132` |
| Agents run it because the project file says "Run `npm test` before reporting any task complete". 5 of 18 lane agents that edited code ran it in 14 days | `.claude/CLAUDE.md:40`; **Earlier** |

The heavy suite also weakens the loop it is meant to guard:

| Effect | Evidence |
|---|---|
| The inter-wave verify budget is 60 s, because the profile states no `unit.timeout_ms`. One run of a 6-minute suite spends it, so the unit step of every later inter-wave check is skipped as `verify-budget-exceeded`. A 17 s lean run fits all three checkpoints a run is allowed | `lib/limits.mjs:98,120`; `lib/verify.mjs:214-224,321-322`; `lib/run.mjs:1492` |
| The suite outlasts the shell tool's 2-minute default timeout, and an 11-minute run outlasts its 10-minute maximum. The profile states no allowance, so the verify briefing names none | `lib/prompts/verify.mjs:91-99`; the tool limits are the host's |
| The 6 to 8 minute window is when another session's write into `.claude/` turns the guard red by accident | **Earlier** (seen 2026-12-02 and 2026-12-19) |

---

## 4. Design

### 4.1 Two tiers, one runner

| Command | Runs | Used by |
|---|---|---|
| `npm test` | the lean tier | ship, settle, lane agents, people |
| `npm run test:full` | every test file | CI; a person who asks for it |
| `node --test <path>` | one file, as today | the red proof; a full-only file someone touched |

Both scripts call one runner, `scripts/test.mjs <lean|full>`. It is repository tooling: `scripts/` is not in the package's `files`, so nothing ships.

| Step | What the runner does |
|---|---|
| 1 | Collects every `*.test.mjs` under `test/`, sorted, as `find` does today |
| 2 | For `lean`, drops the full-only list (4.2) |
| 3 | Refuses an empty list with a non-zero exit, and never starts `node --test` without a file. A `node --test` given no file runs everything it finds, fixtures included |
| 4 | Starts one `node --test` with the list, its output passed through. Lean adds `--test-concurrency=6`. `--jobs <n>` sets another number for either tier |
| 5 | Prints the closing lines (4.4) and exits with the code `node --test` gave |

`--test-concurrency` exists from Node 18.19.0, 20.10.0 and 21.0.0 (Node's CLI documentation). `package.json` allows any Node 18, so on an older one the runner leaves the flag out and says `TEST JOBS NOT CAPPED`.

### 4.2 Which files are lean: a list of the full-only ones

`scripts/test-tiers.mjs` exports `FULL_ONLY`, a list of paths. Every other test file is lean, so a new test file is lean until someone lists it. That default matters: the tests a ship run adds must run at its own gate.

The rule for the list: **a file that takes more than 5 seconds alone is full-only.** The first list is Appendix A.

A rule read from the source was the alternative, and the numbers reject it. "Starts no process" keeps 110 files. The list keeps 177, and 47 of them run the real binary (`cli-arguments`, `cli-inventory`, `limits`, `settle-validation`, `retired-names`, among others), which is the cheap proof that the CLI still starts.

Lean keeps the pins the project relies on most: `test/skills.test.mjs`, `test/retired-names.test.mjs`, `test/spine/mod-pins.test.mjs`, `test/spine/package.test.mjs`, `test/spine/verify.test.mjs`, `test/spine/waves.test.mjs`, `test/spine/test-gate.test.mjs` and `test/spine/prompts.test.mjs` are all in it (**Measured**, M2).

### 4.3 Keeping lean under the budget

| Rule | Why |
|---|---|
| The budget (30 s), the job count (6) and the per-file line (5 s) are constants in the runner, not prose | A number in prose gets argued with; `.claude/CLAUDE.md` ("Thresholds live in the CLI") |
| A lean run over the budget prints `LEAN OVER BUDGET: <seconds> of 30` and the exit code stays the tests' own | A busy machine must not turn a green run red |
| `node scripts/test.mjs times` runs each file alone and prints its wall time, slowest first | It is how M1 was made, and how the list gets cut again |

### 4.4 What a lean run says it did not run

Degradation is spoken. Every run ends with its tier, and a lean run names what the change in front of it would have needed:

```
TEST TIER: lean. 177 of 221 files ran. 44 full-only files did not: npm run test:full, or CI on the pull request.
FULL-ONLY TESTS FOR CHANGED FILES, NOT RUN: test/spine/run.test.mjs (lib/run.mjs changed). Run: node --test test/spine/run.test.mjs
```

| Detail | Choice |
|---|---|
| Changed files | uncommitted paths, plus paths in commits ahead of `origin/main` |
| A full-only test file is named when | it changed, or a source file of the same name changed (`lib/run.mjs` and `test/spine/run.test.mjs`) |
| Three that do not match by name | `cli/` names `test/spine/cli.test.mjs`; `hooks/` names `test/hooks.test.mjs`; `workflows/` names `test/workflows.test.mjs` |
| Git cannot answer | `CHANGED-FILE CHECK NOT RUN: <reason>`, and the run goes on |
| Does lean run the named file? | No. It names it (D5) |

### 4.5 CI

| Change | Where |
|---|---|
| The two `run: npm test` lines become `run: npm run test:full` | `.github/workflows/ci.yml:26,55` |
| Job and matrix names stay, so the required checks keep reporting | `test/spine/github-workflows.test.mjs:394-422` |
| One new step in the `test` job, before the full run: `npm test`. It proves on every Node version that lean is green alone, and it fails in seconds | `.github/workflows/ci.yml:14-26` |

Pins that read today's command and must move with it:

| Pin | Today |
|---|---|
| `test/spine/github-workflows.test.mjs:228` | finds `npm test` in the release npm leg |
| `test/spine/mod-pins.test.mjs:1419-1423` | reads `-name '*.test.mjs'` out of `scripts.test`, to hold that `npm test` never collects the `.test.ts` files |
| `test/spine/openspec-cli.test.mjs:651` | holds that `scripts.test` does not name `openspec-contract`; it keeps passing |

### 4.6 The isolation guard, around one run (C2)

Today the guard is a test that lists the corpora, runs 75 files again and lists the corpora again (`test/spine/root-isolation.test.mjs:120-145`). The runner of 4.1 already wraps the one run, so it can do the same two listings around it.

| | Today | With C2 |
|---|---|---|
| Runs of the suite | 1, plus 75 files again | 1 |
| Files the guard covers | 75, chosen by a pattern on the source | every file that ran |
| Tiers it covers | the full suite only | lean and full |
| What it compares | path, size and modified time of every file under `.claude/ship`, `.claude/metrics`, `.claude/handoff` and `.claude/learning`, in this working tree and, from a linked worktree, in the main one | the same |
| A difference | the guard test fails | the runner prints `ROOT ISOLATION:` with the files and exits 1, also when every test passed |
| `test/spine/root-isolation.test.mjs` | starts the second run | tests the guard against a temp tree, starts no second run, and is lean |

`node --test <path>` on one file stays unguarded, as it is today.

### 4.7 The profile and the prose

| File | Change |
|---|---|
| `.claude/testing/profile.json` | `unit.command` stays `npm test`. The `notes` are rewritten: what lean is, where the list lives, that CI runs `test:full`. The line "530 tests" is stale and goes |
| `.claude/CLAUDE.md:9,40,47` | Name both commands. Line 40 becomes: run `npm test` (the lean tier) before reporting a task complete and paste its closing lines; run `npm run test:full` only when the owner asks or before a direct push to `main`; run a full-only file the closing lines name with `node --test <path>` |
| `CONTRIBUTING.md:7,14`, `README.md:373`, `.github/pull_request_template.md:18` | Say that `npm test` is the lean tier and that CI runs the full suite |
| `.claude/graph/REVIEW_CONTEXT.md` | Not tracked. Rebuild it with `/review-context` after C1 |

`unit.command` keeps its text for three reasons. The allow rule `Bash(npm test:*)` still covers it (`.claude/settings.json:8`). `interlock doctor` still reports the same suite. The test gate watch records a digest of the profile at run start and compares it at every check (`lib/test-gate.mjs:314,404`), and an unchanged profile raises no `TEST PROFILE CHANGED:` banner. That watch reads the profile and not `package.json`, so it does not see what `npm test` now means. C1's design should say so.

### 4.8 When the full suite runs

| When | How | Blocks what |
|---|---|---|
| Every pull request and every push to `main` | CI, `npm run test:full` | the merge, through the required checks |
| Before a release | `ci-passed` waits for that CI run | the publish |
| Before a direct push to `main` | `npm run test:full`, by hand (D8) | nothing, it is a habit |
| When the owner asks | `npm run test:full`; add `--jobs 4` for a quieter run | — |
| Never | a ship check, a settle round, a lane agent, "verifying your work" | — |

---

## 5. Change briefs

### C1 `run-a-lean-suite-by-default`

**Why.** One suite serves two jobs that want different things: a quick local gate, run many times, and a complete gate, run before a merge.

**What changes.** `scripts/test.mjs`, `scripts/test-tiers.mjs`, `package.json` (`test`, `test:full`), `ci.yml`, the three pins of 4.5, the profile notes and the prose of 4.7. `test/spine/root-isolation.test.mjs` goes on the full-only list unchanged, so lean never starts the second run.

**Done when.**

| # | Criterion |
|---|---|
| 1 | `npm test` runs the lean tier; `npm run test:full` runs every `*.test.mjs` under `test/` |
| 2 | Lean and the full-only list together are every test file, they share none, and every listed path exists |
| 3 | The runner collects `*.test.mjs` only, and nothing under `test/mod/` |
| 4 | The runner exits non-zero on an empty list and starts no `node --test` |
| 5 | Each run prints `TEST TIER:` with the tier and both counts |
| 6 | A lean run names the full-only test files for changed paths, and says `CHANGED-FILE CHECK NOT RUN:` when git cannot answer |
| 7 | A lean run over the budget prints `LEAN OVER BUDGET:` and keeps the tests' exit code |
| 8 | In `ci.yml`, the `test` and `test-release-npm` jobs run `npm run test:full`, and the `test` job also runs `npm test` |
| 9 | The profile's `unit.command` is `npm test` |
| 10 | `.claude/CLAUDE.md` names `npm test` and `test:full` |
| 11 | Lean is green and under 30 s on the owner's machine, with the time written in the change |

Criteria 2 to 10 are pinned in one new lean file, `test/spine/test-tiers.test.mjs`, on tokens and not on sentences. The pin on `ci.yml` must sit in a lean file: if every CI leg ever went back to `npm test`, a pin in a full-only file would never run.

**Shipping it.** Put the `package.json` change in the first wave, so every check of the run is lean. If a check runs the old suite first, the run prints a weakened-suite warning when the count falls from about 9,000 to about 5,800. It is a warning and not a halt, because the baseline is the run's own first check (`lib/run-judge.mjs:439-445`), and here it is true and expected.

### C2 `guard-root-isolation-around-one-run`

**Why.** The guard costs a second run of 84% of the suite to learn something two directory listings can tell it.

**What changes.** The runner lists the corpora before and after the run (4.6). `test/spine/root-isolation.test.mjs` is rewritten to test that guard and leaves the full-only list.

**Done when.**

| # | Criterion |
|---|---|
| 1 | Both tiers list the four corpora of every guarded root before and after the run |
| 2 | A file created, changed or removed between the two makes the runner print `ROOT ISOLATION:` with the paths and exit 1, also when every test passed |
| 3 | A test proves criterion 2 with a planted write into a temp tree |
| 4 | No test starts a second run of the suite |
| 5 | The message still tells the reader to pin `cwd` or pass `--root` at the spawn site |
| 6 | A listing that cannot be read is said as `ROOT ISOLATION NOT CHECKED: <reason>`, and the exit code stays the tests' own |
| 7 | The full suite's time before and after, here and on CI, is written in the change |

### Landing order

C1 first. It delivers the 30 seconds, and it makes C2 cheap to ship, because C2's own ship and settle runs then use lean. C2 does not depend on a decision.

---

## 6. Risks, and what covers each

| Risk | Covered by |
|---|---|
| A ship run commits a break in a full-only subject | CI before the merge (required checks); the closing line names the file to run |
| A ship run adds a test to a full-only file, and no gate runs it green before the commit | The red proof runs that file alone (`shared/TEST-PROFILE.md:72`, `lib/run-red-proof.mjs:125`); the closing line names it; CI runs it. Whether the lane runs it green again was not traced |
| A new slow test lands in lean and the time creeps up | `LEAN OVER BUDGET:`; `times` |
| CI goes back to the lean command without anyone noticing | The pin in the lean file (C1, criterion 8) |
| Someone reads "`npm test`: 5,800 pass" as the whole suite | The `TEST TIER:` line; the profile notes; the pull request's own required checks |
| A lean test passes only on state a full-only test left behind | CI's lean step runs lean alone |
| The list names a file that was renamed or removed | C1, criterion 2 |
| A direct push to `main` skips the full suite | D8; the release still waits for CI |
| C2 newly catches a write from one of the 146 files the guard does not re-run today | Lean's 177 files write nothing (**Measured**, M4). The other 44 are probe P1 |

---

## 7. Probes owed

| # | Probe | Before |
|---|---|---|
| P1 | Run the full suite once with the corpora listed before and after | C2 |
| P2 | `npm test` on Node 18, 20, 22 and 24 on Linux | C1 merges (CI's new step does it) |
| P3 | A ship verify agent still reports the right counts when the runner's closing lines follow Node's summary | C1's first ship run |
| P4 | Lean inside a ship run, from a lane worktree: time and result | C1's first ship run |
| P5 | The full suite's time after C2. About half is expected | C2 closes |

---

## 8. What to leave unbuilt, and what would reopen each

| Leave unbuilt | Reopen when |
|---|---|
| Tiers in the product's test profile (a second unit command) | Another project that uses Interlock asks for it. This repository needs no product change |
| Choosing tests from the changed files with the codebase graph | CI goes red on a full-only file after a ship commit more than now and then. Count those reds first |
| Lean running the full-only files a change touched | The owner finds the banner is not enough (D5) |
| Splitting or sharding the heavy files | CI time starts to matter. Splitting the suite in two saved nothing locally (**Earlier**, 2026-12-30) |
| Making `run.test.mjs`, `headless-run.test.mjs` and `cli.test.mjs` themselves faster | Its own piece of work; nothing here depends on it |
| A hook that runs the full suite before every push | Never: it brings the noise back |

---

## 9. Decisions

Every row is resolved here, as the owner asked for decisions to be grounded and made. Any of them can be overruled before C1 is specified.

| id | Question | Class | Resolution | Evidence |
|---|---|---|---|---|
| D1 | Does `npm test` become lean, or does lean get a new name? | agent_resolved | `npm test` becomes lean; `npm run test:full` is the whole suite | The owner's words ("reduce the test", "move most of the current one to optional runs"). Every local caller says `npm test` (profile, `.claude/CLAUDE.md:40`, `.claude/settings.json:8`). Only CI wants the whole suite, in two lines a pin can hold |
| D2 | A list of files, or a rule read from the source? | agent_resolved | A list of full-only files; the rest is lean | 4.2: 177 files against 110 |
| D3 | Where is the line? | agent_resolved | More than 5 s alone is full-only | Section 2: 15 to 17 s, with room to grow |
| D4 | Does going over the budget fail the run? | agent_resolved | No, it is said | A busy machine; "Guards fail open" in `.claude/CLAUDE.md` |
| D5 | Does lean run a full-only file the change touched? | agent_resolved | No. Lean names it and gives the command | The owner asked for lean only. One such file breaks the budget alone: `settle-proof-run` takes 32 s, and `run` is heavier |
| D6 | How many files at a time? | agent_resolved | 6 for lean; Node's default for full unless `--jobs` is given | M2 and M3: 6 s slower, 16 CPU-seconds less, 6 cores busy and not 17 |
| D7 | What does the profile name? | agent_resolved | `npm test`, unchanged | 4.7 |
| D8 | Direct pushes to `main` | agent_resolved | A line in `.claude/CLAUDE.md`: run `npm run test:full` first, or open a pull request | Nothing checks such a push before the fact. `ci.yml` runs on the push, and the release waits for that run |
| D9 | One change or two? | agent_resolved | Two, lean first | Landing order |
| D10 | Three files near the line: `merge-confidence` (8.4 s, 391 tests), `settle-description` (8.3 s, 105 tests), `github-workflows` (10.8 s wall, 3.7 CPU-seconds) | agent_resolved | Full-only at first, by the rule. Moving all three into lean costs about 19 CPU-seconds, about 3 s (estimated) | Appendix A |
| D11 | A tier in the product's test profile | agent_resolved | Not now | Section 8 |

---

## 10. What this pass did not check

- **The full suite.** It was not run. Its time and test count are **Earlier**.
- **The 14 heaviest files alone.** Their figures are from the loaded run.
- **Lean inside a ship or settle run, from a lane worktree, or outside the sandbox.**
- **Lean on Node 18, 20, 22 and 24, and on Linux.**
- **Fan noise.** CPU-seconds and busy cores were measured, not temperature or sound.
- **The live GitHub ruleset.** The required checks were read from the test that mirrors them.
- **Whether a lane runs a touched test file green after its red proof.**
- **Tests that pin the wording of `CONTRIBUTING.md` or `README.md`.** `test/retired-names.test.mjs` and `test/graph/docs-discovery.test.mjs` name `CONTRIBUTING.md`; neither was read.
- **The figure of 5 of 18 lane agents.**

---

## Appendix A. The first full-only list

44 files in C1. With C2 the guard leaves the list and 43 remain.

**A1. The 14 heaviest, not timed alone.** Seconds are summed test time in one loaded full run (**Earlier**). Tests are counted from the source.

| File | Seconds under load | Tests |
|---|---|---|
| `test/spine/headless-run.test.mjs` | 411.5 | 88 |
| `test/spine/run.test.mjs` | 319.6 | 515 |
| `test/spine/cli.test.mjs` | 149.1 | 356 |
| `test/workflows.test.mjs` | 125.9 | 259 |
| `test/spine/doctor.test.mjs` | 78.9 | 150 |
| `test/spine/ship-graders.test.mjs` | 64.3 | 33 |
| `test/spine/settle-cli.test.mjs` | 57.9 | 127 |
| `test/spine/ship-replay.test.mjs` | 56.0 | 43 |
| `test/spine/report.test.mjs` | 44.6 | 156 |
| `test/spine/ship-outcome-eval.test.mjs` | 44.5 | 53 |
| `test/spine/settle-answer-cli.test.mjs` | 42.0 | 52 |
| `test/spine/postinstall-smoke.test.mjs` | 37.6 | 13 |
| `test/spine/merge-delivery.test.mjs` | 37.2 | 38 |
| `test/spine/settle-proof-brief.test.mjs` | 34.8 | 37 |

**A2. The 29 files that took more than 5 s alone** (**Measured**, M1). Together: 324 s of wall time, 281 CPU-seconds, 1,360 tests.

| File | Wall s alone | CPU s | Tests |
|---|---|---|---|
| `test/spine/settle-proof-run.test.mjs` | 32.1 | 29.0 | 45 |
| `test/spine/host-adapters.test.mjs` | 30.5 | 16.4 | 120 |
| `test/spine/grade-root.test.mjs` | 22.8 | 23.8 | 10 |
| `test/hooks.test.mjs` | 21.5 | 12.2 | 126 |
| `test/spine/artifact-brief.test.mjs` | 16.1 | 15.8 | 67 |
| `test/spine/close-unstarted.test.mjs` | 14.9 | 15.2 | 22 |
| `test/spine/depends-cli.test.mjs` | 14.5 | 16.0 | 47 |
| `test/spine/batch-cli.test.mjs` | 13.1 | 14.5 | 32 |
| `test/spine/evidence-cli.test.mjs` | 13.0 | 10.9 | 18 |
| `test/spine/github-workflows.test.mjs` | 10.8 | 3.7 | 23 |
| `test/spine/prompt-integrity.test.mjs` | 9.5 | 9.3 | 12 |
| `test/spine/probe-cli.test.mjs` | 9.1 | 8.3 | 15 |
| `test/spine/relay-provenance.test.mjs` | 9.1 | 9.0 | 8 |
| `test/spine/run-spec-session.test.mjs` | 9.0 | 8.7 | 17 |
| `test/spine/headless-root.test.mjs` | 8.6 | 5.6 | 16 |
| `test/spine/merge-confidence.test.mjs` | 8.4 | 7.8 | 391 |
| `test/spine/settle-description.test.mjs` | 8.3 | 7.8 | 105 |
| `test/spine/run-evidence.test.mjs` | 7.3 | 5.9 | 43 |
| `test/spine/intake-cli.test.mjs` | 6.7 | 6.6 | 21 |
| `test/spine/openspec-cli.test.mjs` | 6.4 | 4.3 | 38 |
| `test/spine/settle-proof-check.test.mjs` | 6.4 | 6.2 | 22 |
| `test/spine/ship-replay-git.test.mjs` | 6.2 | 5.1 | 21 |
| `test/spine/run-criteria-cli.test.mjs` | 6.1 | 6.4 | 26 |
| `test/spine/evals-capture.test.mjs` | 5.7 | 5.5 | 40 |
| `test/spine/settle-proof-post.test.mjs` | 5.6 | 5.6 | 15 |
| `test/spine/open-decisions.test.mjs` | 5.6 | 5.4 | 13 |
| `test/spine/review-policy-suggest-cli.test.mjs` | 5.6 | 5.5 | 14 |
| `test/spine/verify-probe.test.mjs` | 5.5 | 5.0 | 21 |
| `test/spine/relay-input.test.mjs` | 5.4 | 5.2 | 12 |

**A3. The guard.** `test/spine/root-isolation.test.mjs`, full-only until C2.

---

## Appendix B. How the numbers were made

| Step | Command |
|---|---|
| M1 | For each file: `/usr/bin/time -p node --test --test-reporter=tap <file>` from the repository root, 6 at a time, `NODE_TEST_CONTEXT` unset. Wall time from the caller's clock; CPU from `user` + `sys` |
| M2, M3 | `/usr/bin/time -p node --test --test-concurrency=<6 or 17> --test-reporter=tap <the 177 files>` |
| M4 | `find` with `stat` over `.claude/ship`, `.claude/metrics`, `.claude/handoff` and `.claude/learning` before and after M2, then `diff` |
| File survey | A script that follows each test file's relative imports and looks for `node:child_process` and for the binary's name |

All output went to the session's scratch directory, never into the repository. The scripts were not kept; C1's `times` command replaces them.
