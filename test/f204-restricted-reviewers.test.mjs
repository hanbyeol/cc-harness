// F204: read-only claude role sessions run with --restricted, so the user's settings and plugins
// are not loaded and the file tools stay in the working directories (SPEC §10).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, tmpdir, fakeNodeCli, harness, writeJson, readJson } from './helpers.mjs';
import { gitRepo, git } from './gitfixture.mjs';
import { hashContract } from '../lib/contract.mjs';
import { resolveConfig, unknownConfigKeys } from '../lib/config.mjs';
import claude from '../lib/adapters/claude.mjs';
import { getAdapter, missingFlags } from '../lib/adapters/index.mjs';
import doctor from '../lib/commands/doctor.mjs';

const FIX = path.join(REPO, 'test', 'fixtures');
const FAKE_CLI = path.join(FIX, 'fake-cli.mjs');
const HELP = fs.readFileSync(path.join(FIX, 'help', 'claude-2.1.354.txt'), 'utf8').replace(/\r\n/g, '\n');
const REVIEWERS = ['evaluator', 'security-reviewer'];
const KEY = 'adapters.claude.restricted';

const count = (list) => list.filter((a) => a === '--restricted').length;
const restrictedOff = { adapters: { claude: { restricted: false } } };

test('F204 AC-1: a read-only call passes --restricted once and a builder call does not', () => {
  for (const extra of [{}, { schema: { type: 'object' }, budgetUsd: 1, model: 'm', effort: 'high' }]) {
    assert.equal(count(claude.buildArgs({ ...extra, readOnly: true })), 1);
    assert.equal(count(claude.buildArgs({ ...extra, readOnly: false })), 0);
  }
});

// The 2.1.354 help without the --restricted option and its continuation lines.
function helpWithoutRestricted() {
  let skipping = false;
  return HELP.split('\n').filter((line) => {
    if (/^\s+--restricted\s/.test(line)) skipping = true;
    else if (skipping && /^ {1,8}-/.test(line)) skipping = false;
    return !skipping;
  }).join('\n');
}

test('F204 AC-2: only a read-only role requires --restricted', () => {
  const without = helpWithoutRestricted();
  assert.ok(!without.includes('--restricted'));
  assert.deepEqual(missingFlags(without, claude.requiredFlags({ readOnly: true, schema: {} })), ['--restricted']);
  assert.deepEqual(missingFlags(without, claude.requiredFlags({ readOnly: false })), []);
  for (const readOnly of [true, false]) assert.deepEqual(missingFlags(HELP, claude.requiredFlags({ readOnly, schema: {} })), []);
});

test('F204 AC-3: adapters.claude.restricted false removes --restricted; true or unset keeps it', async () => {
  for (const [user, on] of [[{}, true], [{ adapters: { claude: { restricted: true } } }, true], [restrictedOff, false]]) {
    const adapter = getAdapter('claude', resolveConfig(user));
    const label = JSON.stringify(user);
    assert.equal(count(adapter.buildArgs({ readOnly: true })), on ? 1 : 0, label);
    assert.equal(count(adapter.requiredFlags({ readOnly: true })), on ? 1 : 0, label);
    assert.equal(count(adapter.buildArgs({ readOnly: false })), 0, label);
    // The arguments the CLI really receives.
    const r = await adapter.run({ prompt: 'p', cwd: REPO, readOnly: true, timeoutSec: 60, bin: process.execPath, binArgs: [FAKE_CLI, 'echo-args-wrapper'] });
    assert.equal(r.ok, true, `${r.error} ${r.detail}`);
    assert.equal(count(r.json.argv), on ? 1 : 0, label);
  }
  assert.deepEqual(unknownConfigKeys(restrictedOff), []);
  assert.deepEqual(unknownConfigKeys({ adapters: { claude: { restrictd: false } } }).map((u) => u.path), ['adapters.claude.restrictd']);
});

