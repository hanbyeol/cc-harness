import { isInitialized, loadFeatures, runnableFeatures, paths } from '../state.mjs';
import { readBacklog, openItems, SEVERITIES } from '../backlog.mjs';
import { executableFeatures, loadContract } from '../contract.mjs';
import { HarnessError } from '../errors.mjs';
import { loadConfig } from '../config.mjs';
import { PACKAGE_REMOVED, REMOVED_CLAUDE_MD, harnessVersion, upgradeAgentsMd } from '../claudemd.mjs';
import { refreshSkills } from './setup.mjs';
import { worktreeCounts } from './worktree.mjs';
import { briefCiLine } from './ci.mjs';
import { briefStateLine } from '../statetrack.mjs';

// Why an approved-but-not-executable feature's contract is stale (F51 AC-3): the contract
// file is gone, it was never approved, or it was edited after approval (hash mismatch).
function approvalIssueOf(root, id) {
  let contract;
  try {
    ({ contract } = loadContract(root, id));
  } catch (e) {
    if (e instanceof HarnessError && e.code === 'unknown_contract') return 'contract missing';
    throw e;
  }
  const hash = contract?.approval?.hash;
  if (typeof hash !== 'string' || hash === '') return 'no approval hash';
  return 'changed after approval';
}

const ORDER = ['passed', 'in_progress', 'approved', 'todo', 'blocked', 'skipped'];
const HIGH_SHOWN = 5;
const SUMMARY_CHARS = 100;
const V1_INLINE_CHARS = 60;
const V1_LIST_CHARS = 120;
const V1_STATES = ['partial', 'in_progress', 'blocked', 'deferred'];

// A todo feature that migrate-v1 brought over (SPEC §13). Anything else prints as before.
const isV1Todo = (f) => f.status === 'todo' && f.v1 !== null && typeof f.v1 === 'object' && !Array.isArray(f.v1);
// v1.status is free text from a hand-edited file; a non-string or blank value is not shown.
const v1Text = (f, max) => (typeof f.v1.status === 'string' ? f.v1.status.replace(/\s+/g, ' ').trim().slice(0, max) : '');
const v1State = (f) => (V1_STATES.includes(f.v1.state) ? f.v1.state : null);

export default async function status({ root, args, out }) {
  const brief = args.includes('--brief');
  const todoV1 = args.includes('--todo-v1');
  if (!isInitialized(root)) {
    // --brief runs from a SessionStart hook in every project; stay silent there.
    if (brief) return 0;
    throw new HarnessError('not initialized — run `harness init`', { code: 'not_initialized' });
  }
  const { features } = loadFeatures(root);
  const counts = {};
  for (const f of features) counts[f.status] = (counts[f.status] || 0) + 1;
  const v1Todo = features.filter(isV1Todo);
  const v1Count = (state) => v1Todo.filter((f) => v1State(f) === state).length;
  const summary = ORDER.filter((s) => counts[s]).map((s) => {
    const n = `${counts[s]} ${s}`;
    // In --brief the todo count is split so v1 work that was already started stands out.
    return brief && s === 'todo' && v1Count('partial') + v1Count('blocked') ? `${n} (v1 partial ${v1Count('partial')} · blocked ${v1Count('blocked')})` : n;
  }).join(' · ') || 'no features';
  if (todoV1) return listV1Todo(v1Todo, out);
  // Only contracts whose approval hash still matches can run (F2 AC-7); an edited
  // approved contract is shown as needing re-approval instead of as next.
  const next = executableFeatures(root).map((f) => f.id);
  const staleFeatures = runnableFeatures(features).filter((f) => !next.includes(f.id));
  const stale = staleFeatures.map((f) => f.id);
  const open = openItems(readBacklog(paths(root).backlog));
  const high = open.filter((i) => i.priority === 'high');
  // Two or more runnable features are independent of each other and can be built at once (SPEC §2.1).
  const parallel = next.length >= 2 ? `parallel: harness run ${next.join(' ')} — independent, can be built at the same time` : null;

  if (brief) {
    out(`harness: ${summary}${next.length ? ` — next: ${next.join(', ')}` : ''}${stale.length ? ` — re-approve: ${stale.join(', ')}` : ''}${high.length ? ` — backlog high: ${high.length}` : ''}`);
    if (parallel) out(parallel);
    // Worktrees left behind are only reported; nothing is removed here (SPEC §8.12). The CI line
    // (SPEC §8.14) and the state line (SPEC §4.1) are read at the same time, so the hook waits for
    // the slowest of them only.
    const config = loadConfig(root);
    const [wt, ciLine, stateLine] = await Promise.all([worktreeCounts(root, config), briefCiLine(root, config), briefStateLine(root)]);
    if (wt && (wt.prunable > 0 || wt.outside > 0)) out(`worktrees: ${wt.prunable} to prune (harness worktree prune) · ${wt.outside} outside the project`);
    if (ciLine) out(ciLine);
    if (stateLine) out(stateLine);
    // The automatic upgrade (F194, SPEC §4.1): an outdated AGENTS.md block, a block left in
    // CLAUDE.md, a CLAUDE.md with only the import and stale skill copies are brought up to date.
    // A failure is one line; the summary and exit 0 stay.
    const { language, profile } = config;
    upgradeBriefly(root, { language, profile }, out);
    // The SessionStart hook passes this output to the session: the language to talk in (SPEC §4).
    if (language) out(`reply in: ${language}`);
    return 0;
  }
  out(`features: ${summary}`);
  for (const f of features) {
    const v1 = isV1Todo(f) ? v1Text(f, V1_INLINE_CHARS) : '';
    // A blocked feature shows why (SPEC §7.6): `F7    blocked (needs_human) title`.
    const state = f.status === 'blocked' && typeof f.blocked_reason === 'string' ? `blocked (${f.blocked_reason})` : f.status;
    out(`  ${f.id.padEnd(5)} ${state.padEnd(11)} ${f.title}${v1 ? ` (v1: ${v1})` : ''}`);
  }
  out(next.length ? `runnable: ${next.join(', ')}` : 'runnable: none');
  if (parallel) out(parallel);
  if (stale.length) {
    const groups = new Map();
    for (const f of staleFeatures) {
      const issue = approvalIssueOf(root, f.id);
      if (!groups.has(issue)) groups.set(issue, []);
      groups.get(issue).push(f.id);
    }
    for (const issue of ['contract missing', 'no approval hash', 'changed after approval']) {
      const ids = groups.get(issue);
      if (ids) out(`${issue} (run \`harness approve\` again): ${ids.join(', ')}`);
    }
  }
  const byPriority = [...SEVERITIES, null].map((s) => `${s ?? 'none'} ${open.filter((i) => (SEVERITIES.includes(i.priority) ? i.priority : null) === s).length}`);
  out(`backlog: ${open.length} open (${byPriority.join(' · ')})`);
  for (const i of high.slice(0, HIGH_SHOWN)) out(`  ${String(i.id).padEnd(5)} ${String(i.summary ?? '').replace(/\s+/g, ' ').slice(0, SUMMARY_CHARS)}`);
  if (high.length > HIGH_SHOWN) out(`  … ${high.length - HIGH_SHOWN} more high item(s) in .harness/backlog.json`);
  return 0;
}

