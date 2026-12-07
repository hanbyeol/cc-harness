// F199: verify of a feature already passed on the merge-base (checking a fix to it) skips the
// base vacuity runs of its new criteria — they hold on base because the feature is there.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { git, gitRepo, writeFiles, commitAll } from './gitfixture.mjs';
import { resolveConfig } from '../lib/config.mjs';
import { verify } from '../lib/verify.mjs';

const contract = {
  id: 'F9', title: 'fixture', security_tier: 'standard', version: 1,
  acceptance_criteria: [
    { id: 'AC-1', criterion: 'holds on base too', check: 'node ok.mjs', new: true },
    { id: 'AC-2', criterion: 'regression guard', check: 'node ok.mjs', new: false },
  ],
  security_criteria: [], error_scenarios: [], out_of_scope: [],
};
const features = (status) => ({ features: [{ id: 'F9', title: 'fixture', status, depends_on: [] }] });

// `main` holds the .harness state with `baseFeatures` as features.json (a string is written
// as-is, null leaves the file out); HEAD is branch `feature` with a small fix on top.
function fixture(baseFeatures) {
  const files = {
    '.harness/config.json': { profile: 'sdlc', base_branch: 'main', verify: { commands: [] } },
    '.harness/contracts/F9.json': contract,
    'ok.mjs': 'process.exit(0);\n',
  };
  if (baseFeatures !== null && typeof baseFeatures !== 'string') files['.harness/features.json'] = baseFeatures;
  const dir = gitRepo(files);
  if (typeof baseFeatures === 'string') {
    git(dir, 'checkout', '-q', 'main');
    fs.writeFileSync(path.join(dir, '.harness', 'features.json'), baseFeatures);
    commitAll(dir, 'raw features.json');
    git(dir, 'checkout', '-q', 'feature');
    git(dir, 'merge', '-q', '--ff-only', 'main');
  }
  writeFiles(dir, { 'fix.mjs': 'export const fixed = true;\n' });
  return dir;
}
const cfg = () => resolveConfig({ base_branch: 'main', verify: { commands: [] }, budget: { step_timeout_sec: 30 } });
const run = (dir) => verify({ root: dir, featureId: 'F9', base: 'main', config: cfg() });
const byId = (r) => Object.fromEntries(r.criteria.map((c) => [c.id, [c.pass, c.vacuous]]));

test('F199 AC-1 a feature passed on the merge-base: new criteria are not vacuous, verify passes, a warning says so', async () => {
  const r = await run(fixture(features('passed')));
  assert.deepEqual(byId(r), { 'AC-1': [true, false], 'AC-2': [true, false] });
  assert.equal(r.pass, true, JSON.stringify(r, null, 2));
  assert.ok(r.warnings.some((w) => w.includes('vacuity skipped') && w.includes('F9')), JSON.stringify(r.warnings));
});

test('F199 AC-2 a feature not passed on the merge-base keeps the vacuity check', async () => {
  for (const status of ['approved', 'in_progress']) {
    const r = await run(fixture(features(status)));
    assert.deepEqual(byId(r), { 'AC-1': [false, true], 'AC-2': [true, false] }, status);
    assert.equal(r.pass, false, status);
    assert.ok(!r.warnings.some((w) => w.includes('vacuity skipped')), status);
  }
  // passed only in the working tree, not on the merge-base: still checked
  const dir = fixture(features('in_progress'));
  writeFiles(dir, { '.harness/features.json': JSON.stringify(features('passed'), null, 2) });
  const r = await run(dir);
  assert.deepEqual(byId(r)['AC-1'], [false, true]);
  assert.equal(r.pass, false);
});

test('F199 ES-1 no, unreadable or entry-less features.json on the merge-base: vacuity is checked, no throw', async () => {
  const cases = {
    missing: null,
    unreadable: '{ not json',
    'no entry': { features: [{ id: 'F8', title: 'other', status: 'passed', depends_on: [] }] },
    'not a list': { features: 'F9' },
  };
  for (const [name, base] of Object.entries(cases)) {
    const r = await run(fixture(base));
    assert.deepEqual(byId(r)['AC-1'], [false, true], name);
    assert.ok(!r.warnings.some((w) => w.includes('vacuity skipped')), name);
  }
});
