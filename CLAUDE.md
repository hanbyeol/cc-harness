# cc-harness (v2) — developing the harness itself

@AGENTS.md

This repository is cc-harness v2 and uses its own workflow. The workflow for any project,
including this one, is in `AGENTS.md`, imported by the line above (its managed block holds the rules; `harness agents-md` keeps both files current). Design rationale: `docs/brainstorms/2026-09-23-v2-from-scratch.md`.
Requirements: `docs/SPEC.md`. v1 is preserved at tag `v1.39.18-final`.

## Priority
Correctness > Safety > Speed.

## Running the core from this checkout
- `node bin/harness.mjs <command>` (there is no global install here).
- Tests: `node --test --test-concurrency=6 "test/**/*.test.mjs"` (`npm test`). 6 files at once on a
  4 CPU machine is the same number of concurrent files as load stress 2 (default 3 × 2 suites). Put the
  flag before the glob: placed after the glob it is ignored by Node 22. The verify command in `.harness/config.json`
  is changed by the user, not the builder. One criterion: `node test/t.mjs "F3 AC-2"` —
  it fails when no test name starts with the id, so a mistyped check can never pass vacuously.
  It loads only the test files whose source contains the id; when no file contains it (a test
  name built from a template), it runs every test file.
- Load stress: `node test/stress.mjs 2` runs two complete test suites concurrently — the load
  a parallel `harness run` puts on one machine (verify pool plus builders) — and exits 0
  only if every run passes; otherwise it prints each failing test with the number of runs it
  failed in. Run it whenever you write or change a test that depends on timing (timeouts,
  sleeps, process start, waiting for a file) and before you finish such a change; it takes a few
  minutes. A test that only passes on an idle machine is not done. Fix it by waiting on an
  explicit condition with a generous bound, not by asserting a tighter wall-clock time. It is not
  part of CI. `node test/stress.mjs 3` is the harder bar — three concurrent suites still fail
  some timing tests; that is backlog. `--files '<glob>'` (e.g. `node test/stress.mjs 3 --files
  'test/f2[3568]-*.test.mjs'`) stresses only the matching test files.
- Weakened tests: `node test/assert-count.mjs` compares each test file with its version at the
  merge base of the base branch and exits 1 when an assert was removed, a test name changed or
  a file was deleted. Run it after changing existing tests to make them stable.
- Tests that touch paths: use `realTmpdir(prefix)` from `test/helpers.mjs` for a temporary
  directory and compare paths with `fs.realpathSync.native` on both sides (Windows can spell one
  directory as a short name). A repository test (F134 AC-2) fails any plain `realpathSync(` call
  in `test/` and `lib/`.
- Skill behaviour evals: `claude plugin eval . --runs 1 --max-cost-usd 2` runs `evals/` (real model calls, so it costs money and is not part of CI); run it before a release that changes skills or agents — see `docs/evals.md`.
- Node ≥ 22, zero runtime dependencies, must work on Windows, macOS and Linux.

## Rules that keep this project converging
These exist because v1 looped 43+ evaluator rounds on one feature. Do not relax them.
- Every criterion has a finite, executable `check`. Universal negatives ("no way to bypass")
  are rejected by `harness lint-contract`; enumerate cases or move the control to the OS.
- Contracts are frozen by hash on approval. Changing one means `harness approve` again,
  which only the user can authorize.
- A finding blocks only with an in-contract criterion id (or REGRESSION) and a repro the
  core reproduces. Anything else goes to `.harness/backlog.json`.
- Threat model D1: the builder is cooperative. Findings that need deliberate manipulation of
  git internals/config or shell semantics are out of scope, even with a repro.
- At most 3 rounds per feature with a strictly shrinking set of failing criteria; otherwise
  the feature is blocked and the user decides. No in-process firewall or integrity hooks.
- Evaluation runs in a separate context (ideally a different model) and only it decides
  pass/fail. The implementer never marks a feature passed.
- A regression test for a fix must fail with the fix removed — check it by reverting the fix.

## Conventions
- Code, comments in code, and commit messages in English; discussion with the user in Korean.
- Pull request descriptions and PR comments in Korean.
- Times shown to the user in Korea time (KST, UTC+9), not the UTC of logs and the container clock.
- When implementation reveals a gap in `docs/SPEC.md`, fix the spec in the same change.
