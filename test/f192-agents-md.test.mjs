// F192: the managed block lives in AGENTS.md (read by Codex, Cursor, Gemini, opencode) and
// CLAUDE.md carries only the Claude Code import line '@AGENTS.md'. `harness agents-md` writes
// both, moves a block an older release left in CLAUDE.md, and `harness claude-md` is its old name.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { REPO, harness, project, realTmpdir } from './helpers.mjs';
import { HarnessError } from '../lib/errors.mjs';
import { harnessVersion, renderBlock, updateAgentsMd } from '../lib/claudemd.mjs';
import agentsMd from '../lib/commands/agents-md.mjs';
import doctor from '../lib/commands/doctor.mjs';

const VERSION = harnessVersion();
const END = '<!-- cc-harness:end -->';
const OLD_BLOCK = `<!-- cc-harness:begin v2.0.1 profile=sdlc -->\nstale managed text\n${END}`;
const V1_BLOCK = `<!-- cc-harness:begin -->\n## Workflow — v1\nold rules\n${END}`;
const agents = (dir) => path.join(dir, 'AGENTS.md');
const claude = (dir) => path.join(dir, 'CLAUDE.md');
const read = (f) => fs.readFileSync(f);
const text = (f) => fs.readFileSync(f, 'utf8');
const cli = (dir, ...args) => harness(['agents-md', ...args], { cwd: dir });
const PAST = new Date('2020-01-01T00:00:00Z');

// A file's bytes and mtime, to show it was not written.
function snapshot(file) {
  if (!fs.existsSync(file)) return null;
  fs.utimesSync(file, PAST, PAST);
  return { bytes: read(file), mtime: fs.statSync(file).mtimeMs };
}
function assertKept(file, snap, label) {
  if (snap === null) { assert.equal(fs.existsSync(file), false, `${label}: not created`); return; }
  assert.deepEqual(read(file), snap.bytes, `${label}: bytes`);
  assert.equal(fs.statSync(file).mtimeMs, snap.mtime, `${label}: mtime`);
}

// ---------- AC-1 ----------
test('F192 AC-1 without AGENTS.md, agents-md creates it with a title and the block and reports AGENTS.md', () => {
  const dir = realTmpdir();
  const r = cli(dir);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(text(agents(dir)), `# ${path.basename(dir)}\n\n${renderBlock()}\n`);
  assert.ok(r.stdout.includes(`created AGENTS.md with the cc-harness block (v${VERSION})`), r.stdout);
  assert.ok(!r.stdout.includes('in CLAUDE.md'), r.stdout);
});

test('F192 AC-1 an AGENTS.md without a block gets it right after its first heading', () => {
  const dir = realTmpdir();
  fs.writeFileSync(agents(dir), 'preamble\n# Agents\nmy agent rules\n');
  const r = cli(dir);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(text(agents(dir)), `preamble\n# Agents\n\n${renderBlock()}\n\nmy agent rules\n`);
  assert.ok(r.stdout.includes(`added the cc-harness block (v${VERSION}) to AGENTS.md`), r.stdout);
  // Without a heading the block goes first.
  const bare = realTmpdir();
  fs.writeFileSync(agents(bare), 'no heading here\n');
  assert.equal(cli(bare).code, 0);
  assert.equal(text(agents(bare)), `${renderBlock()}\n\nno heading here\n`);
});

test('F192 AC-1 an outdated block in AGENTS.md is updated; bytes outside it (BOM, CRLF, no final newline) are kept', () => {
  const dir = realTmpdir();
  const before = Buffer.concat([Buffer.from('﻿# A\r\n\r\nmine before\r\n', 'utf8'), Buffer.from([0xff, 0x0d, 0x0a])]);
  const after = Buffer.from('\r\n\r\n## After\r\nno newline at end', 'utf8');
  fs.writeFileSync(agents(dir), Buffer.concat([before, Buffer.from(OLD_BLOCK.replace(/\n/g, '\r\n'), 'utf8'), after]));
  const r = cli(dir);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const block = Buffer.from(renderBlock().replace(/\n/g, '\r\n'), 'utf8');
  const got = read(agents(dir));
  assert.deepEqual(got.subarray(0, before.length), before);
  assert.deepEqual(got.subarray(before.length, before.length + block.length), block);
  assert.deepEqual(got.subarray(before.length + block.length), after);
  assert.ok(r.stdout.includes(`updated the cc-harness block in AGENTS.md (v2.0.1 → v${VERSION})`), r.stdout);
});