// `harness doctor` in a fresh project with `config`, against the 2.1.354 help. `settings` is the
// text of the user's settings.json (no file when undefined).
async function runDoctor({ config = {}, settings, viaHome = false } = {}) {
  const root = tmpdir('harness-f204-');
  writeJson(path.join(root, '.harness', 'config.json'), config);
  const home = tmpdir('harness-f204-home-');
  const configDir = viaHome ? path.join(home, '.claude') : tmpdir('harness-f204-claude-');
  if (settings !== undefined) {
    fs.mkdirSync(configDir, { recursive: true });
    fs.writeFileSync(path.join(configDir, 'settings.json'), settings);
  }
  const env = { HOME: home, USERPROFILE: home, ...(viaHome ? {} : { CLAUDE_CONFIG_DIR: configDir }) };
  const probe = async (adapter) => (adapter.name === 'claude'
    ? { installed: true, version: 'claude fixture', help: HELP }
    : { installed: false, version: null, help: null });
  const out = [];
  const err = [];
  const code = await doctor({ root, out: (s) => out.push(s), err: (s) => err.push(s), probe, env });
  return { code, out: out.join('\n'), err: err.join('\n') };
}

// The lines of each role block of doctor's output, trimmed.
function roleBlocks(out) {
  const blocks = {};
  let role = null;
  for (const line of out.split('\n')) {
    const head = /^ {2}(\S+)/.exec(line);
    if (head) role = head[1];
    else if (!line.startsWith('    ')) role = null;
    else if (role) (blocks[role] ??= []).push(line.trim());
  }
  return blocks;
}

const restrictedLines = (lines) => lines.filter((l) => l.startsWith('restricted'));

test('F204 AC-4: doctor shows a restricted line under the claude read-only roles only', async () => {
  for (const [config, line] of [[{}, 'restricted yes'], [restrictedOff, `restricted no (${KEY})`]]) {
    const blocks = roleBlocks((await runDoctor({ config })).out);
    for (const role of REVIEWERS) assert.deepEqual(restrictedLines(blocks[role]), [line], role);
    assert.deepEqual(restrictedLines(blocks.builder), []);
  }
  const mixed = roleBlocks((await runDoctor({ config: { roles: { evaluator: 'codex' } } })).out);
  assert.deepEqual(restrictedLines(mixed.evaluator), []);
  assert.deepEqual(restrictedLines(mixed['security-reviewer']), ['restricted yes']);
});

const warningOf = (err) => err.split('\n').filter((l) => l.includes(KEY)).join('\n');

test('F204 AC-5: doctor warns when the user settings hold credentials --restricted would ignore', async () => {
  const cases = [
    ['apiKeyHelper', { apiKeyHelper: '/bin/key' }],
    ['ANTHROPIC_BASE_URL', { env: { ANTHROPIC_BASE_URL: 'https://example.invalid' } }],
    ['CLAUDE_CODE_USE_BEDROCK', { env: { CLAUDE_CODE_USE_BEDROCK: '1' } }],
  ];
  const plain = await runDoctor({ settings: JSON.stringify({ env: { OTHER: '1' } }) });
  assert.equal(warningOf(plain.err), '');
  for (const viaHome of [false, true]) {
    for (const [key, settings] of cases) {
      const text = JSON.stringify(settings);
      const r = await runDoctor({ settings: text, viaHome });
      assert.ok(warningOf(r.err).includes(key), `${key} viaHome=${viaHome}: ${r.err}`);
      assert.equal(r.code, plain.code);
      const off = await runDoctor({ config: restrictedOff, settings: text, viaHome });
      assert.equal(warningOf(off.err), '', key);
    }
  }
});

