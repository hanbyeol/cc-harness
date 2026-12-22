import path from 'node:path';
import { HarnessError } from '../errors.mjs';
import { loadConfig, isSafeModel } from '../config.mjs';
import { MAX_EVAL_ERRORS } from '../run.mjs';
import { evalAndRecord } from '../eval-status.mjs';

const USAGE = 'usage: harness eval F<n> [--round <k>] [--base <ref>] [--cwd <dir>] [--builder-model <m>]... [--json]';

function parseArgs(args) {
  const opts = { json: false, builderModels: [] };
  for (let i = 0; i < args.length; i += 1) {
    const a = args[i];
    if (a === '--json') opts.json = true;
    else if (a === '--builder-model') {
      const v = args[i + 1];
      if (!isSafeModel(v)) throw new HarnessError(`${a} needs a model name without a leading '-', whitespace or control characters\n${USAGE}`, { code: 'usage' });
      opts.builderModels.push(v);
      i += 1;
    }
    else if (a === '--base' || a === '--cwd' || a === '--round') {
      const v = args[i + 1];
      if (v === undefined || v.startsWith('--')) throw new HarnessError(`${a} needs a value\n${USAGE}`, { code: 'usage' });
      opts[a.slice(2)] = v;
      i += 1;
    } else if (a.startsWith('-')) throw new HarnessError(`unknown option '${a}'\n${USAGE}`, { code: 'usage' });
    else if (opts.feature) throw new HarnessError(`unexpected argument '${a}'\n${USAGE}`, { code: 'usage' });
    else opts.feature = a;
  }
  if (!opts.feature) throw new HarnessError(USAGE, { code: 'usage' });
  if (opts.round !== undefined) {
    if (!/^[1-9]\d*$/.test(opts.round)) throw new HarnessError(`--round must be a positive integer\n${USAGE}`, { code: 'usage' });
    opts.round = Number(opts.round);
  }
  return opts;
}

const UNKNOWN_HINT = 'independence is unknown: pass --builder-model <model> (the model that built the feature) to harness eval';

function summary(r) {
  const lines = [`eval ${r.feature} round ${r.round}: ${r.verdict.toUpperCase()}${r.error ? ` (${r.error}${r.detail ? `: ${r.detail}` : ''})` : ''}`];
  // The verdict number keeps growing per feature; the round limit counts this contract only.
  if (Number.isInteger(r.contract_round)) {
    const extra = r.extra_rounds > 0 ? `+${r.extra_rounds} extra round${r.extra_rounds === 1 ? '' : 's'} approved by a human` : '';
    lines.push(`contract round ${r.contract_round}/${r.max_rounds} (${extra || `this contract version; verdict r${r.round}`})`);
  }
  if (r.scores) {
    lines.push(`score ${r.score} (min of ${Object.entries(r.scores).map(([k, v]) => `${k} ${v}`).join(', ')})`);
  }
  lines.push(`independence: ${r.independence}; cost: $${(r.costUsd ?? 0).toFixed(2)}`);
  if (r.independence === 'unknown') lines.push(UNKNOWN_HINT);
  if (r.blocking.length) {
    lines.push('blocking findings:');
    for (const b of r.blocking) lines.push(`  ${b.criterion_id} [${b.source}] ${b.summary}\n    repro: ${b.repro} (exit ${b.exit ?? b.signal})`);
  }
  if (r.verify_failures?.length) {
    lines.push('verify failures:');
    for (const f of r.verify_failures) lines.push(`  ${f.item} — ${f.message}`);
  }
  if (r.flaky_tests?.length) lines.push(`flaky tests: ${r.flaky_tests.join(', ')}`);
  if (r.backlogged.length) lines.push(`backlogged: ${r.backlogged.length} (see .harness/backlog.json)`);
  if (r.verdict === 'needs-human') lines.push('low score without a reproducible finding after one re-ask — a human decides');
  lines.push(`verdict file: ${r.file}`);
  if (r.retried) lines.push(`round ${r.round} was evaluated before but its status was not recorded — recorded now`);
  lines.push(statusLine(r));
  return lines.join('\n');
}

function statusLine(r) {
  if (!r.status_changed) {
    return `status: ${r.feature_status} (unchanged; eval_error ${r.consecutive ?? 1} of ${MAX_EVAL_ERRORS} in a row blocks the feature)`;
  }
  if (r.feature_status === 'blocked') {
    return `status: blocked (reason ${r.status_reason}) — re-scope options (split · rewrite · accept) are in .harness/backlog.json; the user decides`;
  }
  if (r.feature_status === 'in_progress') return `status: in_progress — rounds left: ${r.rounds_left}`;
  return `status: ${r.feature_status}`;
}

// `deps` ({runAdapter, verifyResult, saveFeatures, evaluate}) is for tests; the CLI passes none.
export default async function evalCommand({ root, args, out, err, deps = {} }) {
  const opts = parseArgs(args);
  const config = loadConfig(root);
  const base = opts.base ?? config.base_branch;
  const cwd = opts.cwd ? path.resolve(root, opts.cwd) : root;
  const { runAdapter, verifyResult, ...rest } = deps;
  const result = await evalAndRecord({
    root, cwd, featureId: opts.feature, round: opts.round, base, config, runAdapter, verifyResult, deps: rest, warn: err,
    builderModels: opts.builderModels,
  });
  // Stdout stays one JSON object under --json: the hint goes to stderr.
  if (opts.json && result.independence === 'unknown') err(UNKNOWN_HINT);
  out(opts.json ? JSON.stringify(result, null, 2) : summary(result));
  if (result.verdict === 'pass') return 0;
  if (result.verdict === 'eval_error') return 2;
  return 1;
}