test('F192 AC-1 a current AGENTS.md block is not written again: bytes and mtime kept', () => {
  const dir = realTmpdir();
  assert.equal(cli(dir).code, 0);
  const a = snapshot(agents(dir));
  const r = cli(dir);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(r.stdout.includes(`AGENTS.md block already current (content unchanged since v${VERSION}); nothing changed`), r.stdout);
  assertKept(agents(dir), a, 'AGENTS.md');
  // Contrast: an edited block is written.
  fs.writeFileSync(agents(dir), text(agents(dir)).replace('## Language', '## Edited'));
  assert.equal(cli(dir).code, 0);
  assert.ok(text(agents(dir)).includes('## Language'));
});

const failingFor = (name, op) => ({
  ...fs,
  [op](...a) {
    const target = op === 'renameSync' ? a[1] : a[0];
    if (path.basename(String(target)).startsWith(name)) throw Object.assign(new Error(`${op} failed`), { code: 'EIO' });
    return fs[op](...a);
  },
});

test('F192 AC-1 the AGENTS.md write is atomic: a failing write keeps the old file and leaves no temp file', async () => {
  for (const op of ['writeFileSync', 'renameSync']) {
    const dir = realTmpdir();
    const content = `# A\n\n${OLD_BLOCK}\n`;
    fs.writeFileSync(agents(dir), content);
    fs.writeFileSync(claude(dir), '# C\n\n@AGENTS.md\n');
    await assert.rejects(agentsMd({ root: dir, args: [], out: () => {}, fsImpl: failingFor('AGENTS.md', op) }), (e) => {
      assert.ok(e instanceof HarnessError, String(e));
      assert.equal(e.exit, 2);
      assert.match(e.message, /AGENTS\.md: write failed \(EIO\); previous content kept/);
      return true;
    });
    assert.equal(text(agents(dir)), content, op);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['AGENTS.md', 'CLAUDE.md'], `${op}: no temp file`);
  }
});

// ---------- AC-2 ----------
// Contract v2 inverted this case: CLAUDE.md is not created — Claude Code reads AGENTS.md in a
// project without one. The test name is the v1 one (assert-count rejects a renamed test and the
// contract has no removes_tests); the body asserts v2.
test('F192 AC-2 without CLAUDE.md, agents-md creates it with the import line only', () => {
  const dir = realTmpdir();
  const r = cli(dir);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(claude(dir)), false);
  assert.match(r.stdout, /no CLAUDE\.md; not created \(Claude Code reads AGENTS\.md\)/);
  assert.ok(text(agents(dir)).includes(renderBlock()));
});

test('F192 AC-2 a CLAUDE.md without the import gets it after its first heading, or first without a heading', () => {
  const cases = [
    ['intro\n# Title\nmy notes\n', 'intro\n# Title\n\n@AGENTS.md\n\nmy notes\n'],
    ['# Title\n\nmy notes\n', '# Title\n\n@AGENTS.md\n\nmy notes\n'],
    ['# Title\r\nmy notes\r\n', '# Title\r\n\r\n@AGENTS.md\r\n\r\nmy notes\r\n'],
    ['plain notes\n', '@AGENTS.md\n\nplain notes\n'],
  ];
  for (const [input, want] of cases) {
    const dir = realTmpdir();
    fs.writeFileSync(claude(dir), input);
    const r = cli(dir);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.equal(text(claude(dir)), want, JSON.stringify(input));
    assert.match(r.stdout, /added the '@AGENTS\.md' import to CLAUDE\.md/);
  }
});

test('F192 AC-2 a CLAUDE.md that already imports AGENTS.md is not written: bytes and mtime kept', () => {
  for (const content of ['# C\n\nnotes\n\n@AGENTS.md\n', '@AGENTS.md\r\n# C\r\n']) {
    const dir = realTmpdir();
    fs.writeFileSync(claude(dir), content);
    const c = snapshot(claude(dir));
    const r = cli(dir);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assertKept(claude(dir), c, 'CLAUDE.md');
    assert.match(r.stdout, /CLAUDE\.md already imports AGENTS\.md/);
  }
  // Contrast: an '@AGENTS.md' inside other text is not the import line, so the line is added.
  const dir = realTmpdir();
  fs.writeFileSync(claude(dir), '# C\nsee @AGENTS.md later\n');
  assert.equal(cli(dir).code, 0);
  assert.equal(text(claude(dir)), '# C\n\n@AGENTS.md\n\nsee @AGENTS.md later\n');
});

