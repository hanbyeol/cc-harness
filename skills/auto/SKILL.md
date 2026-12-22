---
name: auto
description: Run the cc-harness loop autonomously — check status, build every runnable feature in parallel worktrees, verify, evaluate, merge and push what passed, prune, repeat until nothing is left. Use when the user asks to keep going on its own, to run the backlog of approved features, or runs /loop /cc-harness:auto.
---

# auto — one pass of the autonomous loop

## Language
Talk with the user in the language set in `config.language` (`.harness/config.json`); when
it is not set, in the language the user writes in. Keep code, code comments, commit
messages and a contract's ids and `check` commands in English.

## Steps
Run it repeatedly with `/loop /cc-harness:auto`; each invocation is one pass. The plugin's `auto-allow` hook lets the core commands run without a permission prompt
(`harness approve` only when `config.approval` is `auto`).

1. Run `harness status`. When no feature is runnable and none is in progress, say there is
   nothing to do and end the pass — and the loop — with no notification.
2. For every runnable feature, in parallel: `harness worktree add F{n}` (prints the path), then
   start a `builder` subagent for it in that worktree (follow the `build` skill there). Start them
   all in one message so they run at the same time. Start each with subagent_type
   `cc-harness:builder`, never as a fork (subagent_type `fork` or any subagent that inherits this
   conversation): a builder gets only the contract and its worktree.
   Start each `builder` subagent with the model of config `roles.builder` (`by_tier` for the
   contract's `security_tier` first; from round 2 on `escalate` when it is set; an alias of its
   family when the subagent tool takes only aliases).
   In a CLI with no subagent tool (Codex CLI, Cursor), do not start builders: build each feature
   in this session, one worktree at a time, by the `build` skill, then run `harness verify F{n}`
   and `harness eval` (step 3) on it.
3. When a builder returns, run `harness verify F{n}` in its worktree; fix a failed verify and
   run it again. Then `harness eval F{n} --builder-model <model>` with the model that actually built the
   feature, repeated for each model used (a separate context decides the verdict, never you). When
   this session built it or fixed it itself, pass the session's own model too.
4. `passed`: run `harness merge-check F{n}` in its worktree. When it is not 0, do not merge:
   revert the changes made after eval, or ask the user. When it is 0, merge the feature branch
   into the base branch and push it — no pull request, no force-push — then run
   `harness worktree prune`. After that push,
   run `harness ci --wait` in the background, without waiting for it — go on with the next work —
   and act on its exit code when it ends: exit 0, CI passed; exit 1, read the failed jobs it lists
   (`gh run view <id> --log-failed`) and fix them as a REGRESSION with a new commit on the base
   branch, verified and pushed like any fix (no force-push, no history rewriting); exit 2, CI could
   not be read (gh missing or not logged in, no run for the commit, timed out): tell the user.
5. Failed: fix the blocking findings within the rounds that are left (the `build` skill, round
   2 or later), then verify and eval again.
6. Stop and ask the user only for: a feature that is `blocked`, a change outside this repository,
   or anything destructive (deleting data, force-pushing, rewriting history). Everything else —
   failed checks, the next round, merge conflicts you can resolve — keep going.
   When the pass stops for one of these, send a push notification with the PushNotification tool
   (Claude Code) in one line: the feature id and the reason it stopped. When the tool is not
   available, skip it. When the notification fails or is skipped, still report the reason in the
   conversation and end the pass.
7. End the pass with what needs the user first, then what passed, merged and pruned.
