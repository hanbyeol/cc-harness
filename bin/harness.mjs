#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { HarnessError } from '../lib/errors.mjs';
import { isInitialized, loadFeatures, paths } from '../lib/state.mjs';
import { loadConfig } from '../lib/config.mjs';
import { commandHelp } from '../lib/help.mjs';

const LIB = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'lib', 'commands');

// name → [summary, needs initialized state]
const COMMANDS = {
  init: ['create .harness/ state in the current project', false],
  'lint-contract': ['check contracts are decidable and within limits', true],
  approve: ['record plan approval and freeze contracts by hash', true],
  verify: ['run deterministic verification for a feature', true],
  eval: ['run the independent evaluator for a feature', true],
  'merge-check': ['before merging a passed feature: is the tree the one eval judged?', true],
  ci: ['GitHub Actions result of a commit after a push (exit 0 success, 1 failure, 3 pending)', true],
  run: ['autonomously build, verify and evaluate approved features', true],
  status: ['show feature status and what can run next', false],
  stats: ['aggregate step metrics and suggest config changes', true],
  events: ['show the event log (.harness/events) oldest first', true],
  decide: ['record a human decision on a feature (--accept-risk|--split|--rewrite|--drop)', true],
  backlog: ['close open backlog items (close B<n>... --resolved|--obsolete "<reason>")', true],
  'deploy-log': ['record or list live apply/rollout results (.harness/deployments.jsonl)', true],
  doctor: ['detect installed CLIs and check adapter flags', false],
  'agents-md': ['write the cc-harness block into AGENTS.md and import it from CLAUDE.md (--check: report only)', false],
  'claude-md': ['former name of agents-md (same behaviour)', false],
  setup: ['install the skills, the AGENTS.md block and (codex) a SessionStart hook for Codex CLI or Cursor', false],
  worktree: ['add a worktree in .harness/wt, list worktrees, prune merged clean ones', true],
  'guard-worktree': ['PreToolUse hook: deny git worktree add outside the repository', false],
  'auto-allow': ['PreToolUse hook: allow one harness core command without a prompt', false],
  'tf-check': ['terraform init/validate per module directory and fmt (iac profile verify)', false],
  'k8s-check': ['kubeconform on plain, kustomize and helm manifests (ops profile verify)', false],
  'migrate-v1': ['convert cc-harness v1 progress/ state into .harness/', false],
};

function help() {
  const lines = ['usage: harness <command> [options]', '', 'commands:'];
  for (const [name, [summary]] of Object.entries(COMMANDS)) lines.push(`  ${name.padEnd(14)} ${summary}`);
  lines.push('', 'harness <command> --help   options of one command');
  return lines.join('\n');
}

// Commands that create .harness/ in the directory they run in: they never search upward.
const CREATES_STATE = new Set(['init', 'migrate-v1']);

// Run from a subdirectory (F182, SPEC §4): the nearest ancestor of `dir` holding
// .harness/config.json is the root. The search stops at (and includes) the first directory
// with a .git entry — a directory, or the file of a linked worktree — so it never leaves the
// repository or worktree it started in. undefined when there is none.
function findRoot(dir) {
  for (let d = path.resolve(dir); ; d = path.dirname(d)) {
    if (fs.existsSync(path.join(d, '.harness', 'config.json'))) return d;
    if (fs.existsSync(path.join(d, '.git')) || path.dirname(d) === d) return undefined;
  }
}

export async function main(argv, { root = process.cwd(), out = console.log, err = console.error } = {}) {
  const [name, ...args] = argv;
  const known = (n) => Object.hasOwn(COMMANDS, n);
  const unknown = (n) => new HarnessError(`unknown command '${n}'. Run \`harness --help\`.`, { code: 'usage' });
  // Help is answered before any state file is read (SPEC §3): arguments after `--` are values.
  const dash = args.indexOf('--');
  const wantsHelp = (dash === -1 ? args : args.slice(0, dash)).some((a) => a === '--help' || a === '-h');
  if (!name || name === '--help' || name === '-h' || (name === 'help' && !args.length)) {
    out(help());
    return 0;
  }
  try {
    if (name === 'help' || wantsHelp) {
      const target = name === 'help' ? args[0] : name;
      if (!known(target)) throw unknown(target);
      out(commandHelp(target, COMMANDS[target][0]));
      return 0;
    }
    const spec = known(name) ? COMMANDS[name] : undefined;
    if (!spec) throw unknown(name);
    // Every command refuses to run on corrupted state (SPEC E6), including init.
    // init may complete a partial .harness/ (e.g. only contracts/), so a file that
    // is missing is not an error for it — one that exists is still checked.
    // guard-worktree runs before every Bash call (PreToolUse hook): it reads no state, so a
    // corrupt .harness/ never blocks a command. auto-allow (the other PreToolUse hook) likewise
    // reads only the raw config.json it needs.
    const hook = name === 'guard-worktree' || name === 'auto-allow';
    if (!hook && !CREATES_STATE.has(name) && !isInitialized(root)) root = findRoot(root) ?? root;
    if (hook) { /* no state */ }
    else if (isInitialized(root)) {
      const p = paths(root);
      if (name !== 'init' || fs.existsSync(p.config)) loadConfig(root);
      if (name !== 'init' || fs.existsSync(p.features)) loadFeatures(root);
    }
    else if (spec[1]) throw new HarnessError('not initialized — run `harness init`', { code: 'not_initialized' });

    let mod;
    try {
      mod = await import(pathToFileURL(path.join(LIB, `${name}.mjs`)).href);
    } catch (e) {
      if (e.code === 'ERR_MODULE_NOT_FOUND' && e.message.includes(`${name}.mjs`)) {
        throw new HarnessError(`'${name}' is not implemented yet`, { code: 'not_implemented' });
      }
      throw e;
    }
    return await mod.default({ root, args, out, err });
  } catch (e) {
    if (e instanceof HarnessError) {
      err(`harness: ${e.message}`);
      return e.exit;
    }
    err(`harness: internal error: ${e.message}`);
    if (process.env.HARNESS_DEBUG) err(e.stack);
    return 1;
  }
}

// Run as a CLI unless imported (tests import `main`). realpath: npm bin shims are symlinks.
const self = fs.realpathSync(fileURLToPath(import.meta.url));
if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync(process.argv[1]) === self) {
  process.exitCode = await main(process.argv.slice(2));
}
