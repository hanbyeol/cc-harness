// The managed block of a project's AGENTS.md (SPEC §4.1): the text between
// '<!-- cc-harness:begin v<version> profile=<name> -->' and '<!-- cc-harness:end -->' comes
// from the harness's own templates/claude-block.md (plus templates/profile-<name>.md for a
// profile that has one); every byte outside it belongs to the user. CLAUDE.md holds only the
// Claude Code import line '@AGENTS.md' (F192); a block left in CLAUDE.md by an older release
// is moved out of it. The cc-harness package repository itself is the exception (F195,
// isPackageRepo): its block stays in CLAUDE.md and its AGENTS.md has none.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HarnessError } from './errors.mjs';
import { isInitialized } from './state.mjs';
import { loadConfig, loadProfile } from './config.mjs';

// The package root of this installation — never the target project (SC-2).
const PACKAGE_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const TEMPLATE = path.join(PACKAGE_ROOT, 'templates', 'claude-block.md');

// A marker without profile= (v2.0.30 and older, v1) is read as the sdlc profile.
const BEGIN = /^<!-- cc-harness:begin(?: v(\S+))?(?: profile=(\S+))? -->[ \t]*$/;
const DEFAULT_PROFILE = 'sdlc';
const END = /^<!-- cc-harness:end -->[ \t]*$/;
const HEADING = /^#{1,6}(?:[ \t]|$)/;
// The template's closing paragraph: the profile section goes right before it.
const CLOSING_PARAGRAPH = /\n\nThis block is managed by/;

export function harnessVersion() {
  return JSON.parse(fs.readFileSync(path.join(PACKAGE_ROOT, 'package.json'), 'utf8')).version;
}

export const AGENTS_MD = 'AGENTS.md';
export const CLAUDE_MD = 'CLAUDE.md';
// The Claude Code import line CLAUDE.md carries instead of the block (F192).
export const IMPORT_LINE = '@AGENTS.md';
const IMPORT = /^@(?:\.\/)?AGENTS\.md[ \t]*$/;

export const claudeMdPath = (root) => path.join(root, CLAUDE_MD);
export const agentsMdPath = (root) => path.join(root, AGENTS_MD);

/**
 * True when <root> is the cc-harness package repository itself (F195): its package.json parses
 * as JSON with name 'cc-harness' and it has templates/claude-block.md. Its AGENTS.md is the
 * workflow document shipped to other CLIs, so its block stays in CLAUDE.md (as before F192).
 * A package.json that is missing or not JSON means it is not.
 */
export function isPackageRepo(root) {
  let pkg;
  try {
    pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  } catch {
    return false;
  }
  return pkg?.name === 'cc-harness' && fs.existsSync(path.join(root, 'templates', 'claude-block.md'));
}

/** The file that holds the managed block in <root>: CLAUDE.md in the package repository, else AGENTS.md. */
export const blockFile = (root) => (isPackageRepo(root) ? CLAUDE_MD : AGENTS_MD);

// '## Profile: <name>' and templates/profile-<name>.md, or '' for sdlc and for a profile
// without a template (reported through `warn`). loadProfile rejects names that are not a
// profile of this installation — a path separator or '..' included — before any file is read.
function profileSection(profile, warn) {
  loadProfile(profile);
  if (profile === DEFAULT_PROFILE) return '';
  const file = path.join(PACKAGE_ROOT, 'templates', `profile-${profile}.md`);
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (e) {
    if (e.code !== 'ENOENT') throw new HarnessError(`${file}: cannot read (${e.code || e.message})`, { code: 'io' });
    warn?.(`no CLAUDE.md section for profile ${profile}`);
    return '';
  }
  return `## Profile: ${profile}\n${text.replace(/\r\n/g, '\n').replace(/\n+$/, '')}`;
}

/**
 * The block for `language` (config.language, optional) and `profile` (config.profile, default
 * sdlc), markers included, '\n' line endings. The profile section goes before the closing
 * paragraph of templates/claude-block.md ('This block is managed by …'), or at the end without it.
 * `template` is the template file (tests only).
 */
