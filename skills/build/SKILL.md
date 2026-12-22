---
name: build
description: Implement one approved cc-harness feature with test-driven development, then run harness verify and harness eval. Use when the user asks to implement or continue a feature whose contract is approved, or to fix the blocking findings of a failed round.
argument-hint: F{n}
---

# build — implement one approved feature

## Language
Talk with the user in the language set in `config.language` (`.harness/config.json`); when
it is not set, in the language the user writes in. Keep code, code comments, commit
messages and a contract's ids and `check` commands in English.

## 0. Preconditions
Run `harness status`. The feature must be `approved` (or `in_progress` from an earlier
round) and its dependencies `passed`. If the contract is not approved, go back to the `plan`
skill — building against an unapproved target wastes rounds.

Work on a feature branch, not on a protected branch such as `main`.

## Parallel
When two or more features are runnable (`harness status` prints a `parallel:` line), do not
build them one at a time. Hand them to `harness run <id> <id> …`, or create one worktree per
feature with `harness worktree add F{n}` and start one builder in each at the same time, in
one message. Keep one writer per worktree: never two sessions or agents editing the same one.
Start each builder with subagent_type `cc-harness:builder`, never as a fork (subagent_type `fork`
or any subagent that inherits this conversation): a builder gets only the contract and its worktree.

In a CLI with no subagent tool (Codex CLI, Cursor), do not start builders: build each feature
in this session, one worktree at a time, by the steps of this `build` skill, then let
`harness verify F{n}` and `harness eval F{n}` judge it.

Do not wait while verify or eval runs: start it in the background and meanwhile do the next
independent work — build another feature, review the diff. Make independent reads, searches
and commands as tool calls in parallel in one turn.

## Decide on a best effort
When a question has a reasonable default (a name, a file location, a message wording, the
order of work), choose it on a best effort, keep going, and write the assumption in your
report. Stop and ask only for `harness approve` (when config.approval is "user"), a `blocked`
feature, a contract problem (step 2), and work that is destructive or changes something
outside the repository — and ask those questions together in one message.

## 1. Read the target
Read `.harness/contracts/F{n}.json`. The criteria and their `check` commands are the whole
target; `out_of_scope` is explicitly not your job. If this is round 2 or later, read the last
verdict in `.harness/verdicts/` and start with its blocking findings: each has a
`criterion_id` and a `repro` command.

In Claude Code you can delegate this step to the `builder` subagent; elsewhere, follow
`agents/builder.md` yourself.

## Builder model
Start each `builder` subagent with the model of config `roles.builder`
(`by_tier` for the contract's `security_tier` first; from round 2 on `escalate` when it is set).
When the subagent tool takes only aliases, pass the alias of that model's family. Keep note of the
model that actually built each round: `harness eval` needs it (step 4).

## 2. Test first, per criterion
1. Write the test named after the criterion id and run it: it should fail, for the reason
   the criterion describes.
2. Make the smallest change that passes it.
3. Run the criterion's `check` from the contract.
4. Refactor only while everything stays green.

For a finding: run its `repro`, see it fail, fix the cause, see it exit 0.

Do not edit `.harness/`, do not add skip or focus markers, do not delete or weaken existing
tests. Verification detects all of these, so they only cost a round.

Work through an ordinary obstacle (a failing test, an error, a timeout, a locked file)
instead of stopping: diagnose the cause and fix it, retry, or use another tool.

A criterion is judged by its `check`. When its wording is ambiguous but the `check` decides
it, follow the `check` and keep going. Stop and tell the user the criterion id and why only
when two criteria contradict each other, a `check` cannot run, or a `check` cannot be met
without work that `out_of_scope` excludes. Do not reinterpret it; a changed contract needs a
new approval.

## 3. Verify
Run `harness verify F{n}`. It runs the profile's verify commands, checks that `.harness/` is
unchanged, that no skip markers were added and the test count did not drop, and runs every
criterion's `check` (new criteria must fail on the base). Fix failures and run it again.
A result marked flaky counts as a failure: make the test deterministic.

## 4. Evaluate
When verify passes, run `harness eval F{n} --builder-model <model>` with the model that actually built
the feature (repeat the option for each model used, earlier rounds included). When this session built it
itself, pass the session's own model. Without the option independence is recorded as `unknown`.
A separate read-only session scores the work, and the core decides the verdict. You do not grade your own work, and you do not change
the verdict.

The core records the feature status from the verdict (the output ends with a `status:` line),
with the same convergence rules as `harness run`:

- **pass** → `passed`. Report to the user.
- **fail** → `in_progress` while rounds are left (the output shows `rounds left: n`): read the
  blocking findings in the new verdict and go back to step 2. Each round must reduce the set
  of blocking criterion ids.
- **fail** that cannot converge → `blocked`, with a reason: `divergence` (a criterion that
  was not blocking in the previous round blocks now), `stall` (the blocking set did not
  shrink), or `rounds` (the last round, `max_rounds`, failed).
- **needs-human** → `blocked` (`needs_human`). **eval_error** once leaves the status as it
  is — run the same `harness eval` command again; twice in a row → `blocked` (`eval_error`).

When the feature is `blocked`, stop. Show the user the reason and the re-scoping options the
core wrote to `.harness/backlog.json` (split, rewrite a criterion, accept the risk). To record the user's choice run `harness decide F{n}` with `--split`, `--rewrite` or
`--accept-risk`; it records only and does not change the status. To continue a blocked
feature, only after the user has decided: when it was blocked by `divergence` or `stall` with
rounds left and the user chooses to go on with the same contract, `harness approve F{n}` with
the same hash makes it `approved` again. When it used up `max_rounds` (and any extra round
already granted), the same-hash re-approval is refused and `harness approve F{n} --extra-round`
is the only way to add one round. Never re-approve or add a round before the user's decision.
Do not retry: `harness eval` refuses a `passed` or `blocked` feature. If the status could not be
written (exit 2, `io`), fix the cause and run `harness eval F{n}` again — it records the same
round without a new evaluation.

Findings without a reproducible defect go to the backlog automatically; do not act on them
in this feature.

## 5. Report
Tell the user: files changed, each criterion id and its result, the verdict and its round,
and anything added to the backlog. Once the verdict is `passed`, run `harness merge-check F{n}`
in the worktree, then merge the feature branch into the base branch and push it yourself —
no pull request, no force-push. When `harness merge-check F{n}` does not exit 0, do not merge:
revert the changes made after eval, or ask the user. Do not merge or push a feature that has
not passed.

Parallel work goes through `harness run` or `harness worktree add <name>` (a worktree in
`.harness/wt/<name>` on a new branch); never create a worktree outside the project. After the
merge and push, run `harness worktree prune` to remove merged, clean worktrees and their branches.

After you push the base branch, run `harness ci --wait` in the background, without waiting for it — go on with the next work —
and act on its exit code when it ends: exit 0, CI passed; exit 1, read the failed jobs it lists
(`gh run view <id> --log-failed`) and fix them as a REGRESSION with a new commit on the base
branch, verified and pushed like any fix (no force-push, no history rewriting); exit 2, CI could
not be read (gh missing or not logged in, no run for the commit, timed out): tell the user.
