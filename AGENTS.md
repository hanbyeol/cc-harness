# cc-harness — development workflow

This project uses cc-harness: every feature goes from a written contract, through human
approval, to code that is checked by deterministic verification and then by an independent
evaluator. The rules below exist so that work always converges — either a feature passes,
or it stops and a human decides. They apply to any AI coding CLI reading this file.

`harness` below is the cc-harness CLI. If it is not on PATH, use `npx github:hanbyeol/cc-harness <command>`
(the npm package named `cc-harness` is a different project).
The commands are: `harness init`, `harness lint-contract`, `harness approve`,
`harness verify`, `harness eval`, `harness merge-check`, `harness ci`, `harness run`, `harness status`, `harness stats`,
`harness events`, `harness decide`, `harness backlog`, `harness deploy-log`, `harness doctor`, `harness agents-md`, `harness claude-md`, `harness setup`,
`harness worktree`, `harness guard-worktree`, `harness auto-allow`, `harness tf-check`, `harness k8s-check`, `harness migrate-v1`. Run `harness --help` for the commands and `harness <command> --help` for a command's options.

## Language
Talk with the user — explanations, questions, reports — in the language set in
`config.language` (`.harness/config.json`, e.g. `ko`, `pt-BR`); when it is not set, in the
language the user writes in. `harness status --brief` (the session-start hook) prints
`reply in: <language>` when it is set. Keep code, code comments, commit messages and a
contract's ids and `check` commands in English.

## State
All workflow state lives in `.harness/` and is tracked in git:
- `config.json` — profile, verify commands, thresholds, budgets, which CLI plays which role.
- `features.json` — each feature's id, title, security tier, dependencies and status.
- `contracts/F{n}.json` — the acceptance contract for one feature, frozen by hash on approval.
- `verdicts/F{n}-r{k}.json` — the verdict of each round.
- `backlog.json` — out-of-scope observations and re-scoping proposals.
- `deployments.jsonl` — live apply/rollout results (`harness deploy-log record`); it never changes a status.

Only the core writes status and verdicts. You read these files; you do not edit them
outside the `spec` step described below.

## The workflow
1. **Contract** (skill `spec`). Turn the request into `.harness/contracts/F{n}.json` and an
   entry in `features.json` with status `todo`. Every criterion needs a `check`: a shell
   command that exits 0 when the criterion is met. Ask the user about anything unclear
   before writing — a guess here becomes a wrong target later. `security_tier` is `critical`
   only for authentication, authorization, secret handling, payments, data deletion, running
   commands that come from a model or user input, merging or switching branches, or writing
   outside the repository; anything else is `standard` (see `skills/spec/SKILL.md`).
2. **Lint** (skill `plan`). Run `harness lint-contract F{n}` and fix every error it reports.
3. **Approval** (skill `plan`). Present the contract to the user. Only after they say yes,
   run `harness approve F{n}`. This records who approved it and freezes the contract by hash.
   When config.approval is "auto" (`harness init` writes it), run `harness approve F{n} --by auto`
   right after lint passes and the plan is shown, without asking; decisions on a `blocked`
   feature stay with the user.
4. **Build** (skill `build`). Implement with test-driven development: failing test first,
   then the smallest change that passes, then the criterion's `check`.
5. **Verify**. Run `harness verify F{n}`. It runs the profile's verify commands, checks test
   integrity against the base branch, and runs every criterion's `check`.
6. **Evaluate**. Run `harness eval F{n}`. A separate, read-only session scores the feature
   and reports findings; the core decides pass or fail and records the verdict, with the
   working tree it judged (`tree`).
   Before you merge a passed feature, run `harness merge-check F{n}` in its worktree: exit 0 means
   the tree is still the one eval judged. When it is not 0, do not merge: revert the changes made
   after eval, or ask the user.
7. **Status**. `harness status` shows where every feature stands and what can run next.

Small, low-risk fixes use the skill `fix`: at most three files, not security-critical, and
still verified. Anything larger or security-related goes through the full workflow.

