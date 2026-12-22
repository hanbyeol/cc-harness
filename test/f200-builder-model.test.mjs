// F200: interactive `harness eval` judges independence with the model that really built.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { harness, readJson, writeJson, REPO } from './helpers.mjs';
import { gitRepo } from './gitfixture.mjs';
import { hashContract } from '../lib/contract.mjs';
import { HarnessError } from '../lib/errors.mjs';
import evalCommand from '../lib/commands/eval.mjs';

const EVALUATOR = 'claude-opus-5-6';
const BUILDER = 'claude-sonnet-5-6';

const PASS_VERIFY = {
  pass: true, commands: [], warnings: [],
  integrity: { markers: [], harnessPaths: [], testCount: { status: 'unset' } },
  criteria: [{ id: 'AC-1', pass: true }],
};
const scores = (o = {}) => ({ functionality: 9, quality: 9, security: 9, errors: 9, tests: 9, ...o });
const reply = (json) => ({ ok: true, error: null, text: JSON.stringify(json), json, costUsd: 0, exitCode: 0 });
const passReply = () => reply({ scores: scores(), findings: [], out_of_scope: [] });
const failReply = () => reply({
  scores: scores({ functionality: 3 }), out_of_scope: [],
  findings: [{ criterion_id: 'AC-1', dimension: 'functionality', summary: 'broken', repro: 'node scripts/fail.mjs' }],
});

function fixture() {
  const contract = {
    id: 'F9', title: 'fixture feature', security_tier: 'standard', version: 1,
    acceptance_criteria: [{ id: 'AC-1', criterion: 'one', check: 'node scripts/ok.mjs', new: false }],
    security_criteria: [], error_scenarios: [], out_of_scope: [],
  };
  contract.approval = { by: 'test', at: '2026-09-23T00:00:00.000Z', hash: hashContract(contract) };
  return gitRepo({
    '.harness/config.json': {
      profile: 'sdlc', base_branch: 'main', verify: { commands: [] },
      roles: { builder: { adapter: 'claude', model: BUILDER }, evaluator: { adapter: 'claude', model: EVALUATOR } },
    },
    '.harness/features.json': { features: [{ id: 'F9', title: 'fixture', status: 'approved', depends_on: [] }] },
    '.harness/contracts/F9.json': contract,
    '.harness/backlog.json': { items: [] },
    'scripts/ok.mjs': 'process.exit(0);\n',
    'scripts/fail.mjs': 'process.exit(3);\n',
  });
}

async function evalCmd(dir, args = [], answer = passReply) {
  const out = [];
  const err = [];
  let calls = 0;
  const runAdapter = async () => { calls += 1; return answer(); };
  let code;
  try {
    code = await evalCommand({
      root: dir, args: ['F9', ...args], out: (s) => out.push(s), err: (s) => err.push(s),
      deps: { runAdapter, verifyResult: PASS_VERIFY },
    });
  } catch (e) {
    if (!(e instanceof HarnessError)) throw e;
    code = e.exit;
    err.push(e.message);
  }
  return { code, calls, out: out.join('\n'), err: err.join('\n') };
}

const flags = (...models) => models.flatMap((m) => ['--builder-model', m]);
const verdictFile = (dir, k = 1) => path.join(dir, '.harness', 'verdicts', `F9-r${k}.json`);
const statusOf = (dir) => readJson(path.join(dir, '.harness', 'features.json')).features[0].status;
const events = (dir) => {
  const d = path.join(dir, '.harness', 'events');
  return fs.readdirSync(d).flatMap((f) => fs.readFileSync(path.join(d, f), 'utf8').trim().split('\n').map((l) => JSON.parse(l)));
};

// Evaluates a fresh fixture with these builder models; returns the recorded independence
// after checking that the output says the same.
async function independenceWith(...models) {
  const dir = fixture();
  const r = await evalCmd(dir, flags(...models));
  assert.equal(r.code, 0, r.err);
  const v = readJson(verdictFile(dir));
  assert.match(r.out, new RegExp(`^independence: ${v.independence};`, 'm'));
  return v.independence;
}

test('F200 AC-1 --builder-model replaces the config builder model', async () => {
  assert.equal(await independenceWith(EVALUATOR), 'fresh-context');
  assert.equal(await independenceWith(BUILDER), 'cross-model');
});