// The session-start upgrade of AGENTS.md, CLAUDE.md and the recorded skill copies, one line per
// change. Nothing here is committed; the lines ask the user to commit.
function upgradeBriefly(root, config, out) {
  try {
    const u = upgradeAgentsMd(root, config);
    if (u.state === 'missing') out(`${u.file ?? 'AGENTS.md'} block missing — run harness agents-md`);
    else if (u.state === 'current' && u.noImport) out('CLAUDE.md does not import AGENTS.md — run harness agents-md');
    else if (u.state === 'upgraded') {
      if (u.action === 'updated') out(`upgraded ${u.file} block (${u.from ? `v${u.from}` : 'unversioned'} → v${harnessVersion()}) — commit the change`);
      // The cc-harness package repository (F195): a block in AGENTS.md is moved back into CLAUDE.md.
      if (u.agentsRemoved) out(`${PACKAGE_REMOVED} — commit the change`);
      if (u.claude === 'moved') out('moved the cc-harness block from CLAUDE.md to AGENTS.md — commit the change');
      if (u.claude === 'inserted' && !u.removed) out("added the '@AGENTS.md' import to CLAUDE.md — commit the change");
      if (u.removed) out(REMOVED_CLAUDE_MD);
    }
  } catch (e) {
    // Any failure (not only HarnessError: a raw fs error too) is one line; the hook goes on.
    out(`${e.file ?? 'AGENTS.md'}: cannot upgrade (${reasonOf(e)}) — run harness agents-md`);
  }
  try {
    const counts = refreshSkills(root, { onKept: (target) => out(`kept ${target}: changed locally`) });
    if (counts?.updated) out(`upgraded .agents/skills: ${counts.updated} updated`);
  } catch (e) {
    out(`.agents/skills: cannot upgrade (${reasonOf(e)}) — run harness setup`);
  }
}

const reasonOf = (e) => e.reason ?? (e instanceof HarnessError ? e.message : e.code || e.message);

// `status --todo-v1`: the v1-origin todo features, grouped by v1.state, ungrouped ones last.
function listV1Todo(v1Todo, out) {
  if (!v1Todo.length) {
    out('v1 todo: none');
    return 0;
  }
  out(`v1 todo: ${v1Todo.length}`);
  for (const state of [...V1_STATES, null]) {
    const group = v1Todo.filter((f) => v1State(f) === state);
    if (!group.length) continue;
    out(`${state ?? 'no state'} (${group.length})`);
    for (const f of group) {
      const v1 = v1Text(f, V1_LIST_CHARS);
      out(`  ${f.id.padEnd(5)} ${f.title}${v1 ? ` — v1: ${v1}` : ''}`);
    }
  }
  return 0;
}