export function renderBlock({ language, profile = DEFAULT_PROFILE, warn, template: templateFile = TEMPLATE } = {}) {
  const rule = language
    ? `Talk with the user (explanations, questions, reports) in \`${language}\` (config.language), even when a skill, agent or tool writes in English.`
    : 'Talk with the user in the language the user writes in.';
  let template;
  try {
    template = fs.readFileSync(templateFile, 'utf8');
  } catch (e) {
    throw new HarnessError(`${templateFile}: cannot read (${e.code || e.message})`, { code: 'io' });
  }
  let body = template.replace(/\r\n/g, '\n').replace('{{language}}', rule).replace(/\n+$/, '');
  const section = profileSection(profile, warn);
  if (section) {
    // Anchored on the closing paragraph; a template without it gets the section at the end.
    const at = body.search(CLOSING_PARAGRAPH);
    body = at === -1 ? `${body}\n\n${section}` : `${body.slice(0, at)}\n\n${section}${body.slice(at)}`;
  }
  return `<!-- cc-harness:begin v${harnessVersion()} profile=${profile} -->\n${body}\n<!-- cc-harness:end -->`;
}

// A HarnessError that also names the file (AGENTS.md, CLAUDE.md) and a short reason, for the
// one-line report of `status --brief` (F194 ES-1).
function fileError(message, code, file, reason) {
  return Object.assign(new HarnessError(message, { code }), { file, reason });
}

// Lines of a buffer with byte offsets. latin1 maps each byte to one char, so offsets are
// byte offsets and the markers (ASCII) are found whatever the file's encoding.
function linesOf(buf) {
  const text = buf.toString('latin1');
  const lines = [];
  let start = 0;
  while (start < text.length) {
    const nl = text.indexOf('\n', start);
    const next = nl === -1 ? text.length : nl + 1;
    const eolLen = nl === -1 ? 0 : (nl > start && text[nl - 1] === '\r' ? 2 : 1);
    lines.push({ start, contentEnd: next - eolLen, end: next, eol: text.slice(next - eolLen, next), text: text.slice(start, next - eolLen) });
    start = next;
  }
  return lines;
}

/**
 * Finds the block in `buf`. Returns null when there is none, else
 * { start, end, bodyStart, bodyEnd, version, profile, eol } (byte offsets of the begin line
 * start and the end line end, excluding its line terminator; the body is the bytes between
 * the begin line's terminator and the end line). Malformed markers throw HarnessError (exit 2)
 * with line numbers.
 */
export function findBlock(buf, label = 'CLAUDE.md') {
  const lines = linesOf(buf);
  const begins = [];
  const ends = [];
  lines.forEach((l, i) => {
    if (BEGIN.test(l.text)) begins.push(i);
    else if (END.test(l.text)) ends.push(i);
  });
  const at = (idx) => idx.map((i) => i + 1).join(', ');
  const fail = (message) => fileError(message, 'claude_md_invalid', label, 'broken block markers');
  if (begins.length > 1) throw fail(`${label}: more than one '<!-- cc-harness:begin -->' marker (lines ${at(begins)}); fix the file by hand, it was not changed`);
  if (ends.length > 1) throw fail(`${label}: more than one '<!-- cc-harness:end -->' marker (lines ${at(ends)}); fix the file by hand, it was not changed`);
  if (!begins.length && !ends.length) return null;
  if (!ends.length) throw fail(`${label}: '<!-- cc-harness:begin -->' at line ${at(begins)} has no '<!-- cc-harness:end -->'; fix the file by hand, it was not changed`);
  if (!begins.length || ends[0] < begins[0]) throw fail(`${label}: '<!-- cc-harness:end -->' at line ${at(ends)} has no '<!-- cc-harness:begin -->' before it; fix the file by hand, it was not changed`);
  const b = lines[begins[0]];
  const e = lines[ends[0]];
  const m = BEGIN.exec(b.text);
  return { start: b.start, end: e.contentEnd, bodyStart: b.end, bodyEnd: e.start, version: m[1] ?? null, profile: m[2] ?? DEFAULT_PROFILE, eol: b.eol || e.eol || '\n' };
}

function refuseSymlink(file, name = path.basename(file)) {
  let st;
  try { st = fs.lstatSync(file); } catch (e) {
    if (e.code === 'ENOENT') return false;
    throw fileError(`${file}: cannot read (${e.code || e.message})`, 'io', name, `cannot read: ${e.code || e.message}`);
  }
  if (st.isSymbolicLink()) throw fileError(`${name} is a symbolic link — harness does not write through links; replace it with a regular file or manage the block by hand`, 'claude_md_symlink', name, 'symbolic link');
  return true;
}