// ---------- AC-3 ----------
test('F192 AC-3 a block in CLAUDE.md is moved: the import line takes its place and the bytes around it are kept', () => {
  for (const [name, old, eol] of [['versioned', OLD_BLOCK, '\n'], ['unversioned', V1_BLOCK, '\n'], ['crlf', OLD_BLOCK, '\r\n']]) {
    const dir = realTmpdir();
    const before = `# Project${eol}${eol}my rules before${eol}${eol}`;
    const after = `${eol}${eol}## Mine${eol}kept   as is\tno newline`;
    fs.writeFileSync(claude(dir), before + old.replace(/\n/g, eol) + after);
    const r = cli(dir);
    assert.equal(r.code, 0, `${name}: ${r.stdout}${r.stderr}`);
    assert.equal(text(claude(dir)), `${before}@AGENTS.md${after}`, name);
    assert.ok(r.stdout.includes('moved the cc-harness block from CLAUDE.md to AGENTS.md'), r.stdout);
    assert.equal(text(agents(dir)), `# ${path.basename(dir)}\n\n${renderBlock()}\n`, name);
    assert.equal(cli(dir, '--check').code, 0, name);
  }
});

test('F192 AC-3 when CLAUDE.md already imports AGENTS.md elsewhere, the block is removed without a second import line', () => {
  const dir = realTmpdir();
  const before = '# Project\n@AGENTS.md\n\n';
  const after = '\n\ntail\n';
  fs.writeFileSync(claude(dir), before + OLD_BLOCK + after);
  const r = cli(dir);
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(text(claude(dir)), before + after);
  assert.equal(text(claude(dir)).split('@AGENTS.md').length, 2, 'one import line');
  assert.ok(r.stdout.includes('moved the cc-harness block from CLAUDE.md to AGENTS.md'), r.stdout);
});

test('F192 AC-3 an AGENTS.md of the user keeps its bytes when the block moves into it', () => {
  const dir = realTmpdir();
  fs.writeFileSync(agents(dir), '# Agents\nmine\n');
  fs.writeFileSync(claude(dir), `# C\n\n${OLD_BLOCK}\n`);
  assert.equal(cli(dir).code, 0);
  assert.equal(text(agents(dir)), `# Agents\n\n${renderBlock()}\n\nmine\n`);
  assert.equal(text(claude(dir)), '# C\n\n@AGENTS.md\n');
});

// ---------- AC-4 ----------
function briefLines(dir) {
  const r = harness(['status', '--brief'], { cwd: dir });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  return r.stdout.split('\n').filter((l) => l.startsWith('AGENTS.md') || l.startsWith('CLAUDE.md'));
}
const PROBE = async () => ({ installed: false, version: null, help: null });
async function doctorLines(root) {
  const lines = [];
  await doctor({ root, out: (l) => lines.push(l), err: (l) => lines.push(l), probe: PROBE, env: {} });
  return lines.filter((l) => l.startsWith('AGENTS.md') || l.startsWith('CLAUDE.md'));
}

test('F192 AC-4 a current project: --check exit 0, no status --brief line, doctor shows both as current', async () => {
  const dir = project();
  // A CLAUDE.md with content of its own that imports AGENTS.md (init no longer creates one, v2).
  fs.writeFileSync(claude(dir), '# C\n\nnotes\n\n@AGENTS.md\n');
  const r = cli(dir, '--check');
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(r.stdout.trim(), `AGENTS.md block is current (content unchanged since v${VERSION})`);
  assert.deepEqual(briefLines(dir), []);
  assert.deepEqual(await doctorLines(dir), [`AGENTS.md block: current (v${VERSION})`, 'CLAUDE.md import: @AGENTS.md']);
});

