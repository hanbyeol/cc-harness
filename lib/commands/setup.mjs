// `harness setup codex|cursor` (SPEC §4.2, F193) — make a project usable from Codex CLI or
// Cursor without the Claude Code plugin: copy this package's skills into
// <project>/.agents/skills (a location both tools read), record each copy's sha256 in
// .agents/skills/.cc-harness.json, write the AGENTS.md block like `harness agents-md`, and for
// Codex add the SessionStart hook to .codex/hooks.json.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HarnessError } from '../errors.mjs';
import { writeFileAtomic } from '../claudemd.mjs';
import agentsMd from './agents-md.mjs';

const USAGE = 'usage: harness setup codex|cursor';
const TOOLS = new Set(['codex', 'cursor']);
// The package root of this installation (where bin/harness.mjs lives) — never the target project.
const PACKAGE_SKILLS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'skills');
const SKILLS_DIR = '.agents/skills';
const MANIFEST = `${SKILLS_DIR}/.cc-harness.json`;
const HOOKS = '.codex/hooks.json';
export const SESSION_START_COMMAND = 'npx --yes github:hanbyeol/cc-harness status --brief';

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex');
const abs = (root, rel) => path.join(root, ...rel.split('/'));

// Every file of every package skill (a directory holding SKILL.md), as posix paths relative to
// skills/, sorted.
function packageFiles() {
  const out = [];
  const walk = (rel) => {
    const entries = fs.readdirSync(rel ? path.join(PACKAGE_SKILLS, ...rel.split('/')) : PACKAGE_SKILLS, { withFileTypes: true });
    for (const e of entries) {
      const child = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) walk(child);
      else if (e.isFile()) out.push(child);
    }
  };
  for (const e of fs.readdirSync(PACKAGE_SKILLS, { withFileTypes: true })) {
    if (e.isDirectory() && fs.existsSync(path.join(PACKAGE_SKILLS, e.name, 'SKILL.md'))) walk(e.name);
  }
  return out.sort();
}

// The bytes of a regular file, null when it does not exist; 'other' for a link, a directory or
// anything else that setup does not write through.
function readRegular(file) {
  let st;
  try { st = fs.lstatSync(file); } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw new HarnessError(`${file}: cannot read (${e.code || e.message})`, { code: 'io' });
  }
  return st.isFile() ? fs.readFileSync(file) : 'other';
}

// Refuses a symbolic link on any directory between the root and `rel` (exclusive), so nothing is
// written outside the project.
function refuseLinkedDirs(root, rel) {
  const parts = rel.split('/').slice(0, -1);
  for (let i = 1; i <= parts.length; i++) {
    const dir = parts.slice(0, i).join('/');
    let st;
    try { st = fs.lstatSync(abs(root, dir)); } catch { return; }
    if (st.isSymbolicLink() || !st.isDirectory()) {
      throw new HarnessError(`${dir} is not a directory (or is a symbolic link); nothing was written`, { code: 'io' });
    }
  }
}

function readManifest(root) {
  const buf = readRegular(abs(root, MANIFEST));
  if (buf === null) return { buf: null, files: {} };
  if (buf === 'other') throw new HarnessError(`${MANIFEST} is not a regular file; nothing was written`, { code: 'io' });
  try {
    const data = JSON.parse(buf.toString('utf8'));
    const files = data && typeof data.files === 'object' && !Array.isArray(data.files) ? data.files : {};
    return { buf, files };
  } catch {
    // An unreadable record owns nothing: every existing copy is kept as changed locally.
    return { buf, files: {} };
  }
}

// What setup does with each package file: 'installed', 'updated', 'unchanged' or 'kept'.
// `recordedOnly` (the session-start refresh, F194 AC-4) looks only at the copies the record
// lists and does not install a missing one.
function planSkills(root, files, { recordedOnly = false } = {}) {
  const plan = [];
  for (const rel of packageFiles()) {
    const target = `${SKILLS_DIR}/${rel}`;
    if (recordedOnly && !Object.hasOwn(files, target)) continue;
    refuseLinkedDirs(root, target);
    const pkg = fs.readFileSync(path.join(PACKAGE_SKILLS, ...rel.split('/')));
    const disk = readRegular(abs(root, target));
    const recorded = files[target];
    let action;
    if (disk === null && recordedOnly) continue;
    if (disk === null) action = 'installed';
    else if (disk === 'other') action = 'kept';
    else if (disk.equals(pkg)) action = 'unchanged';
    else if (recorded && recorded === sha256(disk)) action = 'updated';
    else action = 'kept';
    plan.push({ target, pkg, action });
  }
  return plan;
}

