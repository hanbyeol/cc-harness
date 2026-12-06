// `harness agents-md [--check]` — write (or check) the managed block of the project's
// AGENTS.md from the harness's templates/claude-block.md, and the '@AGENTS.md' import line
// of its CLAUDE.md (SPEC §4.1, F192).
import { isInitialized } from '../state.mjs';
import { loadConfig } from '../config.mjs';
import { HarnessError } from '../errors.mjs';
import { PACKAGE_REMOVED, REMOVED_CLAUDE_MD, blockStatus, harnessVersion, importStatus, updateAgentsMd } from '../claudemd.mjs';

const USAGE = 'usage: harness agents-md [--check]';
const FIX = ' — run `harness agents-md`';

export default async function agentsMd({ root, args = [], out, err = () => {}, fsImpl }) {
  const unknown = args.filter((a) => a !== '--check');
  if (unknown.length) throw new HarnessError(`unknown option ${unknown[0]}\n${USAGE}`, { code: 'usage' });
  if (args.includes('--check')) {
    // Both files are read before anything is printed: a symbolic link or malformed markers in
    // either one is exit 2.
    const s = blockStatus(root);
    const i = importStatus(root);
    out(s.state === 'current' ? s.reason : `${s.reason}${FIX}`);
    if (!i.ok) out(`${i.reason}${FIX}`);
    return s.state === 'current' && i.ok ? 0 : 1;
  }
  const { language, profile } = isInitialized(root) ? loadConfig(root) : {};
  const r = updateAgentsMd(root, { language, profile, fsImpl, warn: (m) => err(`harness: warning: ${m}`) });
  const current = harnessVersion();
  const file = r.file;
  const messages = {
    created: `created ${file} with the cc-harness block (v${current})`,
    inserted: `added the cc-harness block (v${current}) to ${file}`,
    updated: `updated the cc-harness block in ${file} (${r.from ? `v${r.from}` : 'unversioned'} → v${current})`,
    unchanged: `${file} block already current (content unchanged since v${r.from}); nothing changed`,
  };
  const claude = {
    absent: 'no CLAUDE.md; not created (Claude Code reads AGENTS.md)',
    inserted: "added the '@AGENTS.md' import to CLAUDE.md",
    moved: 'moved the cc-harness block from CLAUDE.md to AGENTS.md',
    unchanged: 'CLAUDE.md already imports AGENTS.md; nothing changed',
  };
  out(messages[r.action]);
  // The cc-harness package repository keeps the block in CLAUDE.md (F195): no import line.
  if (r.claude === 'package') {
    if (r.agentsRemoved) out(PACKAGE_REMOVED);
    return 0;
  }
  // A CLAUDE.md left with only the import is removed (F194 AC-3); 'already imports' would be wrong then.
  if (!(r.removed && r.claude === 'unchanged')) out(claude[r.claude]);
  if (r.removed) out(REMOVED_CLAUDE_MD);
  return 0;
}
