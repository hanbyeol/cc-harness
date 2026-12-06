// F194: the SessionStart hook (`harness status --brief`) upgrades an initialized project on its
// own: an outdated AGENTS.md block is rewritten, a block left in CLAUDE.md is moved, a CLAUDE.md
// left with only what the harness wrote is removed, and the skill copies `harness setup` recorded
// in .agents/skills/.cc-harness.json are refreshed. Failures never break the hook.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { REPO, harness, readJson, realTmpdir, writeJson } from './helpers.mjs';
import { harnessVersion, renderBlock } from '../lib/claudemd.mjs';

const VERSION = harnessVersion();
const END = '<!-- cc-harness:end -->';
const OLD_BLOCK = `<!-- cc-harness:begin v2.0.1 profile=sdlc -->\nstale managed text\n${END}`;
const V1_BLOCK = `<!-- cc-harness:begin -->\n## Workflow — v1\nold rules\n${END}`;
const PAST = new Date('2020-01-01T00:00:00Z');
const UPGRADED = `upgraded AGENTS.md block (v2.0.1 → v${VERSION}) — commit the change`;
const MOVED = 'moved the cc-harness block from CLAUDE.md to AGENTS.md — commit the change';
const REMOVED = 'removed CLAUDE.md (only the @AGENTS.md import; Claude Code reads AGENTS.md)';
const MISSING = 'AGENTS.md block missing — run harness agents-md';
const agents = (dir) => path.join(dir, 'AGENTS.md');
const claude = (dir) => path.join(dir, 'CLAUDE.md');
const text = (f) => fs.readFileSync(f, 'utf8');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');

// An initialized project in a directory spelled as fs.realpathSync.native spells it.
function initialized() {
  const dir = realTmpdir();
  const r = harness(['init'], { cwd: dir });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return dir;
}

function brief(dir) {
  const r = harness(['status', '--brief'], { cwd: dir });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return r.stdout.replace(/\n$/, '').split('\n');
}

// A file's bytes and mtime, to show it was not written (null: it does not exist).
function snapshot(file) {
  if (!fs.existsSync(file)) return null;
  fs.utimesSync(file, PAST, PAST);
  return { bytes: fs.readFileSync(file), mtime: fs.statSync(file).mtimeMs };
}
function assertKept(file, snap, label) {
  if (snap === null) { assert.equal(fs.existsSync(file), false, `${label}: not created`); return; }
  assert.deepEqual(fs.readFileSync(file), snap.bytes, `${label}: bytes`);
  assert.equal(fs.statSync(file).mtimeMs, snap.mtime, `${label}: mtime`);
}

// ---------- AC-1 ----------
test('F194 AC-1 status --brief rewrites an outdated AGENTS.md block, says so once, and writes nothing on the next run', () => {
  for (const eol of ['\n', '\r\n']) {
    const dir = initialized();
    const mine = `# Agents${eol}${eol}my rules${eol}${eol}`;
    fs.writeFileSync(agents(dir), `${mine}${OLD_BLOCK.replace(/\n/g, eol)}${eol}tail${eol}`);
    const lines = brief(dir);
    assert.ok(lines.includes(UPGRADED), lines.join('\n'));
    assert.ok(!lines.some((l) => l.startsWith('AGENTS.md block outdated')), lines.join('\n'));
    assert.equal(text(agents(dir)), `${mine}${renderBlock().replace(/\n/g, eol)}${eol}tail${eol}`, JSON.stringify(eol));
    // The next session finds the block current: no line, no write.
    const snap = snapshot(agents(dir));
    const again = brief(dir);
    assert.ok(!again.some((l) => l.startsWith('upgraded')), again.join('\n'));
    assert.deepEqual(again, ['harness: no features']);
    assertKept(agents(dir), snap, 'AGENTS.md');
  }
});

test('F194 AC-1 an unversioned (v1) block in AGENTS.md is upgraded too', () => {
  const dir = initialized();
  fs.writeFileSync(agents(dir), `# A\n\n${V1_BLOCK}\n`);
  const lines = brief(dir);
  assert.ok(lines.includes(`upgraded AGENTS.md block (unversioned → v${VERSION}) — commit the change`), lines.join('\n'));
  assert.equal(text(agents(dir)), `# A\n\n${renderBlock()}\n`);
});