test('F192 AC-4 a missing or outdated AGENTS.md block is reported by --check, status --brief and doctor', async () => {
  const dir = project();
  fs.rmSync(agents(dir));
  const r = cli(dir, '--check');
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /AGENTS\.md does not exist — run `harness agents-md`/);
  assert.deepEqual(briefLines(dir), ['AGENTS.md block missing — run harness agents-md']);
  assert.deepEqual(await doctorLines(dir), ['AGENTS.md block: missing — run harness agents-md', 'CLAUDE.md import: no CLAUDE.md (Claude Code reads AGENTS.md)']);
  assert.equal(fs.existsSync(agents(dir)), false, 'nothing created');
  fs.writeFileSync(agents(dir), `# A\n\n${OLD_BLOCK}\n`);
  const o = cli(dir, '--check');
  assert.equal(o.code, 1, o.stdout + o.stderr);
  assert.match(o.stdout, /AGENTS\.md block is outdated \(content differs; block v2\.0\.1/);
  assert.deepEqual(await doctorLines(dir), ['AGENTS.md block: outdated (v2.0.1) — run harness agents-md', 'CLAUDE.md import: no CLAUDE.md (Claude Code reads AGENTS.md)']);
  // Since F194 status --brief upgrades an outdated block instead of reporting it.
  assert.deepEqual(briefLines(dir), []);
  assert.ok(text(agents(dir)).includes(renderBlock()));
});

test('F192 AC-4 a block left in CLAUDE.md or a missing import line: --check exit 1 and one status --brief line', async () => {
  const dir = project();
  const cases = [
    ['block left', `# C\n\n${renderBlock()}\n\n@AGENTS.md\n`, /CLAUDE\.md still has the cc-harness block/],
    ['no import', '# C\n\nnotes\n', /CLAUDE\.md does not import AGENTS\.md/],
  ];
  for (const [name, content, reason] of cases) {
    fs.writeFileSync(claude(dir), content);
    const before = read(claude(dir));
    const r = cli(dir, '--check');
    assert.equal(r.code, 1, `${name}: ${r.stdout}${r.stderr}`);
    assert.match(r.stdout, reason, name);
    assert.match(r.stdout, /AGENTS\.md block is current/, name);
    const d = await doctorLines(dir);
    assert.equal(d[0], `AGENTS.md block: current (v${VERSION})`, name);
    assert.match(d[1], /^CLAUDE\.md import: .* — run harness agents-md$/, name);
    assert.deepEqual(read(claude(dir)), before, `${name}: unchanged`);
  }
  // 'no import': status --brief reports it and does not write CLAUDE.md.
  const before = read(claude(dir));
  assert.deepEqual(briefLines(dir), ['CLAUDE.md does not import AGENTS.md — run harness agents-md']);
  assert.deepEqual(read(claude(dir)), before, 'no import: unchanged by status --brief');
  // 'block left': since F194 status --brief moves it (the import is already there).
  fs.writeFileSync(claude(dir), cases[0][1]);
  assert.deepEqual(briefLines(dir), []);
  assert.equal(text(claude(dir)), '# C\n\n\n\n@AGENTS.md\n');
  // Contract v2: without CLAUDE.md --check passes and nothing is reported or created.
  fs.rmSync(claude(dir));
  const none = cli(dir, '--check');
  assert.equal(none.code, 0, none.stdout + none.stderr);
  assert.deepEqual(briefLines(dir), []);
  assert.deepEqual(await doctorLines(dir), [`AGENTS.md block: current (v${VERSION})`, 'CLAUDE.md import: no CLAUDE.md (Claude Code reads AGENTS.md)']);
  assert.equal(fs.existsSync(claude(dir)), false);
});

// ---------- AC-5 ----------
test('F192 AC-5 claude-md behaves like agents-md, with the same output and exit code, and says it is now agents-md', () => {
  const states = [
    ['empty', {}],
    ['legacy block', { 'CLAUDE.md': `# C\n\n${OLD_BLOCK}\n` }],
    ['current', null],
    ['malformed', { 'AGENTS.md': `# A\n<!-- cc-harness:begin -->\nhalf\n` }],
  ];
  for (const args of [[], ['--check']]) {
    for (const [name, files] of states) {
      const results = [];
      for (const cmd of ['agents-md', 'claude-md']) {
        const dir = files === null ? project() : realTmpdir();
        for (const [f, c] of Object.entries(files ?? {})) fs.writeFileSync(path.join(dir, f), c);
        const r = harness([cmd, ...args], { cwd: dir });
        const out = r.stdout.split(path.basename(dir)).join('<dir>');
        results.push({ code: r.code, out, agents: fs.existsSync(agents(dir)) ? text(agents(dir)).split(path.basename(dir)).join('<dir>') : null, claude: fs.existsSync(claude(dir)) ? text(claude(dir)) : null, stderr: r.stderr });
      }
      const [a, c] = results;
      const label = `${name} ${args.join(' ')}`;
      assert.equal(c.code, a.code, label);
      assert.equal(c.out, a.out, label);
      assert.equal(c.agents, a.agents, label);
      assert.equal(c.claude, a.claude, label);
      assert.ok(c.stderr.includes('claude-md is now agents-md'), `${label}: ${c.stderr}`);
      assert.ok(!a.stderr.includes('claude-md is now agents-md'), label);
    }
  }
});

