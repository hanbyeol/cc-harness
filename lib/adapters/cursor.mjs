// Cursor CLI adapter. Every flag below appears in `cursor-agent --help` (2026.12.04-3564be9,
// fixture test/fixtures/help/cursor-agent-2026.12.04.txt). Measured on that version:
//   -p/--print with no prompt argument reads the prompt from stdin;
//   --force runs tools without asking (builder), --mode plan neither edits files nor runs shell
//   commands (read-only roles — the core runs criterion checks and repros itself);
//   --trust skips the workspace-trust prompt, which a headless run cannot answer;
//   --output-format json prints {"type":"result","subtype","is_error","result":"<model text>",
//   "session_id","usage":{inputTokens,…}} — JSON is extracted from `result`.
// No structured-output or budget flag exists: cost is bounded by timeout only.
import { runAdapter } from './common.mjs';

const adapter = {
  name: 'cursor',
  bin: 'cursor-agent',
  helpArgs: ['--help'],
  buildArgs({ readOnly = false, model } = {}) {
    const args = readOnly ? ['-p', '--mode', 'plan'] : ['-p', '--force'];
    args.push('--trust', '--output-format', 'json');
    if (model) args.push('--model', model);
    return args;
  },
  requiredFlags({ readOnly = false, model } = {}) {
    const req = ['-p', readOnly ? '--mode=plan' : '--force', '--trust', '--output-format=json'];
    if (model) req.push('--model');
    return req;
  },
  run(opts) {
    return runAdapter(adapter, opts);
  },
};

export default adapter;