// ---------- AC-2 ----------
test('F194 AC-2 status --brief moves a block left in CLAUDE.md to AGENTS.md and keeps the user content of CLAUDE.md', () => {
  const dir = initialized();
  fs.rmSync(agents(dir));
  fs.writeFileSync(claude(dir), `# Mine\n\nmy notes\n\n${OLD_BLOCK}\n\nmore notes\n`);
  const lines = brief(dir);
  assert.ok(lines.includes(MOVED), lines.join('\n'));
  assert.ok(!lines.includes(REMOVED), lines.join('\n'));
  assert.ok(!lines.includes(MISSING), lines.join('\n'));
  assert.equal(text(claude(dir)), '# Mine\n\nmy notes\n\n@AGENTS.md\n\nmore notes\n');
  assert.equal(text(agents(dir)), `# ${path.basename(dir)}\n\n${renderBlock()}\n`);
  // Moved once: the next run changes nothing.
  const c = snapshot(claude(dir));
  const a = snapshot(agents(dir));
  assert.deepEqual(brief(dir), ['harness: no features']);
  assertKept(claude(dir), c, 'CLAUDE.md');
  assertKept(agents(dir), a, 'AGENTS.md');
});

test('F194 AC-2 a block in CLAUDE.md is moved next to an outdated AGENTS.md block, which is upgraded', () => {
  const dir = initialized();
  fs.writeFileSync(agents(dir), `# A\n\n${OLD_BLOCK}\n`);
  fs.writeFileSync(claude(dir), `# Mine\n\n${V1_BLOCK}\n\nnotes\n`);
  const lines = brief(dir);
  assert.ok(lines.includes(UPGRADED), lines.join('\n'));
  assert.ok(lines.includes(MOVED), lines.join('\n'));
  assert.equal(text(claude(dir)), '# Mine\n\n@AGENTS.md\n\nnotes\n');
  assert.equal(text(agents(dir)), `# A\n\n${renderBlock()}\n`);
});

// ---------- AC-3 ----------
test('F194 AC-3 status --brief removes a CLAUDE.md left with only the harness-written lines', () => {
  const name = (dir) => path.basename(dir);
  const cases = [
    // F62 wrote '# <dir>' and the block; after the move only the import is left.
    ['moved', (dir) => `# ${name(dir)}\n\n${OLD_BLOCK}\n`, true],
    ['F192 created', () => '@AGENTS.md\n', false],
    ['crlf', (dir) => `# ${name(dir)}\r\n\r\n@AGENTS.md\r\n`, false],
    ['blank lines', (dir) => `\n# ${name(dir)}\n\n\n@AGENTS.md\n\n`, false],
  ];
  for (const [label, content, moved] of cases) {
    const dir = initialized();
    if (moved) fs.rmSync(agents(dir));
    fs.writeFileSync(claude(dir), content(dir));
    const lines = brief(dir);
    assert.ok(lines.includes(REMOVED), `${label}: ${lines.join('\n')}`);
    assert.equal(lines.includes(MOVED), moved, `${label}: ${lines.join('\n')}`);
    assert.equal(fs.existsSync(claude(dir)), false, label);
    assert.ok(text(agents(dir)).includes(renderBlock()), label);
    assert.deepEqual(brief(dir), ['harness: no features'], `${label}: second run`);
  }
});

test('F194 AC-3 a CLAUDE.md with any other line is kept', () => {
  const cases = [
    (dir) => `# ${path.basename(dir)}\n\n@AGENTS.md\nmy note\n`,
    () => '# Another title\n\n@AGENTS.md\n',
    (dir) => `# ${path.basename(dir)}\n# ${path.basename(dir)}\n\n@AGENTS.md\n`,
    (dir) => `## ${path.basename(dir)}\n\n@AGENTS.md\n`,
    (dir) => `# ${path.basename(dir)}\n\n${OLD_BLOCK}\n\nmine\n`,
  ];
  for (const content of cases) {
    const dir = initialized();
    const input = content(dir);
    fs.writeFileSync(claude(dir), input);
    const lines = brief(dir);
    assert.ok(!lines.includes(REMOVED), `${JSON.stringify(input)}: ${lines.join('\n')}`);
    assert.ok(fs.existsSync(claude(dir)), JSON.stringify(input));
    const r = harness(['agents-md'], { cwd: dir });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(!r.stdout.includes('removed CLAUDE.md'), r.stdout);
    assert.ok(fs.existsSync(claude(dir)), JSON.stringify(input));
  }
});

