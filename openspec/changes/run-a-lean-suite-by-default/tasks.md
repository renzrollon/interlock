# Tasks

## 1. The runner, the guard and the wiring

- [x] 1.1 `scripts/test-tiers.mjs`, `scripts/root-isolation.mjs` and `scripts/test.mjs`, with `test` and `test:full` in `package.json`. Tests: `test/spine/test-tiers.test.mjs` (new) and `test/spine/root-isolation.test.mjs` (rewritten to drive the guard over a temp tree). Verify: `node --test test/spine/test-tiers.test.mjs test/spine/root-isolation.test.mjs`
- [x] 1.2 `.github/workflows/ci.yml`: `workflow_dispatch`, and the tier picked by event in `test` and `test-release-npm`. Move the pins in `test/spine/github-workflows.test.mjs` and `test/spine/mod-pins.test.mjs`. Verify: `node --test test/spine/github-workflows.test.mjs test/spine/mod-pins.test.mjs`
- [x] 1.3 The prose: `.claude/CLAUDE.md`, `.claude/testing/profile.json` (notes only), `CONTRIBUTING.md`, `README.md`, `docs/14-evals.md`, `CHANGELOG.md`. Verify: `node --test test/spine/test-tiers.test.mjs`

## 2. Both tiers

- [x] 2.1 Run `npm test` and `npm run test:full -- --jobs 10`; both pass and neither prints `ROOT ISOLATION`. Write the times in the design. Run `openspec validate run-a-lean-suite-by-default --strict`