// The new .codex/hooks.json text, or null when the hook is already there. An existing file
// that is not JSON (or not the hooks shape) is exit 1 and is not changed.
function planHooks(root) {
  refuseLinkedDirs(root, HOOKS);
  const buf = readRegular(abs(root, HOOKS));
  if (buf === 'other') throw new HarnessError(`${HOOKS} is not a regular file; nothing was written`, { code: 'io', exit: 1 });
  let data = {};
  if (buf !== null) {
    try {
      data = JSON.parse(buf.toString('utf8').replace(/^﻿/, ''));
    } catch (e) {
      throw new HarnessError(`${HOOKS}: not valid JSON (${e.message}); nothing was written`, { code: 'invalid_json', exit: 1 });
    }
  }
  const shape = (what) => new HarnessError(`${HOOKS}: ${what}; nothing was written`, { code: 'invalid_json', exit: 1 });
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw shape('not a JSON object');
  data.hooks ??= {};
  if (!data.hooks || typeof data.hooks !== 'object' || Array.isArray(data.hooks)) throw shape('"hooks" is not an object');
  data.hooks.SessionStart ??= [];
  const starts = data.hooks.SessionStart;
  if (!Array.isArray(starts)) throw shape('"hooks.SessionStart" is not an array');
  const present = starts.some((entry) => Array.isArray(entry?.hooks) && entry.hooks.some((h) => h?.command === SESSION_START_COMMAND));
  if (present) return null;
  starts.push({ hooks: [{ type: 'command', command: SESSION_START_COMMAND, timeout: 30 }] });
  return Buffer.from(`${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function write(root, rel, data) {
  fs.mkdirSync(path.dirname(abs(root, rel)), { recursive: true });
  writeFileAtomic(abs(root, rel), data);
}

// Writes the copies of `plan` and the record; `onKept(target)` for each copy left alone. A kept
// copy keeps its old record entry. Returns the count of each action.
function applySkills(root, plan, files, manifestBuf, onKept) {
  const record = { ...files };
  const counts = { installed: 0, updated: 0, unchanged: 0, kept: 0 };
  for (const p of plan) {
    counts[p.action]++;
    if (p.action === 'kept') {
      onKept(p.target);
      continue;
    }
    if (p.action !== 'unchanged') write(root, p.target, p.pkg);
    record[p.target] = sha256(p.pkg);
  }
  const sorted = Object.fromEntries(Object.keys(record).sort().map((k) => [k, record[k]]));
  const manifest = Buffer.from(`${JSON.stringify({ files: sorted }, null, 2)}\n`, 'utf8');
  if (!manifestBuf || !manifestBuf.equals(manifest)) write(root, MANIFEST, manifest);
  return counts;
}

/**
 * The session-start refresh of the skill copies `harness setup` recorded (F194 AC-4): with the
 * same ownership rules as setup, a recorded copy that differs from the package skill is replaced
 * when it is still the recorded content, and kept (`onKept`) when it was changed locally. Without
 * the record nothing is read or written (null). Returns the counts otherwise. Problems throw
 * HarnessError before anything is written.
 */
export function refreshSkills(root, { onKept = () => {} } = {}) {
  const { buf, files } = readManifest(root);
  if (buf === null) return null;
  const plan = planSkills(root, files, { recordedOnly: true });
  return applySkills(root, plan, files, buf, onKept);
}

export default async function setup({ root, args = [], out, err = () => {} }) {
  if (args.length !== 1 || !TOOLS.has(args[0])) {
    const what = args.length ? `unknown tool '${args.join(' ')}'` : 'missing tool';
    throw new HarnessError(`${what}\n${USAGE}`, { code: 'usage' });
  }
  const tool = args[0];
  // Read and check everything before anything is written.
  const { buf: manifestBuf, files } = readManifest(root);
  const plan = planSkills(root, files);
  const hooks = tool === 'codex' ? planHooks(root) : null;

  const counts = applySkills(root, plan, files, manifestBuf, (target) => err(`kept ${target}: changed locally`));
  out(`${SKILLS_DIR}: ${counts.installed} installed, ${counts.updated} updated, ${counts.unchanged} unchanged, ${counts.kept} kept`);

  await agentsMd({ root, args: [], out, err });

  if (tool === 'codex') {
    if (hooks) {
      write(root, HOOKS, hooks);
      out(`${HOOKS}: added the SessionStart hook '${SESSION_START_COMMAND}'`);
    } else {
      out(`${HOOKS}: SessionStart hook already present; unchanged`);
    }
  }
  return 0;
}