test('F194 AC-3 harness agents-md removes a CLAUDE.md left with only the harness-written lines', () => {
  for (const content of [(dir) => `# ${path.basename(dir)}\n\n${OLD_BLOCK}\n`, () => '@AGENTS.md\n']) {
    const dir = realTmpdir();
    fs.writeFileSync(claude(dir), content(dir));
    const r = harness(['agents-md'], { cwd: dir });
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.includes(REMOVED), r.stdout);
    assert.equal(fs.existsSync(claude(dir)), false);
    assert.ok(text(agents(dir)).includes(renderBlock()));
    const check = harness(['agents-md', '--check'], { cwd: dir });
    assert.equal(check.code, 0, check.stdout + check.stderr);
  }
});

// ---------- AC-4 ----------
const manifestFile = (dir) => path.join(dir, '.agents', 'skills', '.cc-harness.json');

test('F194 AC-4 status --brief refreshes the recorded skill copies and keeps the ones changed locally', () => {
  const dir = initialized();
  const s = harness(['setup', 'cursor'], { cwd: dir });
  assert.equal(s.code, 0, s.stdout + s.stderr);
  const stale = '.agents/skills/spec/SKILL.md';
  const edited = '.agents/skills/plan/SKILL.md';
  const pkg = (rel) => fs.readFileSync(path.join(REPO, 'skills', ...rel.split('/').slice(2)));
  // A copy of an older package version (recorded) and a copy the user edited (not recorded).
  const old = Buffer.from('# spec skill of an older version\n');
  fs.writeFileSync(path.join(dir, stale), old);
  const manifest = readJson(manifestFile(dir));
  manifest.files[stale] = sha(old);
  writeJson(manifestFile(dir), manifest);
  fs.writeFileSync(path.join(dir, edited), 'my own plan skill\n');
  const lines = brief(dir);
  assert.ok(lines.includes('upgraded .agents/skills: 1 updated'), lines.join('\n'));
  assert.ok(lines.includes(`kept ${edited}: changed locally`), lines.join('\n'));
  assert.deepEqual(fs.readFileSync(path.join(dir, stale)), pkg(stale));
  assert.equal(readJson(manifestFile(dir)).files[stale], sha(pkg(stale)));
  assert.equal(text(path.join(dir, edited)), 'my own plan skill\n');
  // Nothing left to update on the next run; the edited copy is still kept.
  const again = brief(dir);
  assert.ok(!again.some((l) => l.startsWith('upgraded')), again.join('\n'));
  assert.ok(again.includes(`kept ${edited}: changed locally`), again.join('\n'));
});

test('F194 AC-4 without the record, status --brief does not create .agents/', () => {
  const dir = initialized();
  const lines = brief(dir);
  assert.deepEqual(lines, ['harness: no features']);
  assert.equal(fs.existsSync(path.join(dir, '.agents')), false);
  // Contrast: with the record, a stale copy is refreshed.
  assert.equal(harness(['setup', 'cursor'], { cwd: dir }).code, 0);
  const file = path.join(dir, '.agents', 'skills', 'fix', 'SKILL.md');
  fs.writeFileSync(file, 'old\n');
  const manifest = readJson(manifestFile(dir));
  manifest.files['.agents/skills/fix/SKILL.md'] = sha(Buffer.from('old\n'));
  writeJson(manifestFile(dir), manifest);
  assert.ok(brief(dir).includes('upgraded .agents/skills: 1 updated'));
  assert.deepEqual(fs.readFileSync(file), fs.readFileSync(path.join(REPO, 'skills', 'fix', 'SKILL.md')));
});

