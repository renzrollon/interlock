# Proposal

## Why

`npm test` takes 6 to 11 minutes and every core of the owner's machine, and ship, settle and lane agents run it many times a day. Most of that time is 43 slow test files and one guard that runs 75 files a second time. A fixed lean set of the other files runs in about 16 seconds.

The owner decided when the slow part runs: not on every push to a pull request. It runs once a change is on `main`, before a release, and on a branch when a person starts it by hand.

## What Changes

- `npm test` runs a lean tier: every `*.test.mjs` file except the ones `scripts/test-tiers.mjs` lists. `npm run test:full` runs every file. Both go through one runner, `scripts/test.mjs`.
- A lean run ends by saying how many files it left out, and names each left-out test file that a changed path needs, with the command that runs it.
- In `ci.yml`, a push to a pull request runs the lean tier on every Node version. A push to `main` runs the full suite. The workflow can also be started by hand on a branch, and then runs the full suite there.
- The guard that keeps the suite from writing into this checkout's `.claude/` records moves out of a test and around the one run. It no longer runs any test file twice, and it covers both tiers.
- The test profile, `.claude/CLAUDE.md`, `CONTRIBUTING.md`, `README.md` and `docs/14-evals.md` say which command is which.

**What this gives up.** A break in the ship loop, the settle CLI, the hooks or the workflows can pass a pull request and show only on `main`. The owner accepts that: it is fixed before the release, and a release publishes only a commit whose CI run on `main` passed.

## Capabilities

### New Capabilities

None.

### Modified Capabilities

- `distribution/release-gates`: the requirement on Node majors says which tier runs on which event. Three requirements are added: what the lean tier leaves out and says, when the full suite runs, and that a run fails when it wrote into the checkout's records.

## Impact

- **Repository tooling only.** `scripts/` is not in the package's `files`. Nothing in `lib/`, `cli/`, `hooks/`, `skills/` or `workflows/` changes, and the profile's `unit.command` stays `npm test`.
- **Required checks** keep their names: `test (18)`, `test (20)` and `test (22)`. On a pull request they now mean the lean tier is green, and settle's verdict reads them as such.
- **Tests:** new `test/spine/test-tiers.test.mjs`; `test/spine/root-isolation.test.mjs` rewritten to test the guard; one pin moved in each of `test/spine/mod-pins.test.mjs` and `test/spine/github-workflows.test.mjs`.
- **The button needs the merge first.** GitHub offers a manual start only for a workflow whose copy on the default branch allows it, so the first pull request that can use it is the one after this.