// The content of `file` (null when it does not exist), refusing a symbolic link.
function readManaged(file, name) {
  return refuseSymlink(file, name) ? fs.readFileSync(file) : null;
}

// True when a line of `buf` outside the byte range [from, to) is the import line.
function hasImport(buf, from = -1, to = -1) {
  return linesOf(buf).some((l) => (l.end <= from || l.start >= to) && IMPORT.test(l.text));
}

// The text between the markers of `block` (from findBlock or renderBlock), '\r\n' read as '\n'.
const bodyOf = (buf, found) => buf.subarray(found.bodyStart, found.bodyEnd).toString('utf8').replace(/\r\n/g, '\n');
const renderedBody = (block) => block.slice(block.indexOf('\n') + 1, block.lastIndexOf('\n') + 1);

// A versioned block whose marker names `profile` and whose body equals `block` (rendered for
// the config now) is current, whatever version its marker names (SPEC §4.1).
const sameContent = (buf, found, block, profile) =>
  found.version !== null && found.profile === profile && bodyOf(buf, found) === renderedBody(block);

/**
 * The block state of <root>/AGENTS.md without changing anything:
 * { state: 'missing'|'outdated'|'current', reason, version, current, profile? } — 'missing'
 * covers a missing file; an unversioned (v1) block is 'outdated'; a block written for another
 * profile than the config's is 'outdated' with `profile` set to the block's; otherwise the
 * block is 'current' when its body equals the block the config renders now.
 * A symbolic link, malformed markers or an unreadable template throw HarnessError (exit 2).
 */
export function blockStatus(root) {
  const name = blockFile(root);
  const current = harnessVersion();
  const buf = readManaged(path.join(root, name), name);
  if (!buf) return { state: 'missing', reason: `${name} does not exist`, version: null, current };
  const block = findBlock(buf, name);
  if (!block) return { state: 'missing', reason: `${name} has no cc-harness block`, version: null, current };
  if (!block.version) {
    return { state: 'outdated', reason: `${name} block is an unversioned (v1) block, harness is v${current}`, version: null, current };
  }
  const { language, profile = DEFAULT_PROFILE } = isInitialized(root) ? loadConfig(root) : {};
  if (block.profile !== profile) {
    return { state: 'outdated', reason: `${name} block is for profile ${block.profile}, config profile is ${profile}`, version: block.version, current, profile: block.profile };
  }
  if (!sameContent(buf, block, renderBlock({ language, profile }), profile)) {
    return { state: 'outdated', reason: `${name} block is outdated (content differs; block v${block.version}, harness v${current})`, version: block.version, current };
  }
  return { state: 'current', reason: `${name} block is current (content unchanged since v${block.version})`, version: block.version, current };
}

/**
 * Whether <root>/CLAUDE.md imports AGENTS.md, without changing anything: { ok, reason, absent? }.
 * A missing CLAUDE.md is fine (absent: true): Claude Code reads AGENTS.md in a project without
 * one. It does not when the file still holds a cc-harness block (an older release wrote it
 * there) or has no '@AGENTS.md' line. A symbolic link or malformed markers throw
 * HarnessError (exit 2).
 */
export function importStatus(root) {
  if (isPackageRepo(root)) {
    // The package repository: CLAUDE.md holds the block, AGENTS.md must not (F195).
    const agents = readManaged(agentsMdPath(root), AGENTS_MD);
    if (agents && findBlock(agents, AGENTS_MD)) return { ok: false, package: true, reason: `${AGENTS_MD} has a cc-harness block (the cc-harness package keeps it in ${CLAUDE_MD})` };
    return { ok: true, package: true, reason: `not used (the cc-harness package keeps the block in ${CLAUDE_MD})` };
  }
  const buf = readManaged(claudeMdPath(root), CLAUDE_MD);
  if (!buf) return { ok: true, absent: true, reason: `no ${CLAUDE_MD} (Claude Code reads ${AGENTS_MD})` };
  const found = findBlock(buf, CLAUDE_MD);
  if (found) return { ok: false, reason: `${CLAUDE_MD} still has the cc-harness block (it moved to ${AGENTS_MD})` };
  if (!hasImport(buf)) return { ok: false, reason: `${CLAUDE_MD} does not import ${AGENTS_MD} (no '${IMPORT_LINE}' line)` };
  return { ok: true, reason: `${CLAUDE_MD} imports ${AGENTS_MD}` };
}

