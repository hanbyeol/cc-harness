// F193: `harness setup codex|cursor` installs the package's skills into <project>/.agents/skills
// (read by both Codex CLI and Cursor), records them in .agents/skills/.cc-harness.json, writes the
// AGENTS.md block like `harness agents-md`, and for Codex adds a SessionStart hook to
// .codex/hooks.json.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { REPO, harness, project, readJson, realTmpdir, writeJson } from './helpers.mjs';

const HOOK = 'npx --yes github:hanbyeol/cc-harness status --brief';
const PAST = new Date('2020-01-01T00:00:00Z');
const sha = (buf) => createHash('sha256').update(buf).digest('hex');
const setup = (dir, ...args) => harness(['setup', ...args], { cwd: dir });
const manifestFile = (dir) => path.join(dir, '.agents', 'skills', '.cc-harness.json');
const hooksFile = (dir) => path.join(dir, '.codex', 'hooks.json');

// Every file of the package's skills/, as posix paths relative to skills/.
function packageSkillFiles() {
  const out = [];
  const walk = (rel) => {
    for (const e of fs.readdirSync(path.join(REPO, 'skills', rel), { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(child);
      else out.push(child);
    }
  };
  walk('');
  return out.sort();
}
const skillNames = () => fs.readdirSync(path.join(REPO, 'skills')).filter((n) => fs.existsSync(path.join(REPO, 'skills', n, 'SKILL.md')));

// Every regular file under `dir` (relative posix path → bytes).
function tree(dir) {
  const out = {};
  const walk = (rel) => {
    const abs = rel ? path.join(dir, rel) : dir;
    if (!fs.existsSync(abs)) return;
    for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(child);
      else out[child] = fs.readFileSync(path.join(dir, child));
    }
  };
  walk('');
  return out;
}

function assertInstalled(dir) {
  const manifest = readJson(manifestFile(dir));
  for (const rel of packageSkillFiles()) {
    const pkg = fs.readFileSync(path.join(REPO, 'skills', rel));
    const copy = fs.readFileSync(path.join(dir, '.agents', 'skills', rel));
    assert.deepEqual(copy, pkg, `${rel} is byte-identical`);
    assert.equal(manifest.files[`.agents/skills/${rel}`], sha(pkg), `${rel} recorded with its sha256`);
  }
}

// ---------- AC-1 ----------
for (const tool of ['codex', 'cursor']) {
  test(`F193 AC-1 setup ${tool} copies every package skill byte-identically, records sha256 and writes the AGENTS.md block`, () => {
    const dir = realTmpdir();
    // A skills/ of the target project is never the source.
    fs.mkdirSync(path.join(dir, 'skills', 'build'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'skills', 'build', 'SKILL.md'), 'project file, not the package skill\n');
    const r = setup(dir, tool);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(skillNames().length >= 8);
    for (const name of skillNames()) assert.ok(fs.existsSync(path.join(dir, '.agents', 'skills', name, 'SKILL.md')), name);
    assertInstalled(dir);
    assert.equal(Object.keys(readJson(manifestFile(dir)).files).length, packageSkillFiles().length);
    // The same block and import line `harness agents-md` writes.
    const check = harness(['agents-md', '--check'], { cwd: dir });
    assert.equal(check.code, 0, check.stdout + check.stderr);
    assert.ok(r.stdout.includes('AGENTS.md'), r.stdout);
  });
}

test('F193 AC-1 setup run from a subdirectory installs into the project root (nearest .harness/config.json)', () => {
  const dir = fs.realpathSync.native(project());
  const sub = path.join(dir, 'src', 'deep');
  fs.mkdirSync(sub, { recursive: true });
  const r = setup(sub, 'cursor');
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assertInstalled(dir);
  assert.equal(fs.existsSync(path.join(sub, '.agents')), false);
});

// ---------- AC-2 ----------
test('F193 AC-2 setup codex adds one SessionStart command hook to a new .codex/hooks.json', () => {
  const dir = realTmpdir();
  const r = setup(dir, 'codex');
  assert.equal(r.code, 0, r.stdout + r.stderr);
  const hooks = readJson(hooksFile(dir));
  const commands = hooks.hooks.SessionStart.flatMap((e) => e.hooks).filter((h) => h.type === 'command').map((h) => h.command);
  assert.deepEqual(commands, [HOOK]);
});

test('F193 AC-2 setup codex keeps the other hooks of an existing .codex/hooks.json and does not duplicate its own', () => {
  const dir = realTmpdir();
  const other = { hooks: { SessionStart: [{ hooks: [{ type: 'command', command: 'echo hi' }] }], PreToolUse: [{ matcher: 'shell', hooks: [{ type: 'command', command: 'guard' }] }] }, extra: 1 };
  writeJson(hooksFile(dir), other);
  assert.equal(setup(dir, 'codex').code, 0);
  const hooks = readJson(hooksFile(dir));
  assert.deepEqual(hooks.hooks.PreToolUse, other.hooks.PreToolUse);
  assert.equal(hooks.extra, 1);
  assert.deepEqual(hooks.hooks.SessionStart[0], other.hooks.SessionStart[0]);
  const commands = () => readJson(hooksFile(dir)).hooks.SessionStart.flatMap((e) => e.hooks).map((h) => h.command);
  assert.deepEqual(commands(), ['echo hi', HOOK]);
  // A second run adds nothing.
  assert.equal(setup(dir, 'codex').code, 0);
  assert.deepEqual(commands(), ['echo hi', HOOK]);
});

test('F193 AC-2 setup cursor does not create .codex/', () => {
  const dir = realTmpdir();
  const r = setup(dir, 'cursor');
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.equal(fs.existsSync(path.join(dir, '.codex')), false);
  // Contrast: codex does.
  assert.equal(setup(dir, 'codex').code, 0);
  assert.ok(fs.existsSync(hooksFile(dir)));
});

// ---------- AC-3 ----------
for (const tool of ['codex', 'cursor']) {
  test(`F193 AC-3 a second setup ${tool} changes no file and prints unchanged`, () => {
    const dir = realTmpdir();
    assert.equal(setup(dir, tool).code, 0);
    const before = tree(dir);
    for (const rel of Object.keys(before)) fs.utimesSync(path.join(dir, rel), PAST, PAST);
    const r = setup(dir, tool);
    assert.equal(r.code, 0, r.stdout + r.stderr);
    assert.ok(r.stdout.includes('unchanged'), r.stdout);
    assert.deepEqual(tree(dir), before);
    for (const rel of Object.keys(before)) {
      assert.equal(fs.statSync(path.join(dir, rel)).mtimeMs, PAST.getTime(), `${rel} not rewritten`);
    }
  });
}

test('F193 AC-3 a copy whose disk content matches its recorded sha256 is replaced when the package skill changed', () => {
  const dir = realTmpdir();
  assert.equal(setup(dir, 'cursor').code, 0);
  // Simulate a copy installed from an older package version: the disk holds the old content and
  // the manifest records its sha256.
  const rel = '.agents/skills/build/SKILL.md';
  const old = Buffer.from('---\nname: build\n---\nold package text\n');
  fs.writeFileSync(path.join(dir, rel), old);
  const m = readJson(manifestFile(dir));
  m.files[rel] = sha(old);
  writeJson(manifestFile(dir), m);
  const r = setup(dir, 'cursor');
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(!r.stderr.includes('kept'), r.stderr);
  assertInstalled(dir);
});

// ---------- AC-4 ----------
test('F193 AC-4 build and auto skills say what to do with no subagent tool', () => {
  for (const s of ['build', 'auto']) {
    const text = fs.readFileSync(path.join(REPO, 'skills', s, 'SKILL.md'), 'utf8').replace(/\r\n/g, '\n');
    const at = text.indexOf('no subagent tool');
    assert.ok(at >= 0, `${s}: 'no subagent tool'`);
    const start = text.lastIndexOf('\n\n', at) + 2;
    const end = text.indexOf('\n\n', at);
    const par = text.slice(start, end < 0 ? undefined : end);
    for (const w of ['Codex', 'Cursor', 'build', 'harness verify', 'harness eval']) assert.ok(par.includes(w), `${s}: paragraph names ${w}: ${par}`);
  }
});

// ---------- AC-5 ----------
test('F193 AC-5 SPEC, README and help document harness setup', () => {
  const spec = fs.readFileSync(path.join(REPO, 'docs', 'SPEC.md'), 'utf8');
  for (const w of ['harness setup codex', 'harness setup cursor', '.agents/skills/', '.cc-harness.json', 'changed locally', '.codex/hooks.json', HOOK]) {
    assert.ok(spec.includes(w), `SPEC names ${w}`);
  }
  const readme = fs.readFileSync(path.join(REPO, 'README.md'), 'utf8');
  const start = readme.indexOf('### Codex CLI 및 기타 도구');
  assert.ok(start >= 0);
  const section = readme.slice(start, readme.indexOf('\n## ', start));
  assert.ok(section.includes('harness setup codex') && section.includes('harness setup cursor'), section);
  assert.ok(!section.includes('복사하면'), 'no manual copy hint');
  const help = harness(['--help'], { cwd: realTmpdir() });
  assert.match(help.stdout, /^ {2}setup +\S/m);
  const one = harness(['setup', '--help'], { cwd: realTmpdir() });
  assert.equal(one.code, 0);
  assert.ok(one.stdout.includes('usage: harness setup codex|cursor'), one.stdout);
});

// ---------- ES-1 ----------
test('F193 ES-1 setup without a tool or with an unknown one is exit 2 with usage and writes nothing', () => {
  for (const args of [[], ['vim'], ['codex', 'extra'], ['--force']]) {
    const dir = realTmpdir();
    const r = setup(dir, ...args);
    assert.equal(r.code, 2, `${args}: ${r.stdout}${r.stderr}`);
    assert.ok(r.stderr.includes('usage: harness setup'), r.stderr);
    assert.deepEqual(fs.readdirSync(dir), [], `${args}: nothing written`);
  }
  // Contrast: a known tool writes.
  const dir = realTmpdir();
  assert.equal(setup(dir, 'cursor').code, 0);
  assert.notDeepEqual(fs.readdirSync(dir), []);
});

// ---------- ES-2 ----------
test('F193 ES-2 an unrecorded existing SKILL.md is kept and reported; the rest is installed', () => {
  const dir = realTmpdir();
  const mine = path.join(dir, '.agents', 'skills', 'build', 'SKILL.md');
  fs.mkdirSync(path.dirname(mine), { recursive: true });
  fs.writeFileSync(mine, 'my own build skill\n');
  const r = setup(dir, 'codex');
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(r.stderr.includes('kept .agents/skills/build/SKILL.md: changed locally'), r.stderr);
  assert.equal(fs.readFileSync(mine, 'utf8'), 'my own build skill\n');
  const manifest = readJson(manifestFile(dir));
  assert.equal(manifest.files['.agents/skills/build/SKILL.md'], undefined);
  // Contrast: the other skills are installed and not reported.
  const spec = fs.readFileSync(path.join(REPO, 'skills', 'spec', 'SKILL.md'));
  assert.deepEqual(fs.readFileSync(path.join(dir, '.agents', 'skills', 'spec', 'SKILL.md')), spec);
  assert.equal(manifest.files['.agents/skills/spec/SKILL.md'], sha(spec));
  assert.ok(!r.stderr.includes('kept .agents/skills/spec/'), r.stderr);
  assert.ok(fs.existsSync(hooksFile(dir)));
});

test('F193 ES-2 a recorded copy changed locally is kept and reported on the next setup', () => {
  const dir = realTmpdir();
  assert.equal(setup(dir, 'cursor').code, 0);
  const edited = path.join(dir, '.agents', 'skills', 'plan', 'SKILL.md');
  fs.writeFileSync(edited, 'edited by the user\n');
  const r = setup(dir, 'cursor');
  assert.equal(r.code, 0, r.stdout + r.stderr);
  assert.ok(r.stderr.includes('kept .agents/skills/plan/SKILL.md: changed locally'), r.stderr);
  assert.equal(fs.readFileSync(edited, 'utf8'), 'edited by the user\n');
  // Still kept (and reported) on a third run: the record keeps the sha256 of the installed copy.
  const again = setup(dir, 'cursor');
  assert.ok(again.stderr.includes('kept .agents/skills/plan/SKILL.md: changed locally'), again.stderr);
  // Contrast: an untouched copy is not reported.
  assert.ok(!r.stderr.includes('kept .agents/skills/build/'), r.stderr);
});

// ---------- ES-3 ----------
test('F193 ES-3 an unreadable .codex/hooks.json is left as is: exit 1 with not valid JSON and its path', () => {
  const dir = realTmpdir();
  fs.mkdirSync(path.join(dir, '.codex'));
  fs.writeFileSync(hooksFile(dir), '{ "hooks": ');
  const r = setup(dir, 'codex');
  assert.equal(r.code, 1, r.stdout + r.stderr);
  assert.ok(r.stderr.includes('not valid JSON'), r.stderr);
  assert.ok(r.stderr.includes('.codex/hooks.json'), r.stderr);
  assert.equal(fs.readFileSync(hooksFile(dir), 'utf8'), '{ "hooks": ');
  // Nothing else is written before the hooks file is read.
  assert.equal(fs.existsSync(path.join(dir, '.agents')), false);
  assert.equal(fs.existsSync(path.join(dir, 'AGENTS.md')), false);
  // Contrast: a valid file is merged.
  fs.writeFileSync(hooksFile(dir), '{}');
  assert.equal(setup(dir, 'codex').code, 0);
});
