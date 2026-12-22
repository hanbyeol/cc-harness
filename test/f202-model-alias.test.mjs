import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, project, writeJson, readJson, harness } from './helpers.mjs';
import { gitRepo } from './gitfixture.mjs';
import { modelMismatch } from '../lib/usage.mjs';
import { independenceOf, independence } from '../lib/adapters/index.mjs';
import { computeStats } from '../lib/metrics.mjs';
import { diagnose } from '../lib/commands/doctor.mjs';
import { evaluate } from '../lib/eval.mjs';
import { loadConfig } from '../lib/config.mjs';
import { hashContract } from '../lib/contract.mjs';

const served = (servedModel, servedCanonical = null) => ({ servedModel, servedCanonical });

test('F202 AC-1 an alias request matches a served model of its family, with or without [1m]', () => {
  assert.equal(modelMismatch('sonnet', served('claude-sonnet-5-6')), false);
  assert.equal(modelMismatch('sonnet[1m]', served('claude-sonnet-5-6')), false);
  assert.equal(modelMismatch('sonnet[1m]', served('claude-sonnet-5-6[1m]')), false);
  assert.equal(modelMismatch('haiku', served('some-id', 'claude-haiku-5-5')), false);
  assert.equal(modelMismatch('fable', served('claude-fable-5-2')), false);
  assert.equal(modelMismatch('opus', served('claude-haiku-5-5')), true);
  assert.equal(modelMismatch('opus[1m]', served('claude-haiku-5-5')), true);
});

test('F202 AC-2 a versioned request is compared exactly', () => {
  assert.equal(modelMismatch('claude-opus-5-5', served('claude-opus-5-6')), true);
  assert.equal(modelMismatch('claude-opus-5-5', served('claude-opus-5-5')), false);
});

test('F202 AC-3 independence treats an alias and a full name of its family as one model', () => {
  const of = (b, e) => independenceOf([{ adapter: 'claude', model: b }], { adapter: 'claude', model: e });
  assert.equal(of('sonnet', 'claude-sonnet-5-6'), 'fresh-context');
  assert.equal(of('claude-sonnet-5-6', 'sonnet[1m]'), 'fresh-context');
  assert.equal(of('sonnet', 'opus'), 'cross-model');
  assert.equal(of('sonnet', 'claude-opus-5-6'), 'cross-model');
  assert.equal(of('claude-opus-5-5', 'claude-opus-5-6'), 'cross-model');
  const roles = { builder: { adapter: 'claude', model: 'sonnet' }, evaluator: { adapter: 'claude', model: 'claude-sonnet-5-6' } };
  assert.equal(independence(roles), 'fresh-context');
});

function evalRepo(tier) {
  const c = {
    id: 'F1', title: 'feature F1', security_tier: tier, version: 1,
    acceptance_criteria: [{ id: 'AC-1', criterion: 'ok', check: 'node -e "process.exit(0)"', new: false }],
    security_criteria: tier === 'critical' ? [{ id: 'SC-1', criterion: 'ok', check: 'node -e "process.exit(0)"', new: false }] : [],
    error_scenarios: [], out_of_scope: [],
  };
  c.approval = { by: 'test', at: '2026-12-22T00:00:00.000Z', hash: hashContract(c) };
  return gitRepo({
    '.harness/config.json': {
      profile: 'sdlc', base_branch: 'main', verify: { commands: [] },
      roles: { builder: 'claude', evaluator: { adapter: 'claude', model: 'opus' }, 'security-reviewer': { adapter: 'claude', model: 'sonnet' } },
    },
    '.harness/backlog.json': { items: [] },
    '.harness/features.json': { features: [{ id: 'F1', title: 'feature F1', security_tier: tier, depends_on: [], status: 'approved' }] },
    '.harness/contracts/F1.json': c,
  }, { branch: null });
}

test('F202 AC-4 the verdict records the requested model and the served model of each reviewer', async () => {
  const dir = evalRepo('critical');
  const scores = { functionality: 9, quality: 9, security: 9, errors: 9, tests: 9 };
  const runAdapter = async (role) => ({ ok: true, json: { scores, findings: [] }, costUsd: 0, servedModel: role === 'evaluator' ? 'claude-opus-5-6' : null });
  const verifyResult = { pass: true, commands: [], criteria: [], integrity: { markers: [], harnessPaths: [], testCount: { status: 'unset' } }, warnings: [] };
  await evaluate({ root: dir, featureId: 'F1', base: 'main', config: loadConfig(dir), runAdapter, verifyResult });
  const v = readJson(path.join(dir, '.harness', 'verdicts', 'F1-r1.json'));
  assert.deepEqual([v.reviews.evaluator.model, v.reviews.evaluator.served_model], ['opus', 'claude-opus-5-6']);
  assert.deepEqual([v.reviews['security-reviewer'].model, v.reviews['security-reviewer'].served_model], ['sonnet', null]);
});