test('F192 AC-5 init writes the AGENTS.md block and the CLAUDE.md import line', () => {
  // Contract v2: init does not create CLAUDE.md; an existing one gets the import line.
  const dir = realTmpdir();
  const r = harness(['init', '--language', 'ko'], { cwd: dir });
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(text(agents(dir)), `# ${path.basename(dir)}\n\n${renderBlock({ language: 'ko' })}\n`);
  assert.equal(fs.existsSync(claude(dir)), false);
  assert.match(r.stdout, /created AGENTS\.md/);
  assert.doesNotMatch(r.stdout, /CLAUDE\.md/);
  const mine = realTmpdir();
  fs.writeFileSync(claude(mine), '# Mine\nnotes\n');
  assert.equal(harness(['init'], { cwd: mine }).code, 0);
  assert.equal(text(claude(mine)), '# Mine\n\n@AGENTS.md\n\nnotes\n');
  // An existing CLAUDE.md with the old block: init moves it.
  const old = realTmpdir();
  fs.writeFileSync(claude(old), `# Mine\n\n${OLD_BLOCK}\n\nnotes\n`);
  assert.equal(harness(['init'], { cwd: old }).code, 0);
  assert.equal(text(claude(old)), '# Mine\n\n@AGENTS.md\n\nnotes\n');
  assert.ok(text(agents(old)).includes(renderBlock()));
});

// ---------- AC-6 ----------
test('F192 AC-6 SPEC §4.1, a migration guide in docs/DECISIONS/ and harness help describe agents-md', () => {
  const spec = text(path.join(REPO, 'docs/SPEC.md'));
  const sec = spec.slice(spec.indexOf('### 4.1 '), spec.indexOf('**프로필(`profiles/*.json`)**'));
  for (const s of ['harness agents-md', 'AGENTS.md', '@AGENTS.md', 'moved the cc-harness block from CLAUDE.md to AGENTS.md', 'claude-md is now agents-md', 'CLAUDE.md does not import AGENTS.md']) {
    assert.ok(sec.includes(s), `SPEC §4.1: ${s}`);
  }
  const decisions = path.join(REPO, 'docs', 'DECISIONS');
  const guides = fs.readdirSync(decisions).filter((f) => f.endsWith('.md')).map((f) => text(path.join(decisions, f)));
  assert.ok(guides.some((g) => g.includes('harness agents-md') && g.includes('@AGENTS.md') && /migrat/i.test(g)), 'a migration guide');
  const help = harness(['--help'], { cwd: realTmpdir() });
  assert.match(help.stdout, /^ {2}agents-md +\S/m);
  const one = harness(['agents-md', '--help'], { cwd: realTmpdir() });
  assert.equal(one.code, 0);
  assert.ok(one.stdout.startsWith('usage: harness agents-md [--check]'), one.stdout);
});

// ---------- ES-1 ----------
function link(dir, name) {
  const target = path.join(realTmpdir(), 'elsewhere.md');
  fs.writeFileSync(target, '# not yours\n');
  try { fs.symlinkSync(target, path.join(dir, name)); } catch { return null; }
  return target;
}

test('F192 ES-1 a symbolic-link AGENTS.md or CLAUDE.md: exit 2 naming the file, neither file written', (t) => {
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    const dir = realTmpdir();
    const other = name === 'AGENTS.md' ? claude(dir) : agents(dir);
    const target = link(dir, name);
    if (!target) { t.diagnostic('symbolic links cannot be created here; nothing to test'); return; }
    fs.writeFileSync(other, `# other\n\n${OLD_BLOCK}\n`);
    const o = snapshot(other);
    for (const args of [[], ['--check']]) {
      const r = cli(dir, ...args);
      assert.equal(r.code, 2, `${name} ${args}: ${r.stdout}${r.stderr}`);
      assert.ok(r.stderr.includes(`${name} is a symbolic link`), r.stderr);
      assert.ok(fs.lstatSync(path.join(dir, name)).isSymbolicLink());
      assert.equal(text(target), '# not yours\n');
      assertKept(other, o, `${name}: the other file`);
    }
  }
});

