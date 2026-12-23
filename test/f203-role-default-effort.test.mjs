// F203: a claude builder, evaluator or security-reviewer that sets no effort is called with the
// harness default effort, so the CLI's own starting effort and the user's settings do not apply
// (SPEC §10).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { REPO, tmpdir, fakeNodeCli } from './helpers.mjs';
import { gitRepo } from './gitfixture.mjs';
import { resolveConfig, loadConfig } from '../lib/config.mjs';
import { hashContract } from '../lib/contract.mjs';
import { loadRolePrompt } from '../lib/roles.mjs';
import doctor, { diagnose } from '../lib/commands/doctor.mjs';
import { runFeatures } from '../lib/run.mjs';
import { roleCall } from '../lib/adapters/index.mjs';

const MODEL_CLI = path.join(REPO, 'test', 'fixtures', 'fake-model-cli.mjs');
const CLAUDE_HELP = fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'help', 'claude-2.1.354.txt'), 'utf8');
const GIT_DIR = path.dirname(spawnSync(process.platform === 'win32' ? 'where' : 'which', ['git'], { encoding: 'utf8' }).stdout.split(/\r?\n/)[0].trim());
const TIERS = ['critical', 'standard'];
const REVIEWERS = ['evaluator', 'security-reviewer'];
const NO_EFFORT = {
  builder: { adapter: 'claude', model: 'b1' },
  evaluator: { adapter: 'claude', model: 'e1' },
  'security-reviewer': { adapter: 'claude', model: 's1' },
};

const effortAt = (config, role, at) => roleCall(config, role, at).effort;

test('F203 AC-1 roleCall: a claude evaluator and security-reviewer without effort get high on both tiers', () => {
  const config = resolveConfig({ roles: NO_EFFORT });
  for (const role of REVIEWERS) {
    for (const tier of TIERS) {
      for (const round of [1, 2]) assert.equal(effortAt(config, role, { tier, round }), 'high', `${role} ${tier} r${round}`);
    }
  }
});

test('F203 AC-2 roleCall: a builder without effort keys gets standard medium, critical high, and high from round 2', () => {
  const config = resolveConfig({ roles: NO_EFFORT });
  assert.equal(effortAt(config, 'builder', { tier: 'standard', round: 1 }), 'medium');
  assert.equal(effortAt(config, 'builder', { tier: 'critical', round: 1 }), 'high');
  for (const tier of TIERS) {
    for (const round of [2, 3]) {
      assert.equal(effortAt(config, 'builder', { tier, round }), 'high', `${tier} r${round}`);
      assert.equal(effortAt(config, 'builder', { tier, round, conflict: true }), 'high', `${tier} conflict r${round}`);
    }
  }
});

test('F203 AC-3 roleCall: effort_escalate, effort_by_tier, effort, then the default', () => {
  const low = resolveConfig({ roles: { builder: { adapter: 'claude', effort: 'low' } } });
  for (const tier of TIERS) {
    for (const round of [1, 2]) assert.equal(effortAt(low, 'builder', { tier, round }), 'low', `${tier} r${round}`);
  }
  const partial = resolveConfig({ roles: { evaluator: { adapter: 'claude', effort_by_tier: { critical: 'xhigh' } } } });
  assert.equal(effortAt(partial, 'evaluator', { tier: 'critical' }), 'xhigh');
  assert.equal(effortAt(partial, 'evaluator', { tier: 'standard' }), 'high');
  const all = resolveConfig({ roles: { builder: { adapter: 'claude', effort: 'low', effort_by_tier: { critical: 'max' }, effort_escalate: 'xhigh' } } });
  assert.equal(effortAt(all, 'builder', { tier: 'critical', round: 2 }), 'xhigh');
  assert.equal(effortAt(all, 'builder', { tier: 'critical', round: 1 }), 'max');
  assert.equal(effortAt(all, 'builder', { tier: 'standard', round: 1 }), 'low');
});

// ------------------------------------------------------------------ AC-4

function contract(id, tier) {
  const ok = [{ id: 'AC-1', criterion: 'ok', check: 'node -e "process.exit(0)"', new: false }];
  const c = {
    id, title: `feature ${id}`, security_tier: tier, version: 1,
    acceptance_criteria: ok,
    security_criteria: tier === 'critical' ? [{ ...ok[0], id: 'SC-1' }] : [],
    error_scenarios: [], out_of_scope: [],
  };
  c.approval = { by: 'test', at: '2026-12-23T00:00:00.000Z', hash: hashContract(c) };
  return c;
}

