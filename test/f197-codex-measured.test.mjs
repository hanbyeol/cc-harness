import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, tmpdir, writeJson } from './helpers.mjs';
import { resolveConfig } from '../lib/config.mjs';
import { getAdapter, missingFlags } from '../lib/adapters/index.mjs';
import doctor, { diagnose } from '../lib/commands/doctor.mjs';

const HELP_DIR = path.join(REPO, 'test', 'fixtures', 'help');
const help = (f) => fs.readFileSync(path.join(HELP_DIR, f), 'utf8');
const CLAUDE_HELP = help('claude-2.1.314.txt');
// `codex exec --help` of codex-cli 0.174.0, measured on 2026-12-07.
const CODEX_HELP = help('codex-0.174.0.txt');

const fixtureProbe = (helps) => async (adapter) => (helps[adapter.name] === undefined
  ? { installed: false, version: null, help: null }
  : { installed: true, version: `${adapter.name} fixture`, help: helps[adapter.name] });

test('F197 AC-1 every flag the codex adapter passes is in the measured codex-cli 0.174.0 help', () => {
  const codex = getAdapter('codex');
  assert.match(CODEX_HELP, /^Usage: codex exec \[OPTIONS\] \[PROMPT\]/m);
  // the prompt is read from stdin when it is `-`
  assert.match(CODEX_HELP, /if `-` is used\),\s+instructions are read from stdin/);
  for (const opts of [{ readOnly: false }, { readOnly: true }, { readOnly: false, model: 'm' }, { readOnly: true, model: 'm' }]) {
    const required = codex.requiredFlags(opts);
    assert.ok(required.length > 0, JSON.stringify(opts));
    assert.deepEqual(missingFlags(CODEX_HELP, required), [], JSON.stringify(opts));
  }
});

test('F197 AC-2 the codex adapter is not experimental: no doctor warning, no (experimental) on its CLI line', async () => {
  assert.ok(!getAdapter('codex').experimental);
  const config = resolveConfig({ roles: { builder: 'claude', evaluator: 'codex', 'security-reviewer': 'claude' } });
  const report = await diagnose({ config, probe: fixtureProbe({ claude: CLAUDE_HELP, codex: CODEX_HELP }) });
  assert.equal(report.ok, true, JSON.stringify(report.roles));
  assert.equal(report.clis.find((c) => c.name === 'codex').installed, true);
  assert.deepEqual(report.warnings.filter((w) => /experimental/.test(w)), []);

  const dir = tmpdir();
  writeJson(path.join(dir, '.harness', 'config.json'), { roles: { builder: 'claude', evaluator: 'codex', 'security-reviewer': 'claude' } });
  writeJson(path.join(dir, '.harness', 'features.json'), { features: [] });
  const lines = [];
  const code = await doctor({ root: dir, args: [], out: (s) => lines.push(s), err: (s) => lines.push(s),
    probe: fixtureProbe({ claude: CLAUDE_HELP, codex: CODEX_HELP }) });
  assert.equal(code, 0, lines.join('\n'));
  const codexLine = lines.join('\n').split('\n').find((l) => /^\s+codex\s/.test(l));
  assert.ok(codexLine, lines.join('\n'));
  assert.doesNotMatch(codexLine, /experimental/);
  assert.doesNotMatch(lines.join('\n'), /experimental/);
});