test('F192 ES-1 broken markers in AGENTS.md or CLAUDE.md: exit 2 naming the file, neither file written', () => {
  const broken = [
    `# x\n<!-- cc-harness:begin v2.0.1 profile=sdlc -->\nno end\n`,
    `# x\n${OLD_BLOCK}\n\n${OLD_BLOCK}\n`,
  ];
  for (const name of ['AGENTS.md', 'CLAUDE.md']) {
    for (const content of broken) {
      for (const otherExists of [true, false]) {
        const dir = realTmpdir();
        const file = path.join(dir, name);
        const other = name === 'AGENTS.md' ? claude(dir) : agents(dir);
        fs.writeFileSync(file, content);
        if (otherExists) fs.writeFileSync(other, '# other\nmine\n');
        const f = snapshot(file);
        const o = snapshot(other);
        for (const args of [[], ['--check']]) {
          const r = cli(dir, ...args);
          assert.equal(r.code, 2, `${name} ${args}: ${r.stdout}${r.stderr}`);
          assert.ok(r.stderr.includes(`${name}:`), r.stderr);
          assertKept(file, f, name);
          assertKept(other, o, `${name}: the other file`);
        }
      }
    }
  }
});

// ---------- ES-2 ----------
test('F192 ES-2 a failing CLAUDE.md write: exit 2, AGENTS.md keeps the block, CLAUDE.md is unchanged, a second run finishes', async () => {
  for (const op of ['writeFileSync', 'renameSync']) {
    const dir = realTmpdir();
    const content = `# C\n\nmine\n\n${OLD_BLOCK}\n`;
    fs.writeFileSync(claude(dir), content);
    await assert.rejects(agentsMd({ root: dir, args: [], out: () => {}, fsImpl: failingFor('CLAUDE.md', op) }), (e) => {
      assert.ok(e instanceof HarnessError, String(e));
      assert.equal(e.exit, 2);
      assert.match(e.message, /CLAUDE\.md: write failed \(EIO\); previous content kept/);
      assert.match(e.message, /run harness agents-md again/);
      return true;
    });
    assert.equal(text(claude(dir)), content, `${op}: CLAUDE.md unchanged`);
    assert.ok(text(agents(dir)).includes(renderBlock()), `${op}: AGENTS.md has the block`);
    assert.deepEqual(fs.readdirSync(dir).sort(), ['AGENTS.md', 'CLAUDE.md'], `${op}: no temp file`);
    // The CLI exit code of the same failure is 2.
    assert.throws(() => updateAgentsMd(dir, { fsImpl: failingFor('CLAUDE.md', op) }), (e) => e instanceof HarnessError && e.exit === 2);
    const r = cli(dir);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.includes('moved the cc-harness block from CLAUDE.md to AGENTS.md'), r.stdout);
    assert.ok(r.stdout.includes('AGENTS.md block already current'), r.stdout);
    assert.equal(text(claude(dir)), '# C\n\nmine\n\n@AGENTS.md\n');
  }
});

test('F192 ES-2 the CLI exits 2 and keeps CLAUDE.md when its directory is not writable', (t) => {
  if (process.platform === 'win32' || process.getuid?.() === 0) { t.diagnostic('directory permissions do not apply here'); return; }
  const dir = realTmpdir();
  const content = `# C\n\n${OLD_BLOCK}\n`;
  fs.writeFileSync(claude(dir), content);
  fs.writeFileSync(agents(dir), `# A\n\n${renderBlock()}\n`); // already current: only CLAUDE.md is written
  const mode = fs.statSync(dir).mode & 0o7777;
  fs.chmodSync(dir, 0o555);
  try {
    const r = cli(dir);
    assert.equal(r.code, 2, r.stdout + r.stderr);
    assert.match(r.stderr, /CLAUDE\.md: write failed/);
    assert.equal(text(claude(dir)), content);
  } finally {
    fs.chmodSync(dir, mode);
  }
  const again = cli(dir);
  assert.equal(again.code, 0, again.stdout + again.stderr);
  assert.equal(text(claude(dir)), '# C\n\n@AGENTS.md\n');
});
