// F195: the cc-harness package repository itself (root package.json named 'cc-harness' and a root
// templates/claude-block.md) keeps the managed block in CLAUDE.md, as before F192: its AGENTS.md is
// the workflow document shipped to Gemini, Codex and Cursor users, and a block there would repeat
// the rules. Every other project keeps the block in AGENTS.md.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, harness, realTmpdir } from './helpers.mjs';
import { blockStatus, findBlock, harnessVersion, renderBlock } from '../lib/claudemd.mjs';

const VERSION = harnessVersion();
const BEGIN = '<!-- cc-harness:begin';
const OLD_BLOCK = '<!-- cc-harness:begin v2.0.1 profile=sdlc -->\nstale managed text\n<!-- cc-harness:end -->';
const agents = (dir) => path.join(dir, 'AGENTS.md');
const claude = (dir) => path.join(dir, 'CLAUDE.md');
const text = (f) => fs.readFileSync(f, 'utf8');
const PAST = new Date('2020-01-01T00:00:00Z');

// A directory that looks like the package repository: package.json named `name` (raw text when a
// string is given) and, when `template` is set, templates/claude-block.md.
function project({ name = 'cc-harness', raw, template = true, init = false } = {}) {
  const dir = realTmpdir();
  fs.writeFileSync(path.join(dir, 'package.json'), raw ?? `${JSON.stringify({ name, version: '0.0.0' }, null, 2)}\n`);
  if (template) {
    fs.mkdirSync(path.join(dir, 'templates'));
    fs.writeFileSync(path.join(dir, 'templates', 'claude-block.md'), 'template of the package\n');
  }
  if (init) {
    const r = harness(['init'], { cwd: dir });
    assert.equal(r.code, 0, r.stdout + r.stderr);
  }
  return dir;
}

function run(args, dir) {
  const r = harness(args, { cwd: dir });
  assert.ok(!/\n\s+at /.test(r.stderr), `no stack trace: ${r.stderr}`);
  return r;
}

const hasImportLine = (s) => s.split(/\r?\n/).some((l) => /^@(?:\.\/)?AGENTS\.md\s*$/.test(l));

// ---------- AC-1 ----------
test('F195 AC-1 agents-md in the package repository writes the block into CLAUDE.md and removes it from AGENTS.md', () => {
  const dir = project();
  const before = '# Agents\n\nshipped workflow\n\n';
  const after = '\n\n## Tail\nuser text after, no newline';
  fs.writeFileSync(agents(dir), `${before}${OLD_BLOCK}${after}`);
  fs.writeFileSync(claude(dir), '# Package\n\nnotes\n');
  const r = run(['agents-md'], dir);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /cc-harness block .*CLAUDE\.md|CLAUDE\.md with the cc-harness block/, r.stdout);
  assert.ok(!/block[^\n]*to AGENTS\.md|block in AGENTS\.md|AGENTS\.md with the cc-harness block/.test(r.stdout), r.stdout);
  // AGENTS.md: the block is gone, every byte outside it is kept.
  assert.equal(text(agents(dir)), `${before}${after}`);
  // CLAUDE.md: the current block, the user's lines, no import line.
  const c = text(claude(dir));
  assert.ok(c.includes(renderBlock({})), c);
  assert.ok(c.startsWith('# Package\n') && c.includes('\nnotes\n'), c);
  assert.ok(!hasImportLine(c), c);
  // A second run writes nothing.
  for (const f of [agents(dir), claude(dir)]) fs.utimesSync(f, PAST, PAST);
  const again = run(['agents-md'], dir);
  assert.equal(again.code, 0, again.stdout + again.stderr);
  assert.match(again.stdout, /CLAUDE\.md block already current/, again.stdout);
  for (const f of [agents(dir), claude(dir)]) assert.equal(fs.statSync(f).mtimeMs, PAST.getTime(), f);

  // A CLAUDE.md with only what F192 wrote ('# <title>' and '@AGENTS.md') is not removed here.
  const only = project();
  fs.writeFileSync(claude(only), `# ${path.basename(only)}\n\n@AGENTS.md\n`);
  const r2 = run(['agents-md'], only);
  assert.equal(r2.code, 0, r2.stdout + r2.stderr);
  assert.ok(fs.existsSync(claude(only)), 'CLAUDE.md kept');
  assert.ok(text(claude(only)).includes(renderBlock({})));
  assert.ok(!r2.stdout.includes('removed CLAUDE.md'), r2.stdout);
  assert.equal(fs.existsSync(agents(only)), false, 'AGENTS.md not created');

  // No CLAUDE.md: it is created with the block, without the import line.
  const none = project();
  const r3 = run(['agents-md'], none);
  assert.equal(r3.code, 0, r3.stdout + r3.stderr);
  assert.ok(text(claude(none)).includes(renderBlock({})));
  assert.ok(!hasImportLine(text(claude(none))));
  assert.equal(fs.existsSync(agents(none)), false, 'AGENTS.md not created');
});

