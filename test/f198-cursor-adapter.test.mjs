import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, tmpdir } from './helpers.mjs';
import { resolveConfig } from '../lib/config.mjs';
import { ADAPTER_NAMES, getAdapter, missingFlags, independence } from '../lib/adapters/index.mjs';
import { diagnose } from '../lib/commands/doctor.mjs';

const FIX = path.join(REPO, 'test', 'fixtures');
const FAKE = path.join(FIX, 'fake-cli.mjs');
const help = (f) => fs.readFileSync(path.join(FIX, 'help', f), 'utf8');
const CLAUDE_HELP = help('claude-2.1.314.txt');
// `cursor-agent --help` of cursor-agent 2026.12.04-3564be9, measured on 2026-12-07.
const CURSOR_HELP = help('cursor-agent-2026.12.04.txt');
const SCHEMA = { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] };
const fake = (mode, arg) => ({ bin: process.execPath, binArgs: arg === undefined ? [FAKE, mode] : [FAKE, mode, arg] });
const fixtureProbe = (helps) => async (adapter) => (helps[adapter.name] === undefined
  ? { installed: false, version: null, help: null }
  : { installed: true, version: `${adapter.name} fixture`, help: helps[adapter.name] });

test('F198 AC-1 cursor adapter: cursor-agent print mode, plan mode read-only, every flag in the measured help', () => {
  assert.ok(ADAPTER_NAMES.includes('cursor'));
  const a = getAdapter('cursor');
  assert.equal(a.name, 'cursor');
  assert.equal(a.bin, 'cursor-agent');
  assert.deepEqual(a.helpArgs, ['--help']);
  assert.deepEqual(a.buildArgs({ readOnly: false }), ['-p', '--force', '--trust', '--output-format', 'json']);
  assert.deepEqual(a.buildArgs({ readOnly: true }), ['-p', '--mode', 'plan', '--trust', '--output-format', 'json']);
  // schema and budget add nothing: cursor-agent has neither flag
  assert.deepEqual(a.buildArgs({ readOnly: false, model: 'gpt-5', schema: SCHEMA, budgetUsd: 1 }),
    ['-p', '--force', '--trust', '--output-format', 'json', '--model', 'gpt-5']);
  assert.deepEqual(a.buildArgs({ readOnly: true, model: 'gpt-5' }),
    ['-p', '--mode', 'plan', '--trust', '--output-format', 'json', '--model', 'gpt-5']);
  for (const opts of [{ readOnly: false }, { readOnly: true }, { readOnly: false, model: 'm' }, { readOnly: true, model: 'm' }]) {
    const required = a.requiredFlags(opts);
    assert.ok(required.length > 0, JSON.stringify(opts));
    assert.deepEqual(missingFlags(CURSOR_HELP, required), [], JSON.stringify(opts));
  }
  // the read-only mode is checked by its value: a help without plan mode lacks it
  assert.ok(a.requiredFlags({ readOnly: true }).includes('--mode=plan'));
  assert.deepEqual(missingFlags(CURSOR_HELP.replace(/"plan"/g, '"x"'), ['--mode=plan']), ['--mode=plan']);
});

test('F198 AC-2 cursor run: prompt on stdin, JSON from the result wrapper, exit 1 is exit_nonzero', async () => {
  const a = getAdapter('cursor');
  const dir = tmpdir();
  // the shape cursor-agent 2026.12.04 printed with --output-format json
  const wrapper = path.join(dir, 'wrapper.json');
  fs.writeFileSync(wrapper, JSON.stringify({
    type: 'result', subtype: 'success', is_error: false, duration_ms: 10568, duration_api_ms: 10568,
    result: '요약.{"ok":true}', session_id: 's', request_id: 'r',
    usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheWriteTokens: 0, reasoningTokens: 1 },
  }));
  const r = await a.run({ prompt: 'x', cwd: REPO, readOnly: true, schema: SCHEMA, timeoutSec: 30, ...fake('print', wrapper) });
  assert.equal(r.ok, true, `${r.error} ${r.detail}`);
  assert.deepEqual(r.json, { ok: true });
  assert.equal(r.text, '요약.{"ok":true}');

  const echo = await a.run({ prompt: 'PROMPT-TEXT\nline 2', cwd: REPO, readOnly: false, model: 'm1', timeoutSec: 30, ...fake('echo-args-wrapper') });
  assert.equal(echo.ok, true, `${echo.error} ${echo.detail}`);
  assert.equal(echo.json.stdin, 'PROMPT-TEXT\nline 2');
  assert.deepEqual(echo.json.argv, a.buildArgs({ readOnly: false, model: 'm1' }));

  const fail = await a.run({ prompt: 'x', cwd: REPO, readOnly: true, timeoutSec: 30, ...fake('print-fail', wrapper) });
  assert.equal(fail.ok, false);
  assert.equal(fail.error, 'exit_nonzero');
});

test('F198 AC-3 roles can be assigned to cursor: config resolves, doctor reports usable and cross-model', async () => {
  const plain = resolveConfig({ roles: { evaluator: 'cursor' } });
  assert.equal(plain.roles.evaluator, 'cursor');
  const withModel = resolveConfig({ roles: { evaluator: { adapter: 'cursor', model: 'gpt-5' } } });
  assert.equal(withModel.roles.evaluator.adapter, 'cursor');

  const config = resolveConfig({ roles: { builder: 'claude', evaluator: { adapter: 'cursor', model: 'gpt-5' }, 'security-reviewer': 'cursor' } });
  const report = await diagnose({ config, probe: fixtureProbe({ claude: CLAUDE_HELP, cursor: CURSOR_HELP }) });
  assert.equal(report.ok, true, JSON.stringify(report.roles));
  for (const role of ['evaluator', 'security-reviewer']) {
    const r = report.roles.find((x) => x.role === role);
    assert.equal(r.adapter, 'cursor', role);
    assert.equal(r.readOnly, true, role);
    assert.equal(r.usable, true, role);
  }
  assert.equal(report.clis.find((c) => c.name === 'cursor').installed, true);
  assert.equal(independence(config.roles, config), 'cross-model');

  assert.throws(() => resolveConfig({ roles: { evaluator: { adapter: 'cursor', effort: 'high' } } }),
    (e) => e.code === 'config_invalid');
});

test('F198 ES-1 cursor-agent not on PATH: adapter_unavailable, no throw', async () => {
  const missing = path.join(tmpdir(), 'no-such-cursor-agent');
  const r = await getAdapter('cursor').run({ prompt: 'x', cwd: REPO, readOnly: true, timeoutSec: 10, bin: missing });
  assert.equal(r.ok, false);
  assert.equal(r.error, 'adapter_unavailable', `${r.error} ${r.detail}`);
});