// ---------- AC-5 ----------
test('F194 AC-5 without a block anywhere status --brief only reports it and creates no file; an outdated block is upgraded', () => {
  const dir = initialized();
  fs.rmSync(agents(dir));
  for (const content of [null, `# ${path.basename(dir)}\n\n@AGENTS.md\n`, '# notes\n']) {
    if (content !== null) fs.writeFileSync(claude(dir), content);
    const c = snapshot(claude(dir));
    assert.deepEqual(brief(dir), ['harness: no features', MISSING], JSON.stringify(content));
    assert.equal(fs.existsSync(agents(dir)), false, JSON.stringify(content));
    assertKept(claude(dir), c, `CLAUDE.md ${JSON.stringify(content)}`);
  }
  // Contrast: an outdated block is upgraded, not reported as missing.
  const old = initialized();
  fs.writeFileSync(agents(old), `# A\n\n${OLD_BLOCK}\n`);
  const lines = brief(old);
  assert.ok(lines.includes(UPGRADED), lines.join('\n'));
  assert.ok(!lines.includes(MISSING), lines.join('\n'));
});

// ---------- AC-6 ----------
test('F194 AC-6 SPEC §4.1 and the AGENTS.md decision describe the automatic upgrade and that CLAUDE.md is not created', () => {
  const spec = text(path.join(REPO, 'docs', 'SPEC.md'));
  const sec = spec.slice(spec.indexOf('### 4.1 '), spec.indexOf('### 4.2 '));
  const decision = text(path.join(REPO, 'docs', 'DECISIONS', '2026-12-06-agents-md.md'));
  for (const [name, doc] of [['SPEC §4.1', sec], ['decision', decision]]) {
    for (const s of ['status --brief', 'removed CLAUDE.md', 'commit the change', 'upgraded AGENTS.md block', 'upgraded .agents/skills']) {
      assert.ok(doc.includes(s), `${name}: ${s}`);
    }
    assert.match(doc, /CLAUDE\.md[^\n]*만들지 않는다/, `${name}: CLAUDE.md is not created`);
  }
});

// ---------- ES-1 ----------
function link(dir, name, content) {
  const target = path.join(realTmpdir(), 'elsewhere.md');
  fs.writeFileSync(target, content);
  try { fs.symlinkSync(target, path.join(dir, name)); } catch { return null; }
  return target;
}

function assertBriefShape(lines, expected) {
  assert.equal(lines[0], 'harness: no features', lines.join('\n'));
  assert.equal(lines.at(-1), 'reply in: ko', lines.join('\n'));
  assert.ok(lines.includes(expected), lines.join('\n'));
  assert.equal(lines.filter((l) => l.includes('cannot upgrade')).length, 1, lines.join('\n'));
}

function withLanguage(dir) {
  const cfg = path.join(dir, '.harness', 'config.json');
  writeJson(cfg, { ...readJson(cfg), language: 'ko' });
  return dir;
}

test('F194 ES-1 a symbolic-link AGENTS.md or CLAUDE.md: one cannot-upgrade line, exit 0, no file changed', (t) => {
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const dir = withLanguage(initialized());
    fs.rmSync(path.join(dir, name), { force: true });
    const target = link(dir, name, `# linked\n\n${OLD_BLOCK}\n`);
    if (!target) { t.diagnostic('symbolic links cannot be created here; nothing to test'); return; }
    const other = name === 'AGENTS.md' ? claude(dir) : agents(dir);
    fs.writeFileSync(other, name === 'AGENTS.md' ? `# C\n\n${OLD_BLOCK}\n` : `# A\n\n${OLD_BLOCK}\n`);
    const o = snapshot(other);
    const before = fs.readFileSync(target);
    assertBriefShape(brief(dir), `${name}: cannot upgrade (symbolic link) — run harness agents-md`);
    assert.ok(fs.lstatSync(path.join(dir, name)).isSymbolicLink());
    assert.deepEqual(fs.readFileSync(target), before);
    assertKept(other, o, `${name}: the other file`);
  }
});