// ---------- AC-2 ----------
test('F195 AC-2 --check, doctor and status --brief judge the CLAUDE.md block in the package repository', () => {
  const dir = project({ init: true });
  assert.ok(findBlock(fs.readFileSync(claude(dir))), 'init wrote the block into CLAUDE.md');
  assert.equal(fs.existsSync(agents(dir)), false, 'init did not create AGENTS.md');
  fs.writeFileSync(agents(dir), '# Agents\n\nshipped workflow\n');
  const check = run(['agents-md', '--check'], dir);
  assert.equal(check.code, 0, check.stdout + check.stderr);
  assert.match(check.stdout, /CLAUDE\.md block is current/, check.stdout);
  const doc = run(['doctor'], dir);
  assert.match(doc.stdout, /^CLAUDE\.md block: current \(v/m, doc.stdout);
  const brief = run(['status', '--brief'], dir);
  assert.equal(brief.code, 0, brief.stdout + brief.stderr);
  assert.ok(!/block|AGENTS\.md|CLAUDE\.md/.test(brief.stdout), brief.stdout);

  // A stale CLAUDE.md block is upgraded in CLAUDE.md, not moved to AGENTS.md.
  const c = text(claude(dir));
  const found = findBlock(fs.readFileSync(claude(dir)));
  fs.writeFileSync(claude(dir), `${c.slice(0, found.start)}${OLD_BLOCK}${c.slice(found.end)}`);
  assert.equal(run(['agents-md', '--check'], dir).code, 1);
  assert.match(run(['doctor'], dir).stdout, /^CLAUDE\.md block: outdated \(v2\.0\.1\) — run harness agents-md$/m);
  const up = run(['status', '--brief'], dir);
  assert.equal(up.code, 0, up.stdout + up.stderr);
  assert.ok(up.stdout.split('\n').includes(`upgraded CLAUDE.md block (v2.0.1 → v${VERSION}) — commit the change`), up.stdout);
  assert.ok(!up.stdout.includes('AGENTS.md'), up.stdout);
  assert.equal(text(agents(dir)), '# Agents\n\nshipped workflow\n');
  assert.ok(text(claude(dir)).includes(renderBlock({})));
  assert.equal(run(['agents-md', '--check'], dir).code, 0);

  // A block left in AGENTS.md fails --check and is moved back into CLAUDE.md by status --brief.
  fs.writeFileSync(agents(dir), `# Agents\n\n${OLD_BLOCK}\n`);
  const bad = run(['agents-md', '--check'], dir);
  assert.equal(bad.code, 1, bad.stdout);
  assert.match(bad.stdout, /AGENTS\.md/, bad.stdout);
  const moved = run(['status', '--brief'], dir);
  assert.ok(moved.stdout.includes('AGENTS.md'), moved.stdout);
  assert.ok(!text(agents(dir)).includes(BEGIN));
  assert.equal(run(['agents-md', '--check'], dir).code, 0);
});

// ---------- AC-3 ----------
test('F195 AC-3 this repository keeps its block in CLAUDE.md, AGENTS.md has none and one Language heading', () => {
  const a = text(path.join(REPO, 'AGENTS.md'));
  assert.ok(!a.includes(BEGIN), 'AGENTS.md has no managed block');
  assert.equal(a.split(/\r?\n/).filter((l) => l === '## Language').length, 1);
  const buf = fs.readFileSync(path.join(REPO, 'CLAUDE.md'));
  assert.ok(findBlock(buf), 'CLAUDE.md has the block');
  const s = blockStatus(REPO);
  assert.equal(s.state, 'current', s.reason);
  assert.match(s.reason, /^CLAUDE\.md /);
  assert.ok(!hasImportLine(buf.toString('utf8')), 'CLAUDE.md does not import AGENTS.md');
  const r = harness(['agents-md', '--check'], { cwd: REPO });
  assert.equal(r.code, 0, r.stdout + r.stderr);
});

// ---------- AC-4 ----------
test('F195 AC-4 only name cc-harness plus templates/claude-block.md is the package repository', () => {
  const cases = [
    ['name cc-harness, no template', project({ template: false }), 'AGENTS.md'],
    ['template, other name', project({ name: 'other' }), 'AGENTS.md'],
    ['template, no name', project({ raw: '{"version": "1.0.0"}\n' }), 'AGENTS.md'],
    ['package repository', project(), 'CLAUDE.md'],
  ];
  for (const [label, dir, file] of cases) {
    if (file === 'AGENTS.md') fs.writeFileSync(claude(dir), '# Mine\n\nnotes\n');
    const r = run(['agents-md'], dir);
    assert.equal(r.code, 0, `${label}: ${r.stdout}${r.stderr}`);
    const other = file === 'AGENTS.md' ? 'CLAUDE.md' : 'AGENTS.md';
    assert.ok(text(path.join(dir, file)).includes(renderBlock({})), `${label}: block in ${file}`);
    const o = path.join(dir, other);
    assert.ok(!fs.existsSync(o) || !text(o).includes(BEGIN), `${label}: no block in ${other}`);
    if (file === 'AGENTS.md') assert.ok(hasImportLine(text(claude(dir))), `${label}: CLAUDE.md imports AGENTS.md`);
    assert.equal(run(['agents-md', '--check'], dir).code, 0, label);
  }
});

// ---------- AC-5 ----------
test('F195 AC-5 SPEC §4.1 describes the package repository exception', () => {
  const spec = text(path.join(REPO, 'docs/SPEC.md'));
  const sec = spec.slice(spec.indexOf('### 4.1 '), spec.indexOf('### 4.2 '));
  assert.ok(sec.includes('F195'), 'SPEC §4.1: F195');
  const at = sec.indexOf('F195');
  const para = sec.slice(sec.lastIndexOf('\n', at), sec.indexOf('\n', at));
  for (const s of ['templates/claude-block.md', 'package.json', '`cc-harness`', 'CLAUDE.md', 'AGENTS.md']) assert.ok(para.includes(s), `SPEC §4.1 F195: ${s}`);
});

// ---------- ES-1 ----------
test('F195 ES-1 a package.json that is not JSON is not the package repository', () => {
  const dir = project({ raw: '{ "name": "cc-harness", broken' });
  fs.writeFileSync(claude(dir), '# Mine\n\nnotes\n');
  const r = run(['agents-md'], dir);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(text(agents(dir)).includes(renderBlock({})), 'block in AGENTS.md');
  assert.ok(!text(claude(dir)).includes(BEGIN));
  assert.ok(hasImportLine(text(claude(dir))));
  const c = run(['agents-md', '--check'], dir);
  assert.equal(c.code, 0, c.stdout + c.stderr);
  assert.match(c.stdout, /^AGENTS\.md block is current/, c.stdout);
  // Contrast: the same directory with a valid package.json is the package repository.
  fs.writeFileSync(path.join(dir, 'package.json'), '{"name": "cc-harness"}\n');
  assert.equal(run(['agents-md', '--check'], dir).code, 1);
});