`harness run` performs steps 4–6 unattended for approved features, each in its own git
worktree, and writes a report to `.harness/runs/`. It never merges into protected branches.

Work in parallel first: when `harness status` prints `parallel: harness run …`, build those
features at the same time (`harness run`, or one worktree and one builder each — one writer
per worktree), keep working while verify or eval runs, and decide on a best effort instead of
asking when a reasonable default exists (see `docs/SPEC.md` §2.1).

Parallel work goes through `harness run` or `harness worktree add <name>`, which creates
`.harness/wt/<name>` on a new branch; never create a worktree outside the project (the Claude
Code plugin's `guard-worktree` hook denies `git worktree add` to a path outside the
repository). After you merge and push a feature, run `harness worktree prune`: it removes
worktrees whose branch is merged into the base branch and that have no changes, with their
branches (`--dry-run` only lists them). `harness worktree list` shows every worktree and its state.

After you push the base branch, run `harness ci --wait` in the background, without waiting for it — go on with the next work —
and act on its exit code when it ends: exit 0, CI passed; exit 1, read the failed jobs it lists
(`gh run view <id> --log-failed`) and fix them as a REGRESSION with a new commit on the base
branch, verified and pushed like any fix (no force-push, no history rewriting); exit 2, CI could
not be read (gh missing or not logged in, no run for the commit, timed out): tell the user.
`harness status --brief` (the session-start summary) also prints `ci: <base_branch> <sha7> failing`
when the latest completed run on the base branch failed (`docs/SPEC.md` §8.14).