test('F200 AC-2 without --builder-model independence is unknown and records stay the same', async () => {
  const dir = fixture();
  const r = await evalCmd(dir);
  assert.equal(r.code, 0, r.err);
  assert.match(r.out, /^independence: unknown;/m);
  assert.match(r.out, /^.*--builder-model.*$/m);
  assert.equal(readJson(verdictFile(dir)).independence, 'unknown');
  const verdictEvent = events(dir).find((e) => e.stage === 'eval' && e.type === 'verdict');
  assert.equal(verdictEvent.data.independence, 'unknown');

  const known = fixture();
  const k = await evalCmd(known, flags(BUILDER));
  assert.doesNotMatch(k.out, /--builder-model/);
  const pick = (d) => { const v = readJson(verdictFile(d)); return [v.verdict, v.score, v.blocking, statusOf(d)]; };
  assert.deepEqual(pick(dir), pick(known));
  assert.equal(statusOf(dir), 'passed');

  const json = fixture();
  const j = await evalCmd(json, ['--json']);
  assert.equal(JSON.parse(j.out).independence, 'unknown', 'stdout stays one JSON object');
  assert.match(j.err, /--builder-model/);
});

test('F200 AC-3 builder_models lists every given value in order; any match is fresh-context', async () => {
  const dir = fixture();
  await evalCmd(dir, flags(BUILDER, EVALUATOR, 'claude-haiku-5-5'));
  const v = readJson(verdictFile(dir));
  assert.deepEqual(v.builder_models, [BUILDER, EVALUATOR, 'claude-haiku-5-5']);
  assert.equal(v.independence, 'fresh-context');

  const none = fixture();
  await evalCmd(none);
  assert.deepEqual(readJson(verdictFile(none)).builder_models, []);
});

test('F200 AC-4 --builder-model treats aliases and suffixes as the same model', async () => {
  assert.equal(await independenceWith('opus'), 'fresh-context');
  assert.equal(await independenceWith(`${EVALUATOR}[1m]`), 'fresh-context');
  assert.equal(await independenceWith('sonnet'), 'cross-model');
  assert.equal(await independenceWith('claude-opus-5-5'), 'cross-model');
});

test('F200 AC-6 the build and auto skills start builders on the config model and report it to eval', () => {
  for (const name of ['build', 'auto']) {
    const text = fs.readFileSync(path.join(REPO, 'skills', name, 'SKILL.md'), 'utf8').replace(/\s+/g, ' ');
    assert.match(text, /builder[^.]*subagent[^.]*model of config `roles\.builder`[^.]*by_tier[^.]*escalate/, name);
    assert.match(text, /`harness eval F\{n\} --builder-model <model>`/, name);
    assert.match(text, /model that actually built/, name);
    assert.match(text, /this session built it[^.]*session's own model/, name);
  }
});

test('F200 AC-7 SPEC and eval --help describe --builder-model', () => {
  const spec = fs.readFileSync(path.join(REPO, 'docs', 'SPEC.md'), 'utf8');
  const item = spec.split('\n').find((l) => l.startsWith('5. `independence`'));
  for (const word of ['--builder-model', 'unknown', 'builder_models']) assert.ok(item.includes(word), word);
  const r = harness(['eval', '--help']);
  assert.equal(r.code, 0, r.stderr);
  assert.match(r.stdout, /--builder-model <m>/);
});

test('F200 ES-1 a missing or unsafe --builder-model exits 2 before any adapter call', async () => {
  const bad = [
    ['--builder-model'], ['--builder-model', ''], ['--builder-model', '-x'], ['--builder-model', '--json'],
    ['--builder-model', 'a b'], ['--builder-model', 'a\nb'], ['--builder-model', 'a\u0007b'],
    ['--builder-model', 'opus', '--builder-model'],
  ];
  const dir = fixture();
  for (const args of bad) {
    const r = await evalCmd(dir, args);
    assert.equal(r.code, 2, JSON.stringify(args));
    assert.equal(r.calls, 0, JSON.stringify(args));
    assert.match(r.err, /--builder-model/, JSON.stringify(args));
  }
  assert.equal(fs.existsSync(path.join(dir, '.harness', 'verdicts')), false);

  // Contrast: a safe value is accepted and reaches the adapter.
  const good = await evalCmd(dir, flags(BUILDER));
  assert.equal(good.code, 0, good.err);
  assert.equal(good.calls, 1);
});

test('F200 ES-2 an old verdict without builder_models does not stop the next round and keeps its bytes', async () => {
  const dir = fixture();
  assert.equal((await evalCmd(dir, [], failReply)).code, 1);
  const old = readJson(verdictFile(dir));
  delete old.builder_models;
  old.independence = 'cross-model';
  writeJson(verdictFile(dir), old);
  const bytes = fs.readFileSync(verdictFile(dir));

  const r = await evalCmd(dir);
  assert.equal(r.code, 0, r.err);
  assert.equal(readJson(verdictFile(dir, 2)).verdict, 'pass');
  assert.deepEqual(fs.readFileSync(verdictFile(dir)), bytes);
});
