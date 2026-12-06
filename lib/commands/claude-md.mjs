// `harness claude-md [--check]` — the former name of `harness agents-md` (F192): the same
// behaviour and exit codes, with a notice on stderr.
// Deprecated: use agents-md instead (removal: v3.0)
import agentsMd from './agents-md.mjs';

export default async function claudeMd(ctx) {
  (ctx.err ?? (() => {}))('harness: claude-md is now agents-md');
  return agentsMd(ctx);
}