/** 'missing' | 'outdated (v…)' | 'current (v…)' — the short form status and doctor print. */
export function describeStatus(s) {
  if (s.state === 'missing') return 'missing';
  if (s.state === 'outdated' && s.profile) return `outdated (profile ${s.profile})`;
  if (s.state === 'outdated') return `outdated (${s.version ? `v${s.version}` : 'v1, unversioned'})`;
  return `current (v${s.version})`;
}

/** The new file content for `buf` (null = no file) with `block` in place (SPEC §4.1). */
export function applyBlock(buf, block, { title }) {
  if (buf === null) return Buffer.from(`# ${title}\n\n${block}\n`, 'utf8');
  const found = findBlock(buf);
  if (found) {
    const text = found.eol === '\n' ? block : block.replace(/\n/g, found.eol);
    return Buffer.concat([buf.subarray(0, found.start), Buffer.from(text, 'utf8'), buf.subarray(found.end)]);
  }
  return insertAfterHeading(buf, block);
}

// `text` ('\n' line endings, converted to the file's) right after the first heading line of
// `buf` with a blank line before it (and after it when the next line is not blank), or at the
// front followed by a blank line when there is no heading.
function insertAfterHeading(buf, block) {
  const lines = linesOf(buf);
  const heading = lines.find((l) => HEADING.test(l.text));
  const eol = lines.find((l) => l.eol)?.eol || '\n';
  const nl = (s) => (eol === '\n' ? s : s.replace(/\n/g, eol));
  if (!heading) {
    return Buffer.concat([Buffer.from(nl(`${block}\n\n`), 'utf8'), buf]);
  }
  const rest = buf.subarray(heading.end);
  const next = lines[lines.indexOf(heading) + 1];
  const pre = heading.eol ? '' : eol;
  const post = next && next.text.trim() !== '' ? `${eol}${eol}` : eol;
  return Buffer.concat([buf.subarray(0, heading.end), Buffer.from(`${pre}${eol}${nl(block)}${post}`, 'utf8'), rest]);
}

// Temp file in the same directory, then rename over the target: the old content stays
// whole when anything fails. `fsImpl` is injectable so tests can simulate a failure.
export function writeFileAtomic(file, data, { fsImpl = fs } = {}) {
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString('hex')}`;
  try {
    fsImpl.writeFileSync(tmp, data, { flag: 'wx' });
    try { fsImpl.chmodSync(tmp, fsImpl.statSync(file).mode & 0o7777); } catch { /* new file: default mode */ }
    fsImpl.renameSync(tmp, file);
  } catch (e) {
    try { fsImpl.rmSync(tmp, { force: true }); } catch { /* best effort */ }
    throw fileError(`${file}: write failed (${e.code || e.message}); previous content kept`, 'io', path.basename(file), `write failed: ${e.code || e.message}`);
  }
}

// The new CLAUDE.md for `buf` (null = no file) and what changes: 'absent' (no file, none is
// created — Claude Code reads AGENTS.md without one), 'inserted' (the import line after the first
// heading), 'moved' (the block is replaced by the import line, or removed when the line is already
// elsewhere) or 'unchanged'.
function importPlan(buf, found) {
  if (buf === null) return { action: 'absent', next: null };
  if (found) {
    const line = hasImport(buf, found.start, found.end) ? '' : IMPORT_LINE;
    return { action: 'moved', next: Buffer.concat([buf.subarray(0, found.start), Buffer.from(line, 'utf8'), buf.subarray(found.end)]) };
  }
  if (hasImport(buf)) return { action: 'unchanged', next: buf };
  return { action: 'inserted', next: insertAfterHeading(buf, IMPORT_LINE) };
}

// True when `buf` holds only what the harness writes into a CLAUDE.md (F194 AC-3): blank lines,
// at most one '# <title>' heading and at least one '@AGENTS.md' import line. Such a file only
// repeats AGENTS.md, which Claude Code reads when there is no CLAUDE.md.
function harnessOnly(buf, title) {
  const heading = `# ${Buffer.from(title, 'utf8').toString('latin1')}`;
  let headings = 0;
  let imports = 0;
  for (const [i, l] of linesOf(buf).entries()) {
    const t = (i === 0 ? l.text.replace(/^\xef\xbb\xbf/, '') : l.text).trim();
    if (t === '') continue;
    if (IMPORT.test(t)) imports++;
    else if (t === heading && headings++ === 0) continue;
    else return false;
  }
  return imports > 0;
}