## Why a contract must be decidable
A criterion that no command can decide ("cannot be bypassed in any way", "never leaks
anything") can always be argued to fail, so review of it never ends. The linter rejects
such universal claims unless they list concrete `cases`, each with its own `check`. Write
criteria as specific, finite behaviours: "`login` with an expired token exits 1 and prints
`token expired`", not "authentication is secure".

## Convergence rules
- The contract is frozen once approved. Changing a criterion means a new contract version
  and a new approval, never a silent edit.
- A finding blocks a feature only if it names a criterion id from the contract (or
  `REGRESSION`) and gives a `repro` command that the core re-runs and sees fail.
  Everything else goes to the backlog.
- A feature gets at most `max_rounds` rounds (default 3). From round 2 on, the set of
  blocking findings must shrink. If a previously passing criterion fails again, if the
  failures stop shrinking, or if the rounds run out, the feature becomes `blocked`.
- `blocked` means a human decides: split the feature, rewrite a criterion, or accept the
  risk. Do not keep retrying a blocked feature, and do not work around the block.
- Score = the lowest of five dimensions (functionality, quality, security, errors, tests).
  For `security_tier: critical`, a security score below 7 fails, and a second review by the
  security reviewer is required.

## Never do these
They either break the guarantees above or cause damage that is hard to undo:
- Edit anything under `.harness/` other than drafting a contract or feature entry during
  `spec`. Approved contracts, config, verdicts and statuses belong to the core and the user.
  `harness verify` fails a round whose diff touches `.harness/`.
- Mark a feature as passed, or set any status by hand.
- Merge into, or push to, `main` or any other protected branch before the feature has passed
  `harness eval` (a `fix`: before its verify passes), or force-push it. Once it has passed,
  merge it into the base branch and push it yourself — no pull request.
- Skip, focus, delete or weaken tests to make verification pass.
- Run `harness approve` without the user's explicit approval in this conversation, unless
  config.approval is "auto" (then `--by auto` once lint passes).
- Put a live infrastructure change (the `rollout` skill) into `harness run`. Live changes
  are always approved by a human, one at a time.

## Skills
Skills live in `skills/<name>/SKILL.md`. Load the one that matches the request:

| Skill | Use when |
|-------|----------|
| `spec` | A new feature or change is requested and needs a contract |
| `plan` | A contract exists and needs linting and user approval |
| `build` | An approved feature needs implementing, or a round's findings need fixing |
| `fix` | A small bug with a known cause: ≤3 files, not security-critical |
| `status` | The user asks where things stand or what to do next |
| `plan-review` | iac profile: review a `terraform plan` before apply |
| `rollout` | ops profile: change a live Kubernetes cluster, with human approval |
| `auto` | Run the loop on its own: status, parallel builds, verify, eval, merge, prune (`/loop /cc-harness:auto`) |

If a request is unclear, ask before choosing a skill. If a skill's steps conflict with what
the user asks for, follow the user and say what you skipped.

## Roles
`agents/builder.md`, `agents/evaluator.md` and `agents/security-reviewer.md` describe the
three roles. The core uses them as prompts for headless sessions; in Claude Code they are
also subagents. The evaluator and security reviewer are read-only and never the session
that wrote the code.

## Setup
- `harness init` creates `.harness/` in the project.
- `harness doctor` checks which CLIs are installed and whether the flags each role needs
  are available.
- `harness migrate-v1` converts state from the version 1 layout (`progress/`).

<!-- cc-harness:begin v2.0.91 profile=sdlc -->
## Language
Talk with the user in the language the user writes in.
Keep code, code comments, commit messages and a contract's ids and `check` commands in English.

## Workflow — cc-harness v2
In this project a feature is added, changed or removed **contract first**, code second.
When `harness` is not on PATH, run `npx github:hanbyeol/cc-harness <command>`.

1. **`spec` skill** — write `.harness/contracts/F{n}.json` and its `features.json` entry (`todo`).
   Every criterion needs an executable `check` (exit 0 on success). When unclear, ask the user first.
2. **`plan` skill** — `harness lint-contract F{n}` passes → show it to the user → only after
   **explicit approval** run `harness approve F{n}` (freezes the contract by hash). When
   config.approval is "auto", run `harness approve F{n} --by auto` right after lint passes,
   without asking; decisions on a `blocked` feature stay with the user.
3. **`build` skill** — TDD: a failing test → the smallest implementation → the criterion `check`.
4. `harness verify F{n}` → `harness eval F{n}`. The verdict comes from a separate session
   (ideally a different model) and the core.
5. When `harness eval` records `passed`, merge the feature branch into the base branch and push it
   yourself — no pull request, no force-push. A `fix` is committed and pushed once its verify passes.
6. `harness status` shows where things stand. Small, non-security fixes (3 files or fewer): **`fix` skill**.

## When to keep going and when to stop
- Keep going without asking when the next step needs no decision from the user: fixing a failed verify, the next round while rounds are left, running checks and tests. Put progress notes in the same message as the next action.
- Stop and ask only when you cannot continue without the user: approving a contract (`harness approve`), a feature that is `blocked`, a criterion that is ambiguous or contradictory, and anything destructive (deleting data, force-pushing, changing anything outside this repository).
- End a long piece of work with what needs the user first, then what changed, then what was found.

## Convergence rules
- An approved contract is frozen. Changing a criterion = a new contract version + user re-approval.
- A finding blocks a feature only with a criterion id of the contract (or `REGRESSION`) and a
  `repro` the core reproduces. Anything else goes to `.harness/backlog.json`.
- At most `max_rounds` (default 3) rounds per feature, with a strictly shrinking set of failing
  criteria; otherwise the feature is `blocked` and the user decides.
- Score = the minimum of five dimensions (functionality, quality, security, errors, tests).
  `security_tier: critical` fails below security 7.
- A gap in the project's spec or requirements document (if it has one) found during implementation is fixed in that document in the same change.

## Prohibited
- Editing `.harness/` (except contract and feature drafts in the spec step), changing a feature's
  status by hand, marking your own work passed.
- Merging into or pushing to a protected branch (`protected_branches`) before the feature has passed `harness eval`
  (a `fix`: before its verify passes), and force-pushing it.
- Skipping, deleting or weakening tests to get verify green.
- `harness approve` without the user's approval, unless config.approval is "auto" (`--by auto` once lint passes).

This block is managed by `harness agents-md`; edits inside it are replaced on the next update.
<!-- cc-harness:end -->