test('F194 ES-1 broken block markers in AGENTS.md or CLAUDE.md: one cannot-upgrade line, exit 0, no file changed', () => {
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    for (const broken of [`# x\n<!-- cc-harness:begin v2.0.1 profile=sdlc -->\nno end\n`, `# x\n${OLD_BLOCK}\n\n${OLD_BLOCK}\n`]) {
      const dir = withLanguage(initialized());
      const file = path.join(dir, name);
      const other = name === 'AGENTS.md' ? claude(dir) : agents(dir);
      fs.writeFileSync(file, broken);
      fs.writeFileSync(other, name === 'AGENTS.md' ? `# C\n\n${OLD_BLOCK}\n` : `# A\n\n${OLD_BLOCK}\n`);
      const f = snapshot(file);
      const o = snapshot(other);
      assertBriefShape(brief(dir), `${name}: cannot upgrade (broken block markers) — run harness agents-md`);
      assertKept(file, f, name);
      assertKept(other, o, `${name}: the other file`);
    }
  }
});

test('F194 ES-1 a failing write: one cannot-upgrade line, exit 0, files unchanged, and the next run finishes', (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) { t.diagnostic('directory permissions do not apply here'); return; }
  for (const which of ['AGENTS.md', 'CLAUDE.md']) {
    const dir = withLanguage(initialized());
    // AGENTS.md: an outdated block to rewrite. CLAUDE.md: AGENTS.md is current, only CLAUDE.md is written.
    fs.writeFileSync(agents(dir), `# A\n\n${which === 'AGENTS.md' ? OLD_BLOCK : renderBlock({ language: 'ko' })}\n`);
    fs.writeFileSync(claude(dir), `# Mine\n\n${OLD_BLOCK}\n\nnotes\n`);
    const a = snapshot(agents(dir));
    const c = snapshot(claude(dir));
    const mode = fs.statSync(dir).mode & 0o7777;
    fs.chmodSync(dir, 0o555);
    try {
      const lines = brief(dir);
      assertBriefShape(lines, lines.find((l) => l.startsWith(`${which}: cannot upgrade (write failed`)) ?? `${which}: cannot upgrade (write failed …)`);
      assert.ok(lines.find((l) => l.startsWith(`${which}: cannot upgrade (write failed`)).endsWith(') — run harness agents-md'), lines.join('\n'));
      assertKept(agents(dir), a, `${which}: AGENTS.md`);
      assertKept(claude(dir), c, `${which}: CLAUDE.md`);
    } finally {
      fs.chmodSync(dir, mode);
    }
    const lines = brief(dir);
    assert.ok(lines.includes(MOVED), lines.join('\n'));
    assert.equal(text(claude(dir)), '# Mine\n\n@AGENTS.md\n\nnotes\n');
    assert.ok(text(agents(dir)).includes(renderBlock({ language: 'ko' })));
  }
});

// ---------- ES-2 ----------
test('F194 ES-2 in a directory that is not initialized status --brief writes no AGENTS.md, CLAUDE.md or .agents/', () => {
  const fixture = (dir) => {
    fs.writeFileSync(agents(dir), `# A\n\n${OLD_BLOCK}\n`);
    fs.writeFileSync(claude(dir), `# ${path.basename(dir)}\n\n${V1_BLOCK}\n`);
    const skill = path.join(dir, '.agents', 'skills', 'fix', 'SKILL.md');
    fs.mkdirSync(path.dirname(skill), { recursive: true });
    fs.writeFileSync(skill, 'old\n');
    writeJson(manifestFile(dir), { files: { '.agents/skills/fix/SKILL.md': sha(Buffer.from('old\n')) } });
    return [agents(dir), claude(dir), skill, manifestFile(dir)];
  };
  const dir = realTmpdir();
  const files = fixture(dir);
  const snaps = files.map(snapshot);
  const r = harness(['status', '--brief'], { cwd: dir });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(r.stdout, '');
  files.forEach((f, i) => assertKept(f, snaps[i], path.basename(f)));
  assert.deepEqual(fs.readdirSync(dir).sort(), ['.agents', 'AGENTS.md', 'CLAUDE.md']);
  // Contrast: the same files in an initialized project are upgraded.
  const init = initialized();
  const initFiles = fixture(init);
  const lines = brief(init);
  assert.ok(lines.includes(UPGRADED), lines.join('\n'));
  assert.ok(lines.includes(MOVED), lines.join('\n'));
  assert.ok(lines.includes(REMOVED), lines.join('\n'));
  assert.ok(lines.includes('upgraded .agents/skills: 1 updated'), lines.join('\n'));
  assert.equal(fs.existsSync(initFiles[1]), false);
});
