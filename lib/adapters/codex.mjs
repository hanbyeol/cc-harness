// Codex CLI adapter. Flags measured against `codex exec --help` of codex-cli 0.174.0
// (test/fixtures/help/codex-0.174.0.txt):
//   codex exec [OPTIONS] [PROMPT]   — PROMPT `-` (or omitted) reads instructions from stdin
//   -s, --sandbox <read-only|workspace-write|danger-full-access>
//   -m, --model <MODEL>
// `harness doctor` checks these against the installed `codex exec --help` before any role may use codex.
// No structured-output flag is used: JSON is extracted from the final message, which codex exec
// prints alone on stdout (progress goes to stderr).
import { runAdapter } from './common.mjs';

const adapter = {
  name: 'codex',
  bin: 'codex',
  experimental: false,
  helpArgs: ['exec', '--help'],
  buildArgs({ readOnly = false, model } = {}) {
    const args = ['exec', '--sandbox', readOnly ? 'read-only' : 'workspace-write'];
    if (model) args.push('--model', model);
    args.push('-');
    return args;
  },
  requiredFlags({ readOnly = false, model } = {}) {
    const req = [`--sandbox=${readOnly ? 'read-only' : 'workspace-write'}`];
    if (model) req.push('--model');
    return req;
  },
  run(opts) {
    return runAdapter(adapter, opts);
  },
};

export default adapter;
