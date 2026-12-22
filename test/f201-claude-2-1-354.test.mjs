import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, tmpdir } from './helpers.mjs';
import { gitRepo } from './gitfixture.mjs';
import { hashContract } from '../lib/contract.mjs';
import { resolveConfig } from '../lib/config.mjs';
import { evaluate } from '../lib/eval.mjs';
import claude from '../lib/adapters/claude.mjs';
import { missingFlags } from '../lib/adapters/index.mjs';

// F201: claude role sessions for Claude Code 2.1.354.

const FIX = path.join(REPO, 'test', 'fixtures');
const FAKE = path.join(FIX, 'fake-cli.mjs');
const HELP = () => fs.readFileSync(path.join(FIX, 'help', 'claude-2.1.354.txt'), 'utf8');

const BUILDER_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'NotebookEdit', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Monitor', 'ScheduleWakeup', 'TaskStop', 'ToolSearch'];
const READ_ONLY_TOOLS = ['Bash', 'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Monitor', 'TaskStop', 'ToolSearch'];

// The one `--tools` value: a single argument, so the next one is another option.
function toolsOf(argv) {
  assert.equal(argv.filter((a) => a === '--tools').length, 1);
  const i = argv.indexOf('--tools');
  assert.ok(argv[i + 2].startsWith('-'), `--tools takes one argument, got ${argv[i + 1]} ${argv[i + 2]}`);
  return argv[i + 1].split(',').sort();
}

test('F201 AC-1: the builder gets exactly its tools in one --tools argument', () => {
  assert.deepEqual(toolsOf(claude.buildArgs({ readOnly: false })), [...BUILDER_TOOLS].sort());
});

test('F201 AC-2: a read-only role gets exactly its tools, without StructuredOutput', () => {
  assert.deepEqual(toolsOf(claude.buildArgs({ readOnly: true, schema: { type: 'object' } })), [...READ_ONLY_TOOLS].sort());
});

test('F201 AC-3: --tools is required, and a help without it reports it missing', () => {
  const without = HELP().split('\n').filter((l) => !l.trimStart().startsWith('--tools ')).join('\n');
  for (const readOnly of [false, true]) {
    const req = claude.requiredFlags({ readOnly });
    assert.ok(req.includes('--tools'), `readOnly=${readOnly}`);
    assert.deepEqual(missingFlags(without, req), ['--tools']);
  }
});

test('F201 AC-4: the 2.1.354 help has every required flag', () => {
  const help = HELP();
  for (const readOnly of [true, false]) {
    const req = claude.requiredFlags({ readOnly, schema: {}, budgetUsd: 1, model: 'm', effort: 'high' });
    assert.ok(req.includes('--tools'));
    assert.deepEqual(missingFlags(help, req), []);
  }
});

const scoresOf = (n) => ({ functionality: n, quality: n, security: n, errors: n, tests: n });
const verdictReply = (n) => ({ scores: scoresOf(n), findings: [], out_of_scope: [] });
const wrapper = (extra) => ({ type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', total_cost_usd: 0.01, result: '', ...extra });
const failedWrapper = (n) => wrapper({ stop_reason: 'schema_enforcement_failed', result: JSON.stringify(verdictReply(n)), structured_output: verdictReply(n) });

// One claude adapter call against the fake CLI printing `reply` with exit 0.
function claudeRun(reply, opts = {}) {
  const file = path.join(tmpdir('harness-f201-'), 'reply.json');
  fs.writeFileSync(file, JSON.stringify(reply));
  return claude.run({ prompt: 'p', cwd: REPO, timeoutSec: 60, ...opts, bin: process.execPath, binArgs: [FAKE, 'print', file] });
}

test('F201 AC-5: a schema_enforcement_failed wrapper is no_json with no json', async () => {
  for (const opts of [{}, { readOnly: true, schema: { type: 'object' } }]) {
    const r = await claudeRun(failedWrapper(9), opts);
    assert.equal(r.exitCode, 0);
    assert.equal(r.ok, false);
    assert.equal(r.error, 'no_json');
    assert.match(r.detail, /schema_enforcement_failed/);
    assert.equal(r.json, null);
  }
  const ok = await claudeRun(wrapper({ result: '{"a":1}' }), { schema: { type: 'object' } });
  assert.equal(ok.ok, true);
  assert.deepEqual(ok.json, { a: 1 });
});

function contract() {
  const c = {
    id: 'F9', title: 'feature F9', security_tier: 'standard', version: 1,
    acceptance_criteria: [{ id: 'AC-1', criterion: 'one', check: 'node scripts/ok.mjs', new: false }],
    security_criteria: [], error_scenarios: [], out_of_scope: [],
  };
  c.approval = { by: 'test', at: '2026-12-22T00:00:00.000Z', hash: hashContract(c) };
  return c;
}

// An evaluation whose evaluator CLI prints `wrappers` in order.
async function evaluateWith(wrappers) {
  const dir = gitRepo({
    '.harness/config.json': { profile: 'sdlc', base_branch: 'main', verify: { commands: [] } },
    '.harness/features.json': { features: [{ id: 'F9', title: 'feature F9', status: 'approved', depends_on: [] }] },
    '.harness/backlog.json': { items: [] },
    '.harness/.gitignore': 'wt/\n*.tmp-*\n',
    '.harness/contracts/F9.json': contract(),
    'scripts/ok.mjs': 'process.exit(0);\n',
  }, { branch: null });
  const config = resolveConfig({
    base_branch: 'main', verify: { commands: [] }, budget: { step_timeout_sec: 60 },
    roles: { builder: 'claude', evaluator: 'claude', 'security-reviewer': 'claude' },
  });
  let calls = 0;
  const res = await evaluate({
    root: dir, featureId: 'F9', base: 'main', config,
    verifyResult: { pass: true, commands: [], warnings: [], integrity: { markers: [], harnessPaths: [], testCount: { status: 'unset' } } },
    runAdapter: (role, opts) => claudeRun(wrappers[calls++], { cwd: opts.cwd, readOnly: true, schema: opts.schema }),
  });
  return { res, calls };
}

test('F201 AC-6: the evaluator is asked once more, and the second verdict is recorded', async () => {
  const { res, calls } = await evaluateWith([failedWrapper(8), wrapper({ structured_output: verdictReply(9) })]);
  assert.equal(calls, 2);
  assert.equal(res.verdict, 'pass');
  assert.deepEqual(res.scores, scoresOf(9));
});

test('F201 AC-6: two schema_enforcement_failed replies are an eval_error', async () => {
  const { res, calls } = await evaluateWith([failedWrapper(9), failedWrapper(9)]);
  assert.equal(calls, 2);
  assert.equal(res.verdict, 'eval_error');
});

test('F201 AC-7: ci.yml installs Claude Code 2.1.354 in plugin-validate', () => {
  const ci = fs.readFileSync(path.join(REPO, '.github', 'workflows', 'ci.yml'), 'utf8');
  const job = ci.slice(ci.indexOf('\n  plugin-validate:'));
  assert.match(job, /npm install -g @anthropic-ai\/claude-code@2\.1\.354\s*$/m);
});

test('F201 AC-8: SPEC §10 documents --tools, schema_enforcement_failed and 2.1.354', () => {
  const spec = fs.readFileSync(path.join(REPO, 'docs', 'SPEC.md'), 'utf8');
  const s10 = spec.slice(spec.indexOf('## 10. 어댑터'), spec.indexOf('\n## 11.') === -1 ? undefined : spec.indexOf('\n## 11.'));
  for (const w of ['`--tools`', 'schema_enforcement_failed', '2.1.354']) assert.ok(s10.includes(w), w);
});