// Five features at `effort` whose round 1 build and eval were served by `servedModel`.
function group(prefix, { effort, cost, ms, servedModel, at }) {
  return Array.from({ length: 5 }, (_, i) => [
    { feature: `${prefix}${i}`, round: 1, step: 'build', role: 'builder', model: 'sonnet', served_model: servedModel, effort, cost_usd: cost, duration_ms: ms, outcome: 'ok', ended_at: at },
    { feature: `${prefix}${i}`, round: 1, step: 'eval', role: 'evaluator', model: 'opus', served_model: 'claude-opus-5-6', effort: 'high', cost_usd: 0, duration_ms: 0, outcome: 'pass', ended_at: at },
  ]).flat();
}

test('F202 AC-5 an alias effort suggestion compares only lines of the latest served model', () => {
  const current = { builder: { standard: { model: 'sonnet', effort: 'high' } }, evaluator: {} };
  const suggest = (rows) => {
    const tiers = new Map(rows.map((r) => [r.feature, 'standard']));
    return computeStats(rows, { tiers, current }).suggestions.filter((s) => s.rule === 'effort');
  };
  const high = group('H', { effort: 'high', cost: 2, ms: 90_000, servedModel: 'claude-sonnet-5-6', at: '2026-12-20T00:00:00Z' });
  const medium = (servedModel) => group('M', { effort: 'medium', cost: 1, ms: 60_000, servedModel, at: '2026-12-10T00:00:00Z' });
  assert.deepEqual(suggest([...high, ...medium('claude-sonnet-5-5')]), []);
  assert.deepEqual(suggest([...high, ...medium('claude-sonnet-5-6')]).map((s) => [s.effort, s.current_effort]), [['medium', 'high']]);
});

const HELP = fs.readFileSync(path.join(REPO, 'lib', 'adapters', 'claude.mjs'), 'utf8');
const probe = async () => ({ installed: true, version: '9', help: HELP });
const pinWarnings = async (config) => (await diagnose({ config, probe, env: {} })).warnings.filter((w) => w.includes('pins a version'));

test('F202 AC-6 doctor warns about each pinned claude role model and names the alias', async () => {
  const config = { roles: {
    builder: { adapter: 'claude', model: 'claude-sonnet-5-6', by_tier: { critical: 'claude-opus-5-6[1m]' }, escalate: 'claude-opus-5-5', conflict_model: 'claude-fable-5-2', refusal_model: 'claude-haiku-5-5' },
    evaluator: 'claude',
  }, adapters: { claude: { model: 'claude-opus-5-6' } } };
  const w = await pinWarnings(config);
  for (const [key, alias] of [['roles.builder.model', 'sonnet'], ['roles.builder.by_tier.critical', 'opus[1m]'], ['roles.builder.escalate', 'opus'],
    ['roles.builder.conflict_model', 'fable'], ['roles.builder.refusal_model', 'haiku'], ['adapters.claude.model', 'opus']]) {
    assert.ok(w.some((x) => x.startsWith(`${key}:`) && x.includes(`"${alias}"`)), `${key}: ${w.join('\n')}`);
  }
  assert.equal(w.length, 6);
  assert.deepEqual(await pinWarnings({ roles: { builder: { adapter: 'claude', model: 'sonnet', by_tier: { critical: 'opus[1m]' } }, evaluator: 'claude' } }), []);
  assert.deepEqual(await pinWarnings({ roles: { builder: { adapter: 'codex', model: 'claude-sonnet-5-6' } } }), []);
});

test('F202 AC-6 the pinned-version warning does not change the doctor exit code', () => {
  const dir = project();
  const file = path.join(dir, '.harness', 'config.json');
  const base = readJson(file);
  const run = (model) => {
    writeJson(file, { ...base, roles: { builder: { adapter: 'claude', model }, evaluator: 'claude', 'security-reviewer': 'claude' } });
    return harness(['doctor'], { cwd: dir });
  };
  const alias = run('sonnet');
  const pinned = run('claude-sonnet-5-6');
  assert.match(pinned.stderr, /roles\.builder\.model: .*pins a version/);
  assert.doesNotMatch(alias.stderr, /pins a version/);
  assert.equal(pinned.code, alias.code);
});

test('F202 AC-7 SPEC §10 explains model aliases and when to pin a version', () => {
  const spec = fs.readFileSync(path.join(REPO, 'docs', 'SPEC.md'), 'utf8');
  const s10 = spec.slice(spec.indexOf('\n## 10.'), spec.indexOf('\n## 11.'));
  for (const re of [/모델 별칭/, /계열의 최신 모델/, /CLI 가 정한다/, /별칭을 권장/, /버전 고정/, /재현/, /측정/]) assert.match(s10, re);
});

test('F202 ES-1 an unknown served model or a name without a family is compared as a string', () => {
  assert.equal(modelMismatch('sonnet', served(null)), false);
  assert.equal(modelMismatch('sonnet', served('gpt-5')), true);
  assert.equal(modelMismatch('m1', served('m1')), false);
  assert.equal(modelMismatch('m1', served('claude-sonnet-5-6')), true);
  const of = (b, e) => independenceOf([{ adapter: 'claude', model: b }], { adapter: 'claude', model: e });
  assert.equal(of('gpt-5', 'gpt-5'), 'fresh-context');
  assert.equal(of('m1', 'sonnet'), 'cross-model');
  assert.equal(of(null, null), 'fresh-context');
  assert.equal(of(null, 'sonnet'), 'cross-model');
});
