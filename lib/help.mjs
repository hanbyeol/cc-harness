// Per-command usage text for `harness <command> --help`. Pure data: no state is read.
// The first line of each entry starts with `usage: harness <name>`; the option names are
// the ones the command parses.
export const USAGE = {
  init: ['[--language <code>]', ['--language <code>  set config.language in a new config.json (ko, en, pt-BR, ...)']],
  'lint-contract': ['[F<n> ...]', []],
  approve: ['F<n> [--by <name>] [--extra-round]', [
    '--by <name>     who approved (default: the git user)',
    '--extra-round   allow one more round after the rounds are used up']],
  verify: ['F<n> [--base <ref>] [--cwd <dir>] [--json]', [
    '--base <ref>   compare against this base ref',
    '--cwd <dir>    verify the tree in this directory',
    '--json         print the result as JSON']],
  eval: ['F<n> [--round <k>] [--base <ref>] [--cwd <dir>] [--builder-model <m>]... [--json]', [
    '--round <k>    evaluation round number',
    '--base <ref>   compare against this base ref',
    '--cwd <dir>    evaluate the tree in this directory',
    '--builder-model <m>  a model that built the feature (repeatable; without it independence is unknown)',
    '--json         print the result as JSON']],
  'merge-check': ['F<n>', ['exit 0 when the working tree (without .harness/) is the tree of the last passed verdict']],
  ci: ['[<rev>] [--wait]', [
    '<rev>    the commit to check (default: HEAD)',
    '--wait   poll every ci.poll_sec until every run has completed (ci.find_timeout_sec, ci.timeout_sec)']],
  run: ['[F<n> ...] [--resume] [--fresh] [--max-usd <n>] [--parallel <n>]', [
    '--resume        continue an interrupted run from its state file',
    '--fresh         discard an interrupted run and start over',
    '--max-usd <n>   stop when the cost reaches this many dollars',
    '--parallel <n>  run at most n features at once (1 = sequential)']],
  status: ['[--brief] [--todo-v1]', [
    '--brief     one summary line (used by the SessionStart hook)',
    '--todo-v1   list the todo features that came from v1']],
  stats: ['[--since <YYYY-MM-DD>] [--json]', [
    '--since <date>  only steps from this date on',
    '--json          print the result as JSON']],
  events: ['[--stage <stage>] [--feature F<n>] [--since <date>] [--json]', [
    '--stage <stage>   only this stage',
    '--feature F<n>    only this feature',
    '--since <date>    only events from this date on',
    '--json            print events as JSON lines']],
  decide: ['F<n> --accept-risk|--split|--rewrite|--drop "<reason>"', [
    '--accept-risk   keep the feature as is and record the accepted risk',
    '--split         split the feature into smaller ones',
    '--rewrite       rewrite the contract',
    '--drop          close a todo, approved or blocked feature as skipped']],
  backlog: ['close B<n> [B<m> ...] --resolved|--obsolete [--] "<reason>"', [
    '--resolved   the item is solved',
    '--obsolete   the item needs no work',
    '--           everything after it is the reason, even if it starts with -']],
  'deploy-log': ['record F<n> --apply|--rollout --ok|--failed|--rolled-back --target <name> [--] "<note>" | list [F<n>] [--json]', [
    '--apply         record: a terraform apply (plan-review skill)',
    '--rollout       record: a kubectl or helm rollout (rollout skill)',
    '--ok            record: the change is live and healthy',
    '--failed        record: the change failed',
    '--rolled-back   record: the change was rolled back',
    '--target <name> record: where (environment/workspace, or kubectl context/namespace)',
    '--json          list: print each record as a JSON line',
    '--              everything after it is the note, even if it starts with -']],
  doctor: ['', []],
  'agents-md': ['[--check]', ['--check   report whether the AGENTS.md block is current and CLAUDE.md imports it; write nothing']],
  'claude-md': ['[--check]', ['--check   report whether the AGENTS.md block is current and CLAUDE.md imports it; write nothing']],
  setup: ['codex|cursor', [
    'codex    .agents/skills/, AGENTS.md block, CLAUDE.md import and a SessionStart hook in .codex/hooks.json',
    'cursor   .agents/skills/, AGENTS.md block and CLAUDE.md import']],
  worktree: ['add <name> [--branch <b>] | list | prune [--dry-run]', [
    'add <name>      create .harness/wt/<name> on a new branch from HEAD',
    '--branch <b>    add: the new branch (default: the name)',
    'list            every worktree with its branch and state (outside: not in the project)',
    'prune           remove merged, clean worktrees and their branches (git branch -d)',
    '--dry-run       prune: print what would be removed, change nothing']],
  'guard-worktree': ['', ['reads the hook JSON on stdin; prints a deny decision or nothing']],
  'auto-allow': ['', ['reads the hook JSON on stdin; prints an allow decision or nothing']],
  'tf-check': ['[--dir <path>] [--scan <name>]...', [
    '--dir <path>    check this module directory',
    '--scan <name>   also run this policy scanner: tflint, trivy or checkov (repeatable)']],
  'k8s-check': ['[--dir <path>] [--ignore-missing-schemas] [--scan <name>]...', [
    '--dir <path>               check this directory (default: k8s)',
    '--ignore-missing-schemas   accept resources without a schema (CRDs)',
    '--scan <name>              also run this policy scanner: trivy or checkov (repeatable)']],
  'migrate-v1': ['[--force]', ['--force   convert even if .harness/features.json exists']],
};

export function commandHelp(name, summary) {
  const [synopsis, options] = USAGE[name];
  const lines = [`usage: harness ${name}${synopsis ? ` ${synopsis}` : ''}`, '', summary];
  if (options.length) lines.push('', 'options:', ...options.map((o) => `  ${o}`));
  return lines.join('\n');
}

// The usage line of a command, for errors.
export function usageLine(name) {
  const [synopsis] = USAGE[name];
  return `usage: harness ${name}${synopsis ? ` ${synopsis}` : ''}`;
}