test('F204 SC-2: the doctor warning names keys, never their values', async () => {
  const settings = JSON.stringify({
    apiKeyHelper: 'echo MARKER-helper',
    env: { ANTHROPIC_API_KEY: 'MARKER-key', CLAUDE_CODE_USE_VERTEX: 'MARKER-vertex', OTHER: 'MARKER-other' },
  });
  const r = await runDoctor({ settings });
  for (const key of ['apiKeyHelper', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_USE_VERTEX']) assert.ok(warningOf(r.err).includes(key), key);
  assert.ok(!`${r.out}\n${r.err}`.includes('MARKER'), `${r.out}\n${r.err}`);
});

test('F204 ES-1: a non-boolean adapters.claude.restricted is config_invalid', () => {
  for (const value of ['yes', 'false', 0, null, {}]) {
    assert.throws(() => resolveConfig({ adapters: { claude: { restricted: value } } }),
      (e) => e.code === 'config_invalid' && e.message.includes(KEY), JSON.stringify(value));
  }
  assert.doesNotThrow(() => resolveConfig(restrictedOff));
});

test('F204 ES-2: settings that are not JSON do not stop doctor and give no warning', async () => {
  const good = await runDoctor({ settings: '{"apiKeyHelper":"/bin/key"}' });
  assert.ok(warningOf(good.err).includes('apiKeyHelper'), good.err);
  for (const settings of ['{"apiKeyHelper":"/bin/key",', 'null', '[]']) {
    const bad = await runDoctor({ settings });
    assert.equal(bad.code, good.code);
    assert.match(bad.out, /^independence: /m);
    assert.match(bad.out, /^test count: /m);
    assert.equal(warningOf(bad.err), '', settings);
  }
});

test('F204 AC-6: harness eval in a git worktree records a verdict from a --restricted evaluator', () => {
  const contract = {
    id: 'F9', title: 'feature F9', security_tier: 'standard', version: 1,
    acceptance_criteria: [{ id: 'AC-1', criterion: 'one', check: 'node scripts/ok.mjs', new: false }],
    security_criteria: [], error_scenarios: [], out_of_scope: [],
  };
  contract.approval = { by: 'test', at: '2026-12-23T00:00:00.000Z', hash: hashContract(contract) };
  const main = gitRepo({
    '.harness/config.json': { profile: 'sdlc', base_branch: 'main', verify: { commands: [] } },
    '.harness/features.json': { features: [{ id: 'F9', title: 'feature F9', status: 'approved', depends_on: [] }] },
    '.harness/backlog.json': { items: [] },
    '.harness/.gitignore': 'wt/\n*.tmp-*\n',
    '.harness/contracts/F9.json': contract,
    'scripts/ok.mjs': 'process.exit(0);\n',
  }, { branch: null });
  const wt = path.join(main, '.harness', 'wt', 'F9');
  git(main, 'worktree', 'add', '-q', '-b', 'feature', wt);

  const tmp = tmpdir('harness-f204-eval-');
  const log = path.join(tmp, 'argv.jsonl');
  const reply = path.join(tmp, 'reply.json');
  writeJson(reply, {
    type: 'result', subtype: 'success', is_error: false, stop_reason: 'end_turn', total_cost_usd: 0.01, result: '',
    structured_output: { scores: { functionality: 9, quality: 9, security: 9, errors: 9, tests: 9 }, findings: [], out_of_scope: [] },
  });
  const bin = fakeNodeCli('claude', path.join(FIX, 'fake-claude.mjs'));
  const r = harness(['eval', 'F9'], {
    cwd: wt,
    env: { PATH: `${bin}${path.delimiter}${process.env.PATH}`, FAKE_CLAUDE_REPLY: reply, FAKE_CLAUDE_ARGV_LOG: log },
  });
  assert.equal(r.code, 0, r.stdout + r.stderr);

  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
  assert.equal(calls.length, 1);
  assert.equal(count(calls[0].args), 1);
  assert.equal(calls[0].args[calls[0].args.indexOf('--permission-mode') + 1], 'plan');
  assert.equal(fs.realpathSync.native(calls[0].cwd), fs.realpathSync.native(wt));
  assert.equal(readJson(path.join(wt, '.harness', 'features.json')).features[0].status, 'passed');
  assert.equal(readJson(path.join(wt, '.harness', 'verdicts', 'F9-r1.json')).verdict, 'pass');
});

test('F204 AC-7: SPEC §10 documents --restricted, its off switch and what it does not stop', () => {
  const spec = fs.readFileSync(path.join(REPO, 'docs', 'SPEC.md'), 'utf8').replace(/\r\n/g, '\n');
  const s10 = spec.slice(spec.indexOf('\n## 10. '), spec.indexOf('\n## 11.'));
  const bullet = s10.split('\n').find((l) => l.startsWith('- ') && l.includes('`--restricted`')) ?? '';
  for (const w of ['읽기 전용', KEY, '`Bash`', '막지 못한다']) assert.ok(bullet.includes(w), w);
});