export const REMOVED_CLAUDE_MD = 'removed CLAUDE.md (only the @AGENTS.md import; Claude Code reads AGENTS.md)';
export const PACKAGE_REMOVED = 'removed the cc-harness block from AGENTS.md (the cc-harness package keeps it in CLAUDE.md)';

const titleOf = (root) => path.basename(path.resolve(root));

/**
 * Writes the current block into <root>/AGENTS.md and makes an existing <root>/CLAUDE.md import
 * it (SPEC §4.1); a CLAUDE.md is never created, and one that is left with only what the harness
 * writes (harnessOnly) is removed. Both files are read and checked (symbolic links, malformed
 * markers) before either is written; AGENTS.md is written first, so a failing CLAUDE.md write
 * leaves the block in AGENTS.md and CLAUDE.md as it was, and a second run finishes the move.
 * Returns { action: 'created'|'updated'|'inserted'|'unchanged', from, claude:
 * 'absent'|'inserted'|'moved'|'unchanged', removed: boolean }.
 */
export function updateAgentsMd(root, { language, profile, warn, fsImpl = fs } = {}) {
  if (isPackageRepo(root)) return updatePackageRepo(root, { language, profile, warn, fsImpl });
  const agentsFile = agentsMdPath(root);
  const claudeFile = claudeMdPath(root);
  const buf = readManaged(agentsFile, AGENTS_MD);
  const claudeBuf = readManaged(claudeFile, CLAUDE_MD);
  const found = buf ? findBlock(buf, AGENTS_MD) : null;
  const claudeFound = claudeBuf ? findBlock(claudeBuf, CLAUDE_MD) : null;
  const block = renderBlock({ language, profile, warn });
  let action;
  let next = buf;
  if (found && sameContent(buf, found, block, profile ?? DEFAULT_PROFILE)) action = 'unchanged';
  else {
    next = applyBlock(buf, block, { title: titleOf(root) });
    action = !buf ? 'created' : !found ? 'inserted' : next.equals(buf) ? 'unchanged' : 'updated';
  }
  const claude = importPlan(claudeBuf, claudeFound);
  const removed = claude.next !== null && harnessOnly(claude.next, titleOf(root));
  if (action !== 'unchanged') writeFileAtomic(agentsFile, next, { fsImpl });
  if (removed || (claude.action !== 'unchanged' && claude.action !== 'absent')) {
    try {
      if (removed) removeFile(claudeFile, fsImpl);
      else writeFileAtomic(claudeFile, claude.next, { fsImpl });
    } catch (e) {
      if (!(e instanceof HarnessError)) throw e;
      const done = action === 'unchanged' ? '' : `; ${AGENTS_MD} was written — run harness agents-md again to finish`;
      throw fileError(`${e.message}${done}`, 'io', CLAUDE_MD, e.reason);
    }
  }
  return { file: AGENTS_MD, action, from: found ? found.version : null, claude: claude.action, removed };
}

/**
 * updateAgentsMd for the cc-harness package repository (F195): the block goes into CLAUDE.md
 * (created when missing, never removed, no '@AGENTS.md' line added) and a block in AGENTS.md is
 * cut out with every byte outside it kept. Both files are checked before either is written;
 * CLAUDE.md is written first, so a failing AGENTS.md write never loses the block.
 * Returns { file: 'CLAUDE.md', action, from, claude: 'package', removed: false, agentsRemoved }.
 */
function updatePackageRepo(root, { language, profile, warn, fsImpl }) {
  const claudeFile = claudeMdPath(root);
  const agentsFile = agentsMdPath(root);
  const buf = readManaged(claudeFile, CLAUDE_MD);
  const agentsBuf = readManaged(agentsFile, AGENTS_MD);
  const found = buf ? findBlock(buf, CLAUDE_MD) : null;
  const agentsFound = agentsBuf ? findBlock(agentsBuf, AGENTS_MD) : null;
  const block = renderBlock({ language, profile, warn });
  let action;
  let next = buf;
  if (found && sameContent(buf, found, block, profile ?? DEFAULT_PROFILE)) action = 'unchanged';
  else {
    next = applyBlock(buf, block, { title: titleOf(root) });
    action = !buf ? 'created' : !found ? 'inserted' : next.equals(buf) ? 'unchanged' : 'updated';
  }
  if (action !== 'unchanged') writeFileAtomic(claudeFile, next, { fsImpl });
  if (agentsFound) {
    const cut = Buffer.concat([agentsBuf.subarray(0, agentsFound.start), agentsBuf.subarray(agentsFound.end)]);
    try {
      writeFileAtomic(agentsFile, cut, { fsImpl });
    } catch (e) {
      if (!(e instanceof HarnessError)) throw e;
      const done = action === 'unchanged' ? '' : `; ${CLAUDE_MD} was written — run harness agents-md again to finish`;
      throw fileError(`${e.message}${done}`, 'io', AGENTS_MD, e.reason);
    }
  }
  return { file: CLAUDE_MD, action, from: found ? found.version : null, claude: 'package', removed: false, agentsRemoved: Boolean(agentsFound) };
}