test('F203 AC-4 harness run: each role call without a configured effort passes the default once, and metrics record it', async () => {
  const features = [['F1', 'standard'], ['F2', 'critical']];
  const state = {
    '.harness/config.json': { profile: 'sdlc', base_branch: 'main', verify: { commands: [] }, budget: { step_timeout_sec: 60 }, run: { max_parallel: 1 }, roles: NO_EFFORT },
    '.harness/backlog.json': { items: [] },
    '.harness/.gitignore': 'wt/\n*.tmp-*\n',
    '.harness/features.json': { features: features.map(([id, tier]) => ({ id, title: `feature ${id}`, security_tier: tier, depends_on: [], status: 'approved' })) },
  };
  for (const [id, tier] of features) state[`.harness/contracts/${id}.json`] = contract(id, tier);
  const dir = gitRepo(state, { branch: null });

  const bin = fakeNodeCli('claude', MODEL_CLI);
  const log = path.join(tmpdir('harness-log-'), 'calls.jsonl');
  const pathKey = Object.keys(process.env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const saved = { path: process.env[pathKey], log: process.env.FAKE_MODEL_LOG };
  process.env[pathKey] = [bin, path.dirname(process.execPath), GIT_DIR].join(path.delimiter);
  process.env.FAKE_MODEL_LOG = log;
  const verify = async () => ({ pass: true, commands: [], criteria: [], integrity: { markers: [], harnessPaths: [], testCount: { status: 'unset' } }, warnings: [] });
  try {
    await runFeatures({ root: dir, config: loadConfig(dir), deps: { verify } });
  } finally {
    process.env[pathKey] = saved.path;
    if (saved.log === undefined) delete process.env.FAKE_MODEL_LOG; else process.env.FAKE_MODEL_LOG = saved.log;
  }

  const heads = Object.fromEntries(REVIEWERS.map((r) => [r, loadRolePrompt(r).slice(0, 120)]));
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l)).map((c) => ({
    role: c.argv.includes('plan') ? REVIEWERS.find((r) => c.head.startsWith(heads[r])) : 'builder',
    feature: path.basename(c.cwd),
    efforts: c.argv.flatMap((a, i) => (a === '--effort' ? [c.argv[i + 1]] : [])),
  }));
  const of = (role, feature) => calls.filter((c) => c.role === role && c.feature === feature).map((c) => c.efforts);
  assert.deepEqual(of('builder', 'F1'), [['medium']]);
  assert.deepEqual(of('builder', 'F2'), [['high']]);
  assert.deepEqual(of('evaluator', 'F1'), [['high']]);
  assert.deepEqual(of('evaluator', 'F2'), [['high']]);
  assert.deepEqual(of('security-reviewer', 'F2'), [['high']]);

  const runs = path.join(dir, '.harness', 'runs');
  const lines = fs.readdirSync(runs).filter((f) => f.endsWith('.metrics.jsonl'))
    .flatMap((f) => fs.readFileSync(path.join(runs, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
  const metric = (step, feature) => lines.filter((l) => l.step === step && l.feature === feature).map((l) => l.effort);
  assert.deepEqual(metric('build', 'F1'), ['medium']);
  assert.deepEqual(metric('build', 'F2'), ['high']);
  assert.deepEqual(metric('eval', 'F1'), ['high']);
  assert.deepEqual(metric('eval', 'F2'), ['high']);
});

// ------------------------------------------------------------------ AC-5, ES-2

const probe = (help) => async (adapter) => (adapter.name === 'claude'
  ? { installed: true, version: 'claude fixture', help }
  : { installed: false, version: null, help: null });

// The effort lines of each role block doctor prints.
async function doctorEfforts(roles) {
  const out = [];
  const dir = tmpdir();
  fs.mkdirSync(path.join(dir, '.harness'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.harness', 'config.json'), JSON.stringify({ roles }));
  await doctor({ root: dir, out: (s) => out.push(s), err: () => {}, probe: probe(CLAUDE_HELP), env: {} });
  const efforts = {};
  let role = null;
  for (const line of out.join('\n').split('\n')) {
    const head = /^ {2}(\S+)/.exec(line);
    if (head) role = head[1];
    else if (/^ {4}effort/.test(line)) (efforts[role] ??= []).push(line.trim());
  }
  return efforts;
}

test('F203 AC-5 doctor: an effort that comes from the default ends with (default); a configured one does not', async () => {
  const bare = await doctorEfforts(NO_EFFORT);
  for (const role of REVIEWERS) assert.deepEqual(bare[role], ['effort critical  high (default)', 'effort standard  high (default)'], role);
  assert.deepEqual(bare.builder, ['effort critical  high (default)', 'effort standard  medium (default)', 'effort escalate (r≥2)  high (default)']);

  const set = await doctorEfforts({
    builder: { adapter: 'claude', effort: 'low' },
    evaluator: { adapter: 'claude', effort_by_tier: { critical: 'xhigh' } },
    'security-reviewer': { adapter: 'claude', effort: 'high' },
  });
  assert.deepEqual(set.builder, ['effort low']);
  assert.deepEqual(set.evaluator, ['effort critical  xhigh', 'effort standard  high (default)']);
  assert.deepEqual(set['security-reviewer'], ['effort high']);

  const partial = await doctorEfforts({ builder: { adapter: 'claude', effort_by_tier: { critical: 'max' } } });
  assert.deepEqual(partial.builder, ['effort critical  max', 'effort standard  medium (default)', 'effort escalate (r≥2)  high (default) for standard, the round 1 effort for critical']);
  const both = await doctorEfforts({ builder: { adapter: 'claude', effort_by_tier: { critical: 'max', standard: 'low' } } });
  assert.equal(both.builder[2], 'effort escalate (r≥2)  not set (the round 1 effort)');
});

test('F203 AC-6 SPEC §10 gives the default effort of each role as the last step of the order', () => {
  const spec = fs.readFileSync(path.join(REPO, 'docs', 'SPEC.md'), 'utf8');
  const start = spec.search(/^## 10\./m);
  assert.ok(start !== -1, 'SPEC §10 exists');
  const rest = spec.slice(start + 3);
  const s10 = rest.slice(0, rest.search(/^## \d+\./m));
  const paragraph = /\*\*기본 effort \(F203\)\.\*\*[^\n]*/.exec(s10)?.[0] ?? '';
  for (const word of ['builder', 'evaluator', 'security-reviewer', '`medium`', '`high`']) assert.ok(paragraph.includes(word), `default paragraph names ${word}`);
  assert.ok(/effort_escalate[^\n]*→[^\n]*effort_by_tier[^\n]*→[^\n]*effort[^\n]*→[^\n]*기본값/.test(s10), '§10 order ends with the default');
  assert.ok(!spec.includes('코드·프로필에는 effort 기본값이 없다'));
});

test('F203 ES-1 other adapters and user-defined roles without effort get null', () => {
  for (const adapter of ['codex', 'cursor', 'gemini', 'generic']) {
    const config = resolveConfig({ roles: { builder: { adapter }, 'security-reviewer': { adapter }, evaluator: { adapter: 'claude' } } });
    for (const tier of TIERS) {
      for (const role of ['builder', 'security-reviewer']) assert.equal(effortAt(config, role, { tier }), null, `${adapter} ${role}`);
      assert.equal(effortAt(config, 'evaluator', { tier }), 'high');
    }
  }
  const custom = resolveConfig({ roles: { custom: { adapter: 'claude' } } });
  assert.equal(effortAt(custom, 'custom', { tier: 'standard' }), null);
  assert.equal(effortAt(custom, 'evaluator', { tier: 'standard' }), 'high');
});

test('F203 ES-2 doctor: a claude without --effort is not usable for an evaluator that sets no effort', async () => {
  const old = CLAUDE_HELP.split('\n').filter((l) => !/^\s*--effort\b/.test(l)).join('\n');
  const config = resolveConfig({ roles: NO_EFFORT });
  const r = await diagnose({ config, probe: probe(old), env: {} });
  const evaluator = r.roles.find((x) => x.role === 'evaluator');
  assert.equal(evaluator.usable, false);
  assert.equal(evaluator.reason, '--help lacks --effort');
  const full = await diagnose({ config, probe: probe(CLAUDE_HELP), env: {} });
  assert.equal(full.roles.find((x) => x.role === 'evaluator').usable, true);
});