function removeFile(file, fsImpl) {
  try {
    fsImpl.unlinkSync(file);
  } catch (e) {
    throw fileError(`${file}: remove failed (${e.code || e.message}); previous content kept`, 'io', path.basename(file), `remove failed: ${e.code || e.message}`);
  }
}

/**
 * The session-start upgrade (F194, `status --brief` in an initialized project). Without a block
 * in AGENTS.md or CLAUDE.md nothing is written: { state: 'missing' }. When the AGENTS.md block
 * differs from the one the config renders now, CLAUDE.md still holds a block, or CLAUDE.md would
 * be removed (harnessOnly), it runs updateAgentsMd: { state: 'upgraded', ...its result }.
 * Otherwise nothing is written: { state: 'current', noImport } — noImport when CLAUDE.md exists
 * without the import line (only reported; inserting it is `harness agents-md`'s job).
 * Symbolic links, malformed markers and failed writes throw HarnessError with `file` and `reason`.
 */
export function upgradeAgentsMd(root, { language, profile, fsImpl } = {}) {
  if (isPackageRepo(root)) return upgradePackageRepo(root, { language, profile, fsImpl });
  const buf = readManaged(agentsMdPath(root), AGENTS_MD);
  const claudeBuf = readManaged(claudeMdPath(root), CLAUDE_MD);
  const found = buf ? findBlock(buf, AGENTS_MD) : null;
  const claudeFound = claudeBuf ? findBlock(claudeBuf, CLAUDE_MD) : null;
  if (!found && !claudeFound) return { state: 'missing' };
  let block;
  try {
    block = renderBlock({ language, profile });
  } catch (e) {
    if (e instanceof HarnessError) e.file ??= AGENTS_MD;
    throw e;
  }
  const stale = !found || !sameContent(buf, found, block, profile ?? DEFAULT_PROFILE);
  const plan = importPlan(claudeBuf, claudeFound);
  const removable = plan.next !== null && harnessOnly(plan.next, titleOf(root));
  if (!stale && !claudeFound && !removable) return { state: 'current', noImport: plan.action === 'inserted' };
  return { state: 'upgraded', ...updateAgentsMd(root, { language, profile, fsImpl }) };
}

// upgradeAgentsMd for the cc-harness package repository (F195): the block lives in CLAUDE.md.
// Without a block in CLAUDE.md or AGENTS.md: { state: 'missing' }; a stale CLAUDE.md block or
// a block in AGENTS.md runs updatePackageRepo: { state: 'upgraded', ... }; else { state: 'current' }.
function upgradePackageRepo(root, { language, profile, fsImpl }) {
  const buf = readManaged(claudeMdPath(root), CLAUDE_MD);
  const agentsBuf = readManaged(agentsMdPath(root), AGENTS_MD);
  const found = buf ? findBlock(buf, CLAUDE_MD) : null;
  const agentsFound = agentsBuf ? findBlock(agentsBuf, AGENTS_MD) : null;
  if (!found && !agentsFound) return { state: 'missing', file: CLAUDE_MD };
  let block;
  try {
    block = renderBlock({ language, profile });
  } catch (e) {
    if (e instanceof HarnessError) e.file ??= CLAUDE_MD;
    throw e;
  }
  const stale = !found || !sameContent(buf, found, block, profile ?? DEFAULT_PROFILE);
  if (!stale && !agentsFound) return { state: 'current', file: CLAUDE_MD, noImport: false };
  return { state: 'upgraded', ...updatePackageRepo(root, { language, profile, fsImpl }) };
}
